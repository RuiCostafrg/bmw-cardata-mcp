using System.Security.Cryptography;
using System.Text.Json;

sealed class SavedLogin
{
    public required Guid Client { get; init; }
    public required string Refresh { get; init; }
}

enum Protection : byte { Passphrase = 1, Termux = 2 }

// One writer owns the whole refresh-token lifetime, including the network exchange.
sealed class Vault : IDisposable
{
    const UnixFileMode Private = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    const int SaltSize = 32, NonceSize = 12, TagSize = 16, HeaderSize = 5 + SaltSize;
    const int MaxSize = 65536;
    readonly string path;
    readonly FileStream lease;
    readonly byte[] header = new byte[HeaderSize];
    byte[]? key;
    public bool Exists => File.Exists(path);

    public static Vault Open()
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData,
            Environment.SpecialFolderOption.Create);
        if (!Path.IsPathFullyQualified(home)) throw new Failure("Private application storage unavailable.");
        return new Vault(Path.Combine(home, "bmw-cardata-mcp"));
    }

    internal Vault(string directory)
    {
        if (OperatingSystem.IsWindows()) Directory.CreateDirectory(directory);
        else Directory.CreateDirectory(directory, Private | UnixFileMode.UserExecute);
        CheckPath(directory);
        path = Path.Combine(directory, "login.vault");
        var lockPath = Path.Combine(directory, "session.lock");
        if (File.Exists(lockPath)) CheckPath(lockPath);
        try { lease = new FileStream(lockPath, Options(FileMode.OpenOrCreate)); }
        catch (IOException) { throw new Failure("Cannot lock saved login. Stop the other broker or setup command first."); }
    }

    static void CheckPath(string file)
    {
        if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0 ||
            (!OperatingSystem.IsWindows() && (File.GetUnixFileMode(file) &
                ~(Private | UnixFileMode.UserExecute)) != 0))
            throw new Failure("Unsafe login path. Use a private, non-linked directory and owner-only files.");
    }

    static FileStreamOptions Options(FileMode mode)
    {
        var options = new FileStreamOptions { Mode = mode, Access = FileAccess.Write, Share = FileShare.None };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = Private;
        return options;
    }

    public void Initialize(Protection mode, Func<byte[], byte[]> derive)
    {
        if (Exists || key != null) throw new Failure("A saved login already exists. Use connect or logout first.");
        "BMW1"u8.CopyTo(header);
        header[4] = (byte)mode;
        RandomNumberGenerator.Fill(header.AsSpan(5));
        key = derive(header[5..]);
    }

    public SavedLogin Unlock(Func<Protection, byte[], byte[]> derive)
    {
        CheckPath(path);
        using var file = File.OpenRead(path);
        if (file.Length is <= HeaderSize + NonceSize + TagSize or > MaxSize) throw Invalid();
        file.ReadExactly(header);
        if (!header.AsSpan(0, 4).SequenceEqual("BMW1"u8) || !Enum.IsDefined((Protection)header[4])) throw Invalid();
        var body = new byte[file.Length - HeaderSize];
        file.ReadExactly(body);
        var plain = new byte[body.Length - NonceSize - TagSize];
        var candidate = derive((Protection)header[4], header[5..]);
        try
        {
            using var aes = new AesGcm(candidate, TagSize);
            aes.Decrypt(body.AsSpan(0, NonceSize), body.AsSpan(NonceSize, plain.Length),
                body.AsSpan(body.Length - TagSize), plain, header);
            var saved = JsonSerializer.Deserialize<SavedLogin>(plain);
            if (saved == null || saved.Client == Guid.Empty || string.IsNullOrWhiteSpace(saved.Refresh)) throw Invalid();
            key = candidate;
            return saved;
        }
        catch (Exception e) when (e is CryptographicException or JsonException) { throw Invalid(); }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
            if (key != candidate) CryptographicOperations.ZeroMemory(candidate);
        }
    }

    static Failure Invalid() => new("Cannot unlock saved login. Check the key, passphrase or file integrity.");

    public void Save(Guid client, string refresh)
    {
        if (key == null || string.IsNullOrWhiteSpace(refresh)) throw new Failure("Cannot persist this login.");
        var plain = JsonSerializer.SerializeToUtf8Bytes(new SavedLogin { Client = client, Refresh = refresh });
        var tmp = path + "." + Guid.NewGuid().ToString("N");
        try
        {
            if (plain.Length + HeaderSize + NonceSize + TagSize > MaxSize) throw new Failure("Login exceeds storage limit.");
            var nonce = RandomNumberGenerator.GetBytes(NonceSize);
            var cipher = new byte[plain.Length];
            var tag = new byte[TagSize];
            using var aes = new AesGcm(key, TagSize);
            aes.Encrypt(nonce, plain, cipher, tag, header);
            using (var file = new FileStream(tmp, Options(FileMode.CreateNew)))
            {
                file.Write(header);
                file.Write(nonce);
                file.Write(cipher);
                file.Write(tag);
                file.Flush(true);
            }
            File.Move(tmp, path, true);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
            File.Delete(tmp);
        }
    }

    public void Forget()
    {
        if (Exists) File.Delete(path);
        ClearKey();
    }

    void ClearKey()
    {
        if (key != null) CryptographicOperations.ZeroMemory(key);
        key = null;
    }

    public void Dispose()
    {
        ClearKey();
        lease.Dispose();
    }
}
