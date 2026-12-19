using System.Security.Cryptography;

// Provision the same high-entropy secret at login and restart. Never pass it in argv.
static class ManagedKey
{
    internal const string Name = "BMW_MCP_VAULT_KEY";

    public static byte[] Load(byte[] salt)
    {
        var encoded = Environment.GetEnvironmentVariable(Name);
        Environment.SetEnvironmentVariable(Name, null);
        return Derive(encoded, salt);
    }

    internal static byte[] Derive(string? encoded, byte[] salt)
    {
        Span<byte> secret = stackalloc byte[32];
        try
        {
            if (encoded is not { Length: 44 } || !Convert.TryFromBase64String(encoded, secret, out int size) ||
                size != secret.Length || secret.IndexOfAnyExcept((byte)0) < 0)
                throw new Failure("Supply BMW_MCP_VAULT_KEY as 32 random bytes encoded in Base64.");
            var key = new byte[32];
            HKDF.DeriveKey(HashAlgorithmName.SHA256, secret, key, salt, "BMW1 managed AES-GCM"u8);
            return key;
        }
        finally { CryptographicOperations.ZeroMemory(secret); }
    }
}
