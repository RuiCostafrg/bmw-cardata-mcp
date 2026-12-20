using System.Text;
using System.Text.Json.Nodes;

static class StreamContract
{
    static void Check(bool success)
    {
        if (!success) throw new Exception("Streaming contract failed");
    }

    public static async Task Run()
    {
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = stop.Token;
        var clock = new Clock();
        var mock = new Mock { Streaming = true };
        using var http = new HttpClient(mock);
        var bmw = new Bmw(http, "synthetic", clock, stream: true);
        await bmw.LoginAsync((_, _) => { }, ct);
        var auth = await bmw.StreamCredentials(ct);
        Check(auth.Password == "mqtt-first" && auth.Lifetime == TimeSpan.FromSeconds(3510));
        var options = Streaming.Options(auth.User, auth.Password);
        Check(options.ProtocolVersion == MQTTnet.Formatter.MqttProtocolVersion.V311 && options.CleanSession);
        Check(options.ChannelOptions is MQTTnet.MqttClientTcpOptions
        {
            RemoteEndpoint: System.Net.DnsEndPoint { Host: "customer.streaming-cardata.bmwgroup.com", Port: 9000 },
            TlsOptions.UseTls: true
        });
        var topic = $"{auth.User}/{Mock.Vin}";
        var filter = Streaming.Subscription(topic).TopicFilters.Single();
        Check(filter.Topic == topic && filter.QualityOfServiceLevel == MQTTnet.Protocol.MqttQualityOfServiceLevel.AtMostOnce);
        var restored = new Bmw(http, "synthetic", clock, stream: true);
        restored.Restore("rotate");
        var resumed = await restored.StreamCredentials(ct);
        Check(resumed.User == auth.User && resumed.Password == "mqtt-next");
        Check(restored.PrepareStream(() => throw new Exception("Unexpected prompt")));
        mock.OmitUser = true;
        var missing = new Bmw(http, "synthetic", clock, stream: true);
        missing.Restore("rotate");
        await missing.Request("vehicles/mappings", ct);
        Check(!missing.PrepareStream(null) && !missing.PrepareStream(() => "bad/+"));
        // A fresh broker can take the portal username without storing it.
        var interactive = new Bmw(http, "synthetic", clock, stream: true);
        interactive.Restore("rotate");
        await interactive.Request("vehicles/mappings", ct);
        Check(interactive.PrepareStream(() => auth.User));
        Check((await interactive.StreamCredentials(ct)).User == auth.User);
        mock.Reads = 0;
        mock.Refreshed = false;
        var stream = new StreamReadings(Mock.Vin, false, clock);
        var session = new Session(bmw, Mock.Vin, false, clock, stream);
        var query = new Query("telemetry", "ABC1234567890");
        const string distance = "vehicle.vehicle.travelledDistance";
        const string location = "vehicle.cabin.infotainment.navigation.currentLocation.latitude";
        void Send(string value, double minutes = 0, string vin = Mock.Vin)
        {
            var stamp = clock.GetUtcNow().AddMinutes(minutes);
            var payload = new JsonObject
            {
                ["vin"] = vin,
                ["data"] = new JsonObject
                {
                    [distance] = new JsonObject { ["timestamp"] = stamp, ["value"] = value, ["unit"] = "km", ["private"] = true },
                    [location] = new JsonObject { ["timestamp"] = stamp, ["value"] = "private" }
                }
            };
            stream.Receive(new(Encoding.UTF8.GetBytes(payload.ToJsonString())));
        }
        var originalError = Console.Error;
        using var diagnostics = new StringWriter();
        try
        {
            Console.SetError(diagnostics);
            try
            {
                Streaming.ConfirmSubscription(MQTTnet.MqttClientSubscribeResultCode.UnspecifiedError);
                throw new Exception("Rejected subscription accepted");
            }
            catch (Failure) { }
            stream.Receive(new("{"u8.ToArray()));
            Send("wrong", vin: "WBA00000000000001");
            Send("old", -10);
            Send("future", 1);
            Check(diagnostics.ToString() == "");
            Streaming.ConfirmSubscription(MQTTnet.MqttClientSubscribeResultCode.GrantedQoS0);
            Send("first-" + Mock.Vin, -9.5);
            Send("expires-during-request", -9);
            Send("duplicate", -9);
            Streaming.ReportRetry(true, 5);
            Streaming.ReportRetry(false, 10);
            Check(diagnostics.ToString() == string.Join(Environment.NewLine,
                "BMW MQTT subscription granted.",
                "BMW MQTT accepted the first fresh field.",
                "BMW MQTT stream disconnected. Retrying in 5s with REST fallback.",
                "BMW MQTT stream unavailable. Retrying in 10s with REST fallback.",
                "Check streaming subscription and login scope.", ""));
        }
        finally { Console.SetError(originalError); }
        mock.OnRead = () => clock.Offset += TimeSpan.FromMinutes(1);
        var initial = await session.Read(query, ct);
        mock.OnRead = null;
        Check(!initial.Contains("mqtt") && mock.Reads == 1);
        clock.Offset = TimeSpan.FromMinutes(11);
        Send("new-" + Mock.Vin);
        Send("older", -1);
        var fresh = await session.Read(query, ct);
        Check(fresh.Contains("mqtt") && fresh.Contains("new-[redacted]") && fresh.Contains("km") &&
            !fresh.Contains("private") && !fresh.Contains(Mock.Vin) && mock.Reads == 1);
        Check(stream.Snapshot(new JsonObject { [location] = null }, clock.GetUtcNow()) == null);
        Check(stream.Snapshot(new JsonObject { [distance] = null, ["vehicle.body.hood.isOpen"] = null }, clock.GetUtcNow()) == null);
        var newer = JsonNode.Parse("""{"vehicle.vehicle.travelledDistance":{"timestamp":"1970-01-02T00:12:00Z"}}""")!;
        Check(stream.Snapshot(newer.AsObject(), clock.GetUtcNow()) == null);
        clock.Offset += TimeSpan.FromMinutes(10);
        Check(!(await session.Read(query, ct)).Contains("mqtt") && mock.Reads == 2);
        clock.Offset += TimeSpan.FromMinutes(11);
        for (int i = 0; i < 2; i++)
        {
            mock.NextStatus = System.Net.HttpStatusCode.Forbidden;
            try { await session.Read(query, ct); throw new Exception("Denied container served"); }
            catch (Failure e) when (e.Status == 403) { }
            Send("after-denial");
        }
        Check((await session.Read(query, ct)).Contains("after-denial") && mock.Reads == 5);
        mock.NextStatus = System.Net.HttpStatusCode.TooManyRequests;
        clock.Offset += TimeSpan.FromMinutes(11);
        for (int i = 0; i < 2; i++)
        {
            try { await session.Read(query, ct); throw new Exception("Expected quota failure"); }
            catch (Failure) { }
        }
        Check(mock.Reads == 6);
        Send("after-quota");
        Check((await session.Read(query, ct)).Contains("after-quota") && mock.Reads == 6);
        clock.Offset = TimeSpan.FromHours(1);
        Check((await bmw.StreamCredentials(ct)).Password == "mqtt-next");
        mock.RefreshError = "invalid_grant";
        clock.Offset += TimeSpan.FromHours(1);
        try { await bmw.StreamCredentials(ct); throw new Exception("Expected revocation"); }
        catch (Failure) { }
        Check(bmw.Revoked.IsCancellationRequested);
        Send("revoked");
        try { await session.Read(query, ct); throw new Exception("Revoked stream served"); }
        catch (Failure e) { Check(e.Message.Contains("revoked")); }
        Console.WriteLine("Synthetic streaming contract passed.");
    }
}
