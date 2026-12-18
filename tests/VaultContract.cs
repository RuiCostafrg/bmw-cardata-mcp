using System.Security.Cryptography;
using System.Text;

static class VaultContract
{
    static void Check(bool success)
    {
        if (!success) throw new Exception("Vault contract failed");
    }

    static void Reject(Action operation)
    {
        try { operation(); }
        catch (Failure) { return; }
        throw new Exception("Unsafe vault operation accepted");
    }

    public static async Task Run()
    {
        var path = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        var file = Path.Combine(path, "login.vault");
        var client = Guid.NewGuid();
        var password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
        byte[] Key(byte[] salt) => VaultKeys.Derive(password, salt);
        byte[] Unlock(Protection mode, byte[] salt)
        {
            Check(mode == Protection.Passphrase);
            return Key(salt);
        }

        try
        {
            using (var first = new Vault(path))
            {
                first.Initialize(Protection.Passphrase, Key);
                first.Save(client, "rotate");
                Reject(() => { using var other = new Vault(path); });
                var initial = File.ReadAllBytes(file);
                first.Save(client, "rotate");
                Check(!initial.SequenceEqual(File.ReadAllBytes(file)));
                if (!OperatingSystem.IsWindows())
                    Check(File.GetUnixFileMode(file) == (UnixFileMode.UserRead | UnixFileMode.UserWrite));
            }
            if (!OperatingSystem.IsWindows())
            {
                File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.GroupRead);
                using (var insecure = new Vault(path)) Reject(() => insecure.Unlock(Unlock));
                File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            }
            var bytes = File.ReadAllBytes(file);
            var contents = Encoding.UTF8.GetString(bytes);
            Check(!contents.Contains(client.ToString()) && !contents.Contains("rotate"));
            using (var wrong = new Vault(path))
                Reject(() => wrong.Unlock((_, salt) => VaultKeys.Derive("wrong passphrase", salt)));
            Check(bytes.SequenceEqual(File.ReadAllBytes(file)));
            var modified = bytes.ToArray();
            modified[^1] ^= 1;
            File.WriteAllBytes(file, modified);
            using (var damaged = new Vault(path)) Reject(() => damaged.Unlock(Unlock));
            File.WriteAllBytes(file, bytes);
            var mock = new Mock();
            using var http = new HttpClient(mock);
            using (var second = new Vault(path))
            {
                var saved = second.Unlock(Unlock);
                Check(saved.Client == client && saved.Refresh == "rotate");
                var bmw = new Bmw(http, client.ToString(), TimeProvider.System, second);
                bmw.Restore(saved.Refresh);
                await bmw.Request("vehicles/mappings", default);
                Check(mock.Refreshed);
            }
            using (var third = new Vault(path))
            {
                Check(third.Unlock(Unlock).Refresh == "rotated-token");
                var restored = new Bmw(http, client.ToString(), TimeProvider.System, third);
                restored.Restore("rotated-token");
                foreach (var error in new[] { "temporarily_unavailable", "invalid_grant" })
                {
                    mock.RefreshError = error;
                    try { await restored.Request("vehicles/mappings", default); throw new Exception("Unexpected refresh success"); }
                    catch (Failure e) { Check(!e.Message.Contains("rotated-token")); }
                    Check(third.Exists == (error != "invalid_grant"));
                }
                third.Initialize(Protection.Passphrase, Key);
                third.Save(client, "replacement");
                third.Forget();
                Check(!File.Exists(file));
            }
            Check(Directory.GetFiles(path).Length == 1); // only the lock remains
        }
        finally
        {
            if (Directory.Exists(path)) Directory.Delete(path, true);
        }
        Console.WriteLine("Encrypted restart and rotation passed.");
    }
}
