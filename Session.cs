using System.Text.Json.Nodes;

sealed class Session(Bmw bmw, string vin, bool sensitive, TimeProvider clock)
{
    readonly Dictionary<string, (DateTimeOffset Until, string Value)> cache = [];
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
        foreach (var key in cache.Where(e => e.Value.Until <= now).Select(e => e.Key).ToArray())
            cache.Remove(key);
        if (cache.TryGetValue(endpoint, out var saved)) return saved.Value;
        var path = endpoint == "containers" ? endpoint : $"vehicles/{vin}/{endpoint}";
        var data = await bmw.Request(path, ct);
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
                if (General.Contains(key)) visible[key] = value?.DeepClone();
            data = new JsonObject { ["telematicData"] = visible, ["filtered"] = true };
        }
        if (data is JsonObject obj) obj.Remove("vin");
        var result = new JsonObject { ["retrievedUtc"] = now, ["data"] = data }.ToJsonString()
            .Replace(vin, "[redacted]", StringComparison.OrdinalIgnoreCase);
        if (cache.Count >= 12) cache.Remove(cache.MinBy(pair => pair.Value.Until).Key);
        cache[endpoint] = (now.AddMinutes(10), result);
        return result;
    }
}
