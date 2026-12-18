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
        mode == Protection.Termux ? Android(salt, false) : Password(salt, false);

    public static string ReadHidden(string prompt)
    {
        if (Console.IsInputRedirected || Console.IsErrorRedirected)
            throw new Failure("Run interactively in a private terminal.");
        Console.Error.Write(prompt);
        var input = new StringBuilder();
        while (true)
        {
            var key = Console.ReadKey(true);
            if (key.Key == ConsoleKey.Enter) break;
            if (key.Key == ConsoleKey.Backspace && input.Length > 0) input.Length--;
            if (!char.IsControl(key.KeyChar))
            {
                if (input.Length >= 512) throw new Failure("Input too long.");
                input.Append(key.KeyChar);
            }
        }
        Console.Error.WriteLine();
        return input.ToString();
    }

    public static byte[] Password(byte[] salt, bool create)
    {
        var password = ReadHidden("Local vault passphrase (hidden): ");
        if (create && (password.Length < 16 || ReadHidden("Repeat passphrase: ") != password))
            throw new Failure("Use matching passphrases of at least 16 characters.");
        return Derive(password, salt);
    }

    internal static byte[] Derive(string password, byte[] salt) =>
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
        using var output = new MemoryStream();
        try
        {
            var copying = process.StandardOutput.BaseStream.CopyToAsync(output);
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
            if (challenge != null) process.StandardInput.BaseStream.Write(challenge);
            process.StandardInput.Close();
            if (!process.WaitForExit(30000) || !Task.WaitAll([copying, errors], 5000) || process.ExitCode != 0)
                throw Unavailable();
            return output.ToArray();
        }
        finally
        {
            if (!process.HasExited) process.Kill(true);
            CryptographicOperations.ZeroMemory(output.GetBuffer());
        }
    }
}
