using MQTTnet;
using MQTTnet.Formatter;
using MQTTnet.Protocol;

static class Streaming
{
    internal static MqttClientOptions Options(string user, string password) =>
        new MqttClientOptionsBuilder()
            .WithTcpServer("customer.streaming-cardata.bmwgroup.com", 9000)
            .WithTlsOptions(t => t.UseTls())
            .WithProtocolVersion(MqttProtocolVersion.V311)
            .WithClientId(Guid.NewGuid().ToString("N"))
            .WithCredentials(user, password)
            .WithCleanSession()
            .Build();

    internal static MqttClientSubscribeOptions Subscription(string topic) =>
        new MqttClientSubscribeOptionsBuilder()
            .WithTopicFilter(topic, MqttQualityOfServiceLevel.AtMostOnce).Build();

    internal static void ConfirmSubscription(MqttClientSubscribeResultCode code)
    {
        if (code != MqttClientSubscribeResultCode.GrantedQoS0)
            throw new Failure("Subscription rejected.");
        Console.Error.WriteLine("BMW MQTT subscription granted.");
    }

    internal static void ReportRetry(bool disconnected, int delay)
    {
        var status = disconnected ? "disconnected" : "unavailable";
        Console.Error.WriteLine($"BMW MQTT stream {status}. Retrying in {delay}s with REST fallback.");
        if (!disconnected) Console.Error.WriteLine("Check streaming subscription and login scope.");
    }

    public static async Task Run(Bmw bmw, string vin, StreamReadings readings, CancellationToken shutdown)
    {
        using var lifetimeStop = CancellationTokenSource.CreateLinkedTokenSource(shutdown, bmw.Revoked);
        var ct = lifetimeStop.Token;
        var factory = new MqttClientFactory();
        int delay = 5;
        while (!ct.IsCancellationRequested)
        {
            bool subscribed = false;
            try
            {
                var (user, password, lifetime) = await bmw.StreamCredentials(ct);
                if (lifetime <= TimeSpan.Zero) continue;
                using var renewal = CancellationTokenSource.CreateLinkedTokenSource(ct);
                renewal.CancelAfter(lifetime);
                using var client = factory.CreateMqttClient();
                var disconnected = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                client.DisconnectedAsync += _ => { disconnected.TrySetResult(); return Task.CompletedTask; };
                var topic = $"{user}/{vin}";
                client.ApplicationMessageReceivedAsync += e =>
                {
                    var message = e.ApplicationMessage;
                    if (!renewal.IsCancellationRequested && message.Topic == topic && !message.Retain)
                        readings.Receive(message.Payload);
                    return Task.CompletedTask;
                };
                await client.ConnectAsync(Options(user, password), renewal.Token);
                var result = await client.SubscribeAsync(Subscription(topic), renewal.Token);
                ConfirmSubscription(result.Items.Single().ResultCode);
                subscribed = true;
                var started = Environment.TickCount64;
                try { await disconnected.Task.WaitAsync(renewal.Token); }
                catch (OperationCanceledException) when (renewal.IsCancellationRequested)
                {
                    // Scheduled token renewal or shutdown, not a connection failure.
                    delay = 5;
                    continue;
                }
                if (Environment.TickCount64 - started > 60_000) delay = 5;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception) { /* MQTT errors may contain account or vehicle identifiers. */ }
            try { bmw.CheckAuthorization(); } catch (Failure) { return; }
            if (ct.IsCancellationRequested) return;
            ReportRetry(subscribed, delay);
            await Task.Delay(TimeSpan.FromSeconds(delay), ct);
            delay = Math.Min(delay * 2, 300);
        }
    }
}
