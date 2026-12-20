using System.Text.Json.Nodes;

sealed class Session(Bmw bmw, string vin, bool sensitive, TimeProvider clock, StreamReadings? stream = null)
{
    sealed record Cached(DateTimeOffset Retrieved, string Value, JsonObject? Fields)
    {
        public bool Fresh(DateTimeOffset now) => Retrieved.AddMinutes(10) > now;
        public bool Expired(DateTimeOffset now) => Fields == null ? !Fresh(now) : Retrieved.AddHours(1) <= now;
    }
    readonly Dictionary<string, Cached> cache = [];
    static readonly HashSet<string> General = [
        "vehicle.vehicle.travelledDistance", "vehicle.drivetrain.totalRemainingRange",
        "vehicle.drivetrain.lastRemainingRange", "vehicle.drivetrain.fuelSystem.level",
        "vehicle.drivetrain.fuelSystem.remainingFuel", "vehicle.drivetrain.electricEngine.charging.status",
        "vehicle.powertrain.electric.battery.stateOfCharge.displayed",
        "vehicle.powertrain.electric.battery.stateOfCharge.target",
        "vehicle.electricalSystem.battery.stateOfCharge", "vehicle.body.hood.isOpen",
        "vehicle.cabin.door.lock.status", "vehicle.cabin.door.status",
        "vehicle.drivetrain.electricEngine.remainingElectricRange",
        "vehicle.chassis.axle.row1.wheel.left.tire.pressure", "vehicle.chassis.axle.row1.wheel.right.tire.pressure",
        "vehicle.chassis.axle.row2.wheel.left.tire.pressure", "vehicle.chassis.axle.row2.wheel.right.tire.pressure",
        "vehicle.body.trunk.isOpen", "vehicle.body.trunk.isLocked"
    ];

    internal static bool IsGeneral(string key) => General.Contains(key);

    public static IEnumerable<string> Primary(JsonNode data)
    {
        var items = data as JsonArray ?? (data["mappings"] ?? data["vehicles"]) as JsonArray ?? new JsonArray(data.DeepClone());
        foreach (var item in items)
        {
            if (item?["mappingType"]?.ToString() is not (null or "PRIMARY")) continue;
            if (item?["vin"]?.ToString() is { Length: 17 } id && id.All(char.IsAsciiLetterOrDigit))
                yield return id;
        }
    }

    public async Task<string> Read(Query query, CancellationToken ct)
    {
        query.Validate();
        bmw.CheckAuthorization();
        if (!sensitive && query.Section is "charging" or "settings")
            throw new Failure("Requires a local connect --sensitive session.");

        var cursor = query.Cursor == null ? "" : "nextToken=" + Uri.EscapeDataString(query.Cursor);
        var endpoint = query.Section switch
        {
            "vehicle" => "basicData",
            "containers" => "containers",
            "telemetry" => "telematicData?containerId=" + query.Container,
            "tyres" => "smartMaintenanceTyreDiagnosis",
            "image" => "image",
            "settings" => "locationBasedChargingSettings" + (cursor == "" ? "" : "?" + cursor),
            "charging" => $"chargingHistory?from={query.From}T00:00:00Z&to={query.To}T00:00:00Z" +
                (cursor == "" ? "" : "&" + cursor),
            _ => throw new Failure("Unsupported request.")
        };
        var now = clock.GetUtcNow();
        foreach (var key in cache.Where(e => e.Value.Expired(now)).Select(e => e.Key).ToArray())
            cache.Remove(key);
        if (cache.TryGetValue(endpoint, out var saved))
        {
            if (saved.Fields != null && stream?.Snapshot(saved.Fields, now) is { } snapshot)
                return Format(snapshot, now, true);
            if (saved.Fresh(now)) return saved.Value;
        }
        var path = endpoint == "containers" ? endpoint : $"vehicles/{vin}/{endpoint}";
        JsonNode data;
        try { data = await bmw.Request(path, ct); }
        catch (Failure e) when (e.Status is 400 or 401 or 403 or 404 or 410)
        {
            // A refused or missing container must earn a new baseline. Keep it on quota errors.
            cache.Remove(endpoint);
            throw;
        }
        now = clock.GetUtcNow();
        bmw.CheckAuthorization();
        if (query.Section == "containers")
        {
            var containers = data as JsonArray ?? data["containers"]!.AsArray();
            data = new JsonArray(containers.Where(c => c?["state"]?.ToString() is null or "ACTIVE")
                .Select(c => (JsonNode?)c?["containerId"]?.DeepClone()).ToArray());
        }
        if (query.Section == "telemetry" && !sensitive)
        {
            var fields = data["telematicData"]!.AsObject();
            var visible = new JsonObject();
            foreach (var (key, value) in fields)
                if (IsGeneral(key)) visible[key] = value?.DeepClone();
            data = new JsonObject { ["telematicData"] = visible, ["filtered"] = true };
        }
        if (data is JsonObject obj) obj.Remove("vin");
        var result = Format(data, now, false);
        var baseline = stream != null && query.Section == "telemetry" ? data["telematicData"] as JsonObject : null;
        if (cache.Count >= 12 && !cache.ContainsKey(endpoint)) cache.Remove(cache.MinBy(pair => pair.Value.Retrieved).Key);
        cache[endpoint] = new(now, result, baseline);
        if (baseline != null && stream?.Snapshot(baseline, now) is { } fresh)
            return Format(fresh, now, true);
        return result;
    }

    string Format(JsonNode data, DateTimeOffset now, bool streamed)
    {
        var response = new JsonObject { ["retrievedUtc"] = now, ["data"] = data };
        if (streamed) response["source"] = "mqtt";
        return response.ToJsonString().Replace(vin, "[redacted]", StringComparison.OrdinalIgnoreCase);
    }
}
