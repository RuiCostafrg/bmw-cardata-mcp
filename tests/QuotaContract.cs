using System.Net;

static class QuotaContract
{
    static void Check(bool success)
    {
        if (!success) throw new Exception("Quota contract failed");
    }

    // Row n+1 records decisions after n ordinary attempts, with a throttle or rollover.
    public static void EmitTable()
    {
        var now = DateTimeOffset.UnixEpoch;
        Console.WriteLine("---- MODULE Decisions ----");
        foreach (var scenario in new[] { "Regular", "Throttled", "Tomorrow" })
        {
            var decisions = new List<string>();
            for (int attempts = 0; attempts <= 50; attempts++)
            {
                var quota = new Quota();
                for (int i = 0; i < attempts; i++) quota.TryReserve(now);
                if (scenario == "Throttled" && attempts > 0) quota.Exhaust();
                bool allowed = quota.TryReserve(scenario == "Tomorrow" ? now.AddDays(1) : now);
                decisions.Add(allowed ? "TRUE" : "FALSE");
            }
            Console.WriteLine($"{scenario} == <<{string.Join(", ", decisions)}>>");
        }
        Console.WriteLine("====");
    }

    public static async Task Run()
    {
        var now = DateTimeOffset.UnixEpoch.AddDays(1);
        // Every possible point of a throttle, then a rollover and a full next day.
        for (int throttle = 0; throttle <= 50; throttle++)
        {
            var quota = new Quota();
            for (int i = 0; i < throttle; i++) Check(quota.TryReserve(now));
            if (throttle > 0) quota.Exhaust();
            for (int i = 0; i <= 50; i++)
                Check(quota.TryReserve(now.ToOffset(TimeSpan.FromHours(-5))) == (throttle == 0 && i < 50));
            Check(!quota.TryReserve(now.AddDays(-1)));
            Check(!quota.TryReserve(now.AddHours(23)));
            for (int i = 0; i <= 50; i++) Check(quota.TryReserve(now.AddDays(1)) == (i < 50));
        }

        var mock = new Mock();
        var clock = new Clock { Offset = TimeSpan.FromDays(1) - TimeSpan.FromMinutes(1) };
        using var http = new HttpClient(mock);
        var bmw = new Bmw(http, "synthetic", clock);
        await bmw.LoginAsync((_, _) => { }, default);
        async Task Denied()
        {
            try { await bmw.Request("vehicles/mappings", default); }
            catch (Failure e) when (e.Message.StartsWith("Daily BMW quota")) { return; }
            throw new Exception("Quota contract failed");
        }
        mock.NextStatus = HttpStatusCode.Unauthorized;
        await bmw.Request("vehicles/mappings", default);
        for (int i = 2; i < 50; i++) await bmw.Request("vehicles/mappings", default);
        await Denied();
        Check(mock.Reads == 50);
        clock.Offset = TimeSpan.FromDays(1);
        mock.NextStatus = HttpStatusCode.TooManyRequests;
        try { await bmw.Request("vehicles/mappings", default); throw new Exception("Throttle missed"); }
        catch (Failure e) when (e.Message.StartsWith("BMW returned HTTP 429")) { }
        await Denied();
        Check(mock.Reads == 51);
    }
}
