using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

static class VaultKeys
{
    const string Bin = "/data/data/com.termux/files/usr/bin";
    const string Tool = Bin + "/termux-keystore";
    const string Alias = "bmw-cardata-mcp-v1";
    public static bool HasTermux => OperatingSystem.IsLinux() && File.Exists(Tool);

    public static byte[] Unlock(Protection mode, byte[] salt) =>
        mode switch
        {
            Protection.Termux => Android(salt, false),
            Protection.Passphrase => Password(salt, false),
            Protection.Managed => ManagedKey.Load(salt),
            _ => throw new Failure("Unknown login protection.")
        };

    static int ReadHidden(string prompt, Span<char> input)
    {
        if (Console.IsInputRedirected || Console.IsErrorRedirected)
            throw new Failure("Run interactively in a private terminal.");
        Console.Error.Write(prompt);
        int count = 0;
        while (true)
        {
            var key = Console.ReadKey(true);
            if (key.Key == ConsoleKey.Enter) break;
            if (key.Key == ConsoleKey.Backspace && count > 0) input[--count] = default;
            if (!char.IsControl(key.KeyChar))
            {
                if (count >= input.Length) throw new Failure("Input too long.");
                input[count++] = key.KeyChar;
            }
        }
        Console.Error.WriteLine();
        return count;
    }

    public static string? ReadStreamUser()
    {
        Span<char> input = stackalloc char[64];
        try
        {
            var length = ReadHidden("Portal streaming username (GCID, hidden, Enter for REST only): ", input);
            return Guid.TryParseExact(input[..length].Trim(), "D", out var id) ? id.ToString() : null;
        }
        finally { input.Clear(); }
    }

    public static Guid ReadClient()
    {
        Span<char> input = stackalloc char[64];
        try
        {
            var length = ReadHidden("CarData client ID (hidden): ", input);
            if (!Guid.TryParseExact(input[..length].Trim(), "D", out var id) || id == Guid.Empty)
                throw new Failure("Expected a BMW CarData client UUID.");
            return id;
        }
        finally { input.Clear(); }
    }

    public static byte[] Password(byte[] salt, bool create)
    {
        Span<char> first = stackalloc char[512];
        Span<char> second = stackalloc char[512];
        try
        {
            var length = ReadHidden("Local vault passphrase (hidden): ", first);
            if (create && (length < 16 || !first[..length].SequenceEqual(second[..ReadHidden("Repeat passphrase: ", second)])))
                throw new Failure("Use matching passphrases of at least 16 characters.");
            return Derive(first[..length], salt);
        }
        finally { first.Clear(); second.Clear(); }
    }

    internal static byte[] Derive(ReadOnlySpan<char> password, byte[] salt) =>
        Rfc2898DeriveBytes.Pbkdf2(password, salt, 600_000, HashAlgorithmName.SHA256, 32);

    public static byte[] Android(byte[] salt, bool create)
    {
        if (!HasTermux) throw new Failure("This login requires the original Termux Keystore.");
        if (create)
        {
            using var keys = JsonDocument.Parse(Run(["list"]));
            if (!keys.RootElement.EnumerateArray().Any(k => k.GetProperty("alias").GetString() == Alias))
                Run(["generate", Alias, "-a", "RSA", "-s", "3072"]);
        }
        // Termux exposes signing only. Keep the deterministic signature private,
        // use a dedicated alias, and bind the challenge to this vault's random salt.
        var challenge = Encoding.ASCII.GetBytes("bmw-cardata-mcp/v1/unlock/" + Convert.ToHexString(salt));
        var signature = Run(["sign", Alias, "SHA256withRSA"], challenge);
        try
        {
            if (signature.Length != 384) throw Unavailable();
            return HKDF.DeriveKey(HashAlgorithmName.SHA256, signature, 32, salt, "BMW1 AES-GCM"u8.ToArray());
        }
        finally { CryptographicOperations.ZeroMemory(signature); }
    }

    static Failure Unavailable() => new("Android Keystore unavailable. Check Termux:API and the original key.");

    static byte[] Run(string[] args, byte[]? challenge = null)
    {
        var info = new ProcessStartInfo(Tool)
        {
            UseShellExecute = false, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            WorkingDirectory = Bin
        };
        info.Environment["PATH"] = Bin + ":/system/bin:/usr/bin:/bin";
        foreach (var arg in args) info.ArgumentList.Add(arg);
        using var process = Process.Start(info) ?? throw Unavailable();
        // One byte beyond the expected maximum distinguishes overflow from EOF.
        var output = new byte[challenge == null ? 65537 : 385];
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        try
        {
            var copying = process.StandardOutput.BaseStream.ReadAtLeastAsync(output, output.Length, false, timeout.Token);
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
            if (challenge != null) process.StandardInput.BaseStream.Write(challenge);
            process.StandardInput.Close();
            var length = copying.AsTask().GetAwaiter().GetResult();
            if (length == output.Length || !process.WaitForExit(5000) || !errors.Wait(5000) || process.ExitCode != 0)
                throw Unavailable();
            return output[..length];
        }
        finally
        {
            if (!process.HasExited) process.Kill(true);
            CryptographicOperations.ZeroMemory(output);
        }
    }
}
