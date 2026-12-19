using System.Security.Cryptography;

static class ManagedContract
{
    static void Reject(Action operation)
    {
        try { operation(); }
        catch (Failure) { return; }
        throw new Exception("Invalid managed key accepted");
    }

    public static void Run()
    {
        var path = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        var client = Guid.NewGuid();
        var key = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        var salt = RandomNumberGenerator.GetBytes(32);
        foreach (var invalid in new[] { null, "", "invalid", Convert.ToBase64String(new byte[32]),
            Convert.ToBase64String(RandomNumberGenerator.GetBytes(31)), key + " " })
            Reject(() => ManagedKey.Derive(invalid, salt));
        if (ManagedKey.Derive(key, salt).SequenceEqual(ManagedKey.Derive(key, new byte[32])))
            throw new Exception("Salt ignored");
        try
        {
            Environment.SetEnvironmentVariable(ManagedKey.Name, key);
            using (var first = new Vault(path))
            {
                first.Initialize(Protection.Managed, ManagedKey.Load);
                first.Save(client, "synthetic");
            }
            if (Environment.GetEnvironmentVariable(ManagedKey.Name) != null)
                throw new Exception("Key retained in environment");
            using var next = new Vault(path);
            Reject(() => next.Unlock(VaultKeys.Unlock));
            Environment.SetEnvironmentVariable(ManagedKey.Name, Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
            Reject(() => next.Unlock(VaultKeys.Unlock));
            Environment.SetEnvironmentVariable(ManagedKey.Name, key);
            var saved = next.Unlock(VaultKeys.Unlock);
            if (saved.Client != client || saved.Refresh != "synthetic") throw new Exception("Managed restart failed");
        }
        finally
        {
            Environment.SetEnvironmentVariable(ManagedKey.Name, null);
            if (Directory.Exists(path)) Directory.Delete(path, true);
        }
        Console.WriteLine("Managed secret contract passed.");
    }
}
