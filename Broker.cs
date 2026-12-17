using System.IO.Pipes;
using System.Text.Json;
using ModelContextProtocol;

static class Broker
{
    const string Name = "bmw-cardata-mcp-v1";
    const PipeOptions Options = PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly;
    record Reply(string? Data, string? Error);

    public static async Task<string> Fetch(Query query, CancellationToken ct)
    {
        query.Validate();
        using var pipe = new NamedPipeClientStream(".", Name, PipeDirection.InOut, Options);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(55));
        try
        {
            await pipe.ConnectAsync(5000, timeout.Token);
            await JsonSerializer.SerializeAsync(pipe, query, cancellationToken: timeout.Token);
            await pipe.WriteAsync(new byte[] { 10 }, timeout.Token);
            await pipe.FlushAsync(timeout.Token);
            var reply = await JsonSerializer.DeserializeAsync<Reply>(pipe, cancellationToken: timeout.Token);
            return reply?.Data ?? throw new McpException(reply?.Error ?? "No response.");
        }
        catch (Exception e) when (e is not McpException)
        {
            throw new McpException("BMW session unavailable. Run bmw-mcp connect locally.");
        }
    }

    public static async Task Listen(Func<Query, CancellationToken, Task<string>> read, CancellationToken ct)
    {
        using var pipe = new NamedPipeServerStream(Name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, Options);
        Console.Error.WriteLine("Local session ready. Same-user applications can read it. Ctrl+C ends access.");
        while (!ct.IsCancellationRequested)
        {
            await pipe.WaitForConnectionAsync(ct);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            try
            {
                timeout.CancelAfter(TimeSpan.FromSeconds(5));
                var buffer = new byte[32768];
                var length = 0;
                do
                {
                    if (length == buffer.Length) throw new InvalidDataException();
                    var count = await pipe.ReadAsync(buffer.AsMemory(length), timeout.Token);
                    if (count == 0) throw new EndOfStreamException();
                    length += count;
                } while (buffer[length - 1] != (byte)'\n');
                var query = JsonSerializer.Deserialize<Query>(buffer.AsSpan(0, length))!;
                timeout.CancelAfter(TimeSpan.FromSeconds(45));
                Reply reply;
                try { reply = new(await read(query, timeout.Token), null); }
                catch (Failure e) { reply = new(null, e.Message); }
                catch (Exception) { reply = new(null, "BMW request failed. Check connection and permissions."); }
                await JsonSerializer.SerializeAsync(pipe, reply, cancellationToken: timeout.Token);
                await pipe.FlushAsync(timeout.Token);
            }
            catch (Exception e) when (e is IOException or OperationCanceledException or JsonException) { }
            finally { if (pipe.IsConnected) pipe.Disconnect(); }
        }
    }
}
