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
            Check(Vault.OpenIfSaved(path) == null && !Directory.Exists(path));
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
            foreach (var index in new[] { 0, 4, 6, bytes.Length - 1 })
            {
                var modified = bytes.ToArray();
                modified[index] ^= 1;
                File.WriteAllBytes(file, modified);
                using var damaged = new Vault(path);
                Reject(() => damaged.Unlock(Unlock));
            }
            File.WriteAllBytes(file, bytes);
            var mock = new Mock();
            using var http = new HttpClient(mock);
            using (var second = new Vault(path))
            {
                var saved = second.Unlock(Unlock);
                Check(saved.Client == client && saved.Refresh == "rotate");
                var bmw = new Bmw(http, client.ToString(), TimeProvider.System, second);
                bmw.Restore(saved.Refresh);
                // Block atomic replacement after the token exchange.
                File.Delete(file);
                Directory.CreateDirectory(file);
                try { await bmw.Request("vehicles/mappings", default); throw new Exception("Write failure missed"); }
                catch (Failure e) { Check(e.Message.Contains("storage")); }
                Directory.Delete(file);
                mock.RefreshError = "unexpected_second_exchange";
                await bmw.Request("vehicles/mappings", default);
                mock.RefreshError = null;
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
                var orphan = file + "." + Guid.NewGuid().ToString("N");
                File.Copy(file, orphan);
                File.WriteAllText(file + ".notes", "unrelated");
                third.Forget();
                Check(!File.Exists(orphan) && File.Exists(file + ".notes"));
                File.Delete(file + ".notes");
                Check(!File.Exists(file));
            }
            using (var shutdown = new CancellationTokenSource())
            using (var rotating = new Vault(path))
            using (var exchange = new HttpClient(new Mock { OnRefresh = shutdown.Cancel }))
            {
                rotating.Initialize(Protection.Passphrase, Key);
                rotating.Save(client, "rotate");
                var streaming = new Bmw(exchange, client.ToString(), new Clock(), rotating, stream: true);
                streaming.Restore("rotate");
                try { await streaming.StreamCredentials(shutdown.Token); throw new Exception("Shutdown ignored"); }
                catch (OperationCanceledException) when (shutdown.IsCancellationRequested) { }
            }
            using (var reopened = new Vault(path))
            {
                Check(reopened.Unlock(Unlock).Refresh == "rotated-token");
                reopened.Forget();
            }
            await StartupRecovery(path, file, client, Key);
            Check(Directory.GetFiles(path).Length == 1); // only the lock remains
            if (!OperatingSystem.IsWindows())
            {
                var lockPath = Path.Combine(path, "session.lock");
                var target = Path.Combine(path, "absent");
                File.Delete(lockPath);
                File.CreateSymbolicLink(lockPath, target);
                Reject(() => { using var other = new Vault(path); });
                Check(!File.Exists(target));
            }
        }
        finally
        {
            if (Directory.Exists(path)) Directory.Delete(path, true);
        }
        Console.WriteLine("Encrypted restart and rotation passed.");
    }

    static async Task StartupRecovery(string path, string file, Guid client, Func<byte[], byte[]> key)
    {
        Check(!Connect.RetrySave(new StringReader("ABANDON\n"), TextWriter.Null));
        using var vault = new Vault(path);
        vault.Initialize(Protection.Passphrase, key);
        var mock = new Mock();
        using var http = new HttpClient(mock);
        var clock = new Clock();
        var bmw = new Bmw(http, client.ToString(), clock, vault);
        var retries = 0;
        bmw.RetryStartupSave = () =>
        {
            retries++;
            Reject(() => { using var other = new Vault(path); });
            Check(mock.Reads == 0);
            Directory.Delete(file);
            return Connect.RetrySave(new StringReader("\n"), TextWriter.Null);
        };

        // Force a failed commit both on first authorization and on startup rotation.
        Directory.CreateDirectory(file);
        await bmw.LoginAsync((_, _) => { }, default);
        Check(retries == 1 && vault.Exists);
        File.Delete(file);
        Directory.CreateDirectory(file);
        clock.Offset = TimeSpan.FromHours(2);
        var session = new Session(bmw, Mock.Vin, false, TimeProvider.System);
        await session.Read(new("vehicle"), default);
        Check(retries == 2 && vault.Exists && mock.Reads == 1);

        // A directory in place of the file prevents cleanup on revocation.
        File.Delete(file);
        Directory.CreateDirectory(file);
        clock.Offset = TimeSpan.FromHours(4);
        mock.RefreshError = "invalid_grant";
        foreach (var section in new[] { "containers", "vehicle" })
        {
            try { await session.Read(new(section), default); throw new Exception("Revoked data returned"); }
            catch (Failure e) { Check(e.Message.Contains("revoked")); }
        }
        Directory.Delete(file);
    }
}
