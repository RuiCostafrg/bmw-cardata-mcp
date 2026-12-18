using System.IO.Pipes;
using System.Text.Json;
using ModelContextProtocol;

// PRoot expands /tmp to a host path. Keep the Unix socket below the 108-byte limit.
sealed class Broker(string name = Broker.DefaultName)
{
    internal const string DefaultName = "bmw-v2";
    record Reply(string? Data, string? Error);

    public async Task<string> Fetch(Query query, CancellationToken ct)
    {
        query.Validate();
        using var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeIdentity.Options);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(55));
        try
        {
            await pipe.ConnectAsync(15000, timeout.Token);
            if (!PipeIdentity.Allows(pipe)) throw new UnauthorizedAccessException();
            await Write(pipe, query, timeout.Token);
            var reply = await Read<Reply>(pipe, 32 * 1024 * 1024, timeout.Token);
            await pipe.WriteAsync(new byte[] { 1 }, timeout.Token);
            return reply?.Data ?? throw new McpException(reply?.Error ?? "No response.");
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (TimeoutException) { throw new McpException("BMW session busy or offline. Check the local connect terminal."); }
        catch (Exception e) when (e is not McpException)
        {
            throw new McpException("BMW session unavailable. Run bmw-mcp connect locally.");
        }
    }

    public async Task Listen(Func<Query, CancellationToken, Task<string>> read, CancellationToken ct)
    {
        using var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeIdentity.Options | PipeOptions.FirstPipeInstance);
        if (Console.IsOutputRedirected) Console.WriteLine("ready");
        Console.Error.WriteLine("Local session ready. Same-user applications can read it. Ctrl+C ends access.");
        while (!ct.IsCancellationRequested)
        {
            try { await pipe.WaitForConnectionAsync(ct); }
            catch (UnauthorizedAccessException) { continue; }
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            try
            {
                timeout.CancelAfter(TimeSpan.FromSeconds(5));
                if (!PipeIdentity.Allows(pipe)) continue;
                var query = await Read<Query>(pipe, 32768, timeout.Token);
                timeout.CancelAfter(TimeSpan.FromSeconds(45));
                Reply reply;
                try { reply = new(await read(query, timeout.Token), null); }
                catch (Failure e) { reply = new(null, e.Message); }
                catch (Exception) { reply = new(null, "BMW request failed. Check connection and permissions."); }
                await Write(pipe, reply, timeout.Token);
                // Windows can discard unread bytes on Disconnect.
                timeout.CancelAfter(TimeSpan.FromSeconds(5));
                await pipe.ReadExactlyAsync(new byte[1], timeout.Token);
            }
            catch (Exception e) when (e is IOException or OperationCanceledException or JsonException or InvalidDataException) { }
            finally { if (pipe.IsConnected) pipe.Disconnect(); }
        }
    }

    static async Task Write<T>(Stream stream, T value, CancellationToken ct)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(value);
        await stream.WriteAsync(BitConverter.GetBytes(bytes.Length), ct);
        await stream.WriteAsync(bytes, ct);
        await stream.FlushAsync(ct);
    }

    static async Task<T> Read<T>(Stream stream, int limit, CancellationToken ct) where T : class
    {
        var header = new byte[4];
        await stream.ReadExactlyAsync(header, ct);
        var length = BitConverter.ToInt32(header);
        if (length < 1 || length > limit) throw new InvalidDataException();
        var body = new byte[length];
        await stream.ReadExactlyAsync(body, ct);
        return JsonSerializer.Deserialize<T>(body) ?? throw new InvalidDataException();
    }
}
