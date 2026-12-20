static class Connect
{
    internal static bool RetrySave(TextReader input, TextWriter output)
    {
        output.Write("Cannot save BMW login. Fix storage and press Enter to retry, or type ABANDON to exit and risk losing authorization: ");
        string? answer;
        while ((answer = input.ReadLine()) != null)
        {
            if (answer.Length == 0) return true;
            if (answer == "ABANDON") return false;
            output.Write("Press Enter to retry or type ABANDON: ");
        }
        return false;
    }

    public static async Task Run(string[] args, CancellationToken ct, bool stream)
    {
        bool headless = args is ["connect", "--headless"];
        if (!headless && (Console.IsInputRedirected || Console.IsErrorRedirected))
            throw new Failure("Run interactively in a private terminal.");
        string[]? fields = null;
        if (args[0] == "create-container")
        {
            fields = File.ReadAllLines(args[1]).Distinct().ToArray();
            if (fields.Length == 0 || fields.Any(k => !k.StartsWith("vehicle.", StringComparison.Ordinal) ||
                !k.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_')))
                throw new Failure("Expected one BMW descriptor per line.");
        }
        using var vault = Vault.Open(args[0] is "login" or "logout");
        if (args[0] == "logout")
        {
            vault!.Forget();
            Console.Error.WriteLine("Local login removed. Revoke service access separately in My BMW.");
            return;
        }
        bool login = args[0] == "login";
        SavedLogin? saved = null;
        Guid id;
        if (headless && vault == null) throw new Failure("Run login --managed first.");
        if (!login && vault != null)
        {
            saved = vault.Unlock((mode, salt) =>
            {
                if (headless && mode != Protection.Managed) throw new Failure("Headless startup requires a managed vault.");
                return VaultKeys.Unlock(mode, salt);
            });
            id = saved.Client;
        }
        else
        {
            if (login)
            {
                if (args is ["login", "--managed"])
                    vault!.Initialize(Protection.Managed, ManagedKey.Load);
                else if (args.Length == 1 && VaultKeys.HasTermux)
                    vault!.Initialize(Protection.Termux, salt => VaultKeys.Android(salt, true));
                else
                    vault!.Initialize(Protection.Passphrase, salt => VaultKeys.Password(salt, true));
            }
            else Console.Error.WriteLine("One-time session. Use bmw-mcp login to enable encrypted persistence.");
            id = VaultKeys.ReadClient();
        }
        using var http = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false, UseCookies = false, UseProxy = false
        }) { Timeout = TimeSpan.FromSeconds(20), MaxResponseContentBufferSize = 4_194_304 };
        var bmw = new Bmw(http, id.ToString(), TimeProvider.System, vault, stream);
        if (!headless) bmw.RetryStartupSave = () => RetrySave(Console.In, Console.Error);
        if (saved != null) bmw.Restore(saved.Refresh);
        else await bmw.LoginAsync((url, code) => Console.Error.WriteLine($"Open {url.AbsoluteUri} and enter {code} privately."), ct);
        if (login)
        {
            var command = stream ? "connect --stream" : "connect";
            Console.Error.WriteLine($"Encrypted login saved. Run bmw-mcp {command} to start the broker.");
            return;
        }
        if (fields != null)
        {
            Console.Error.Write($"Create one BMW container with {fields.Length} fields for client …{id.ToString()[^6..]}? Type CREATE: ");
            if (Console.ReadLine() != "CREATE") return;
            var created = await bmw.Request("containers", ct, fields);
            var container = created["containerId"]?.ToString();
            if (container is { Length: 13 } && container.All(char.IsAsciiLetterOrDigit))
                Console.Error.WriteLine($"Created container {container}. Use it immediately with bmw_telemetry.");
            else
                Console.Error.WriteLine("Created. Use bmw_containers to list active IDs.");
            return;
        }
        var vehicles = Session.Primary(await bmw.Request("vehicles/mappings", ct)).Distinct().ToArray();
        if (vehicles.Length == 0) throw new Failure("No primary BMW vehicle mapped.");
        if (headless && vehicles.Length != 1) throw new Failure("Use interactive connect to select a vehicle.");
        int index = 1;
        if (vehicles.Length > 1)
        {
            for (int i = 0; i < vehicles.Length; i++) Console.Error.WriteLine($"{i + 1}. …{vehicles[i][^4..]}");
            Console.Error.Write("Select car number: ");
            if (!int.TryParse(Console.ReadLine(), out index) || index < 1 || index > vehicles.Length)
                throw new Failure("Invalid selection.");
        }
        bmw.RetryStartupSave = null;
        var vin = vehicles[index - 1];
        bool sensitive = args is ["connect", "--sensitive"];
        if (stream && !bmw.PrepareStream(headless ? null : VaultKeys.ReadStreamUser))
        {
            Console.Error.WriteLine("Stream credentials unavailable. Using REST only. Check streaming authorization and run connect --stream interactively.");
            stream = false;
        }
        var readings = stream ? new StreamReadings(vin, sensitive, TimeProvider.System) : null;
        var session = new Session(bmw, vin, sensitive, TimeProvider.System, readings);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        void Cancel(object? sender, ConsoleCancelEventArgs e) { e.Cancel = true; stop.Cancel(); }
        Console.CancelKeyPress += Cancel;
        var maintenance = saved == null ? Task.CompletedTask : bmw.Maintain(stop.Token);
        var subscription = readings == null ? Task.CompletedTask : Streaming.Run(bmw, vin, readings, stop.Token);
        try { await new Broker().Listen(session.Read, stop.Token); }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        finally
        {
            Console.CancelKeyPress -= Cancel;
            stop.Cancel();
            try { await Task.WhenAll(maintenance, subscription); } catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        }
    }
}
