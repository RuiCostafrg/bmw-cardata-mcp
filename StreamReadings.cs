using System.Buffers;
using System.Text.Json;
using System.Text.Json.Nodes;

// The MQTT callback writes concurrently with the broker's serialized reads.
sealed class StreamReadings(string vin, bool sensitive, TimeProvider clock)
{
    readonly Dictionary<string, (DateTimeOffset Timestamp, JsonObject Field)> latest = [];

    public void Receive(ReadOnlySequence<byte> payload)
    {
        if (payload.Length > 262144) return;
        try
        {
            using var document = JsonDocument.Parse(payload, new() { MaxDepth = 8 });
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("vin", out var id) ||
                id.ValueKind != JsonValueKind.String || id.GetString() != vin ||
                !root.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Object) return;
            var now = clock.GetUtcNow();
            foreach (var item in data.EnumerateObject())
            {
                var key = item.Name;
                if (key.Length > 256 || !key.StartsWith("vehicle.", StringComparison.Ordinal) ||
                    (!sensitive && !Session.IsGeneral(key)) || item.Value.ValueKind != JsonValueKind.Object ||
                    !item.Value.TryGetProperty("timestamp", out var time) || time.ValueKind != JsonValueKind.String ||
                    !time.TryGetDateTimeOffset(out var stamp) || stamp > now || stamp <= now.AddMinutes(-10) ||
                    !item.Value.TryGetProperty("value", out var value) ||
                    value.ValueKind is JsonValueKind.Null or JsonValueKind.Object or JsonValueKind.Array ||
                    value.GetRawText().Length > 4096) continue;
                var field = new JsonObject { ["timestamp"] = stamp, ["value"] = JsonValue.Create(value.Clone()) };
                if (item.Value.TryGetProperty("unit", out var unit) && unit.ValueKind == JsonValueKind.String &&
                    unit.GetString() is { Length: <= 64 } label) field["unit"] = label;
                bool first;
                lock (latest)
                {
                    if (latest.TryGetValue(key, out var old) ? old.Timestamp >= stamp : latest.Count >= 1024) continue;
                    first = latest.Count == 0;
                    latest[key] = (stamp, field);
                }
                if (first) Console.Error.WriteLine("BMW MQTT accepted the first fresh field.");
            }
        }
        catch (JsonException) { }
        catch (InvalidOperationException) { } // Invalid UTF-8 in a JSON string.
    }

    // Only REST establishes which visible fields belong to this container.
    public JsonObject? Snapshot(JsonObject baseline, DateTimeOffset now)
    {
        if (baseline.Count == 0) return null;
        var fields = new JsonObject();
        lock (latest)
        {
            foreach (var (key, previous) in baseline)
            {
                if (!latest.TryGetValue(key, out var update) || update.Timestamp <= now.AddMinutes(-10) ||
                    update.Timestamp > now || (previous is JsonObject obj && obj["timestamp"] is JsonValue time &&
                    (!time.TryGetValue<DateTimeOffset>(out var prior) || prior > update.Timestamp))) return null;
                fields[key] = update.Field.DeepClone();
            }
        }
        var result = new JsonObject { ["telematicData"] = fields };
        if (!sensitive) result["filtered"] = true;
        return result;
    }
}
