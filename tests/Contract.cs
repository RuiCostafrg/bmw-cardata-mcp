using System.IO.Pipes;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

if (args is ["worker-smoke"]) { await WorkerContract.Run(); return; }
if (args is ["quota-table"]) { QuotaContract.EmitTable(); return; }
if (args is ["managed"]) { ManagedContract.Run(); return; }
ManagedContract.Run();
await QuotaContract.Run();
using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(45));
var ct = stop.Token;
var mock = new Mock();
using var http = new HttpClient(mock);
var clock = new Clock();
var bmw = new Bmw(http, "synthetic", clock);
await bmw.LoginAsync((url, code) => Check(url.Host == "customer.bmwgroup.com" && code == "123456"), ct);
var vin = Session.Primary(await bmw.Request("vehicles/mappings", ct)).Single();
Check(vin == Mock.Vin);
var session = new Session(bmw, vin, false, clock);
var live = new Session(bmw, vin, true, clock);
var query = new Query("telemetry", "ABC1234567890");
var filtered = await session.Read(query, ct);
if (!filtered.Contains("travelledDistance") || filtered.Contains("latitude")) throw new Exception("Telemetry privacy failed");
Check(await session.Read(query, ct) == filtered && mock.Reads == 2);
Check((await live.Read(query, ct)).Contains("latitude"));
Check(!(await session.Read(new("vehicle"), ct)).Contains(vin));
Check((await live.Read(new("containers"), ct)).Contains("ABC1234567890"));
var created = await bmw.Request("containers", ct, ["vehicle.vehicle.travelledDistance"]);
Check(created["containerId"]?.ToString() == "XYZ1234567890");
try { await session.Read(new("settings"), ct); throw new Exception(); } catch (Failure) { }
clock.Offset = TimeSpan.FromHours(2);
await live.Read(new("charging", From: "2026-01-01", To: "2026-01-03", Cursor: "a&b"), ct);
Check(mock.Refreshed);
// A longer name is silently remapped per PRoot instance, breaking cross-session reads.
Check(Encoding.UTF8.GetByteCount("/data/data/com.termux/files/usr/var/lib/proot-distro/containers/ubuntu/rootfs/tmp/CoreFxPipe_" + Broker.DefaultName) < 108);
Check(PipeIdentity.Matches(12345, 12345, () => throw new Exception()));
Check(PipeIdentity.Matches(12345, 0, () => 12345));
if (PipeIdentity.Matches(12345, 0, () => 12346)) throw new Exception("Virtual root accepted");
Check(!PipeIdentity.Matches(12345, 0, () => null));
Check(!PipeIdentity.Matches(12345, 12346, () => 12345));
if (OperatingSystem.IsLinux())
{
    var own = PipeIdentity.TryKernelUid("self") ?? throw new Exception("Kernel UID unavailable");
    Check(PipeIdentity.TryKernelUid("missing-process") == null);
    var name = Guid.NewGuid().ToString("N")[..10];
    using var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
        PipeOptions.Asynchronous | PipeOptions.FirstPipeInstance);
    using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
    await Task.WhenAll(server.WaitForConnectionAsync(ct), client.ConnectAsync(ct));
    Check(PipeIdentity.AllowsLinuxPeer(client, own));
    Check(PipeIdentity.AllowsLinuxPeer(server, own));
    Check(!PipeIdentity.AllowsLinuxPeer(server, own + 1));
}
var broker = new Broker(Guid.NewGuid().ToString("N")[..10]);
var listener = broker.Listen(session.Read, ct);
try
{
    Check((await broker.Fetch(query, ct)).Contains("travelledDistance"));
    try { await broker.Fetch(new("settings"), ct); throw new Exception(); }
    catch (ModelContextProtocol.McpException e) { Check(e.Message.Contains("sensitive")); }
}
finally
{
    stop.Cancel();
    try { await listener; } catch (OperationCanceledException) { }
}
Console.WriteLine("BMW simulated contract passed.");
await VaultContract.Run();
await StreamContract.Run();

static void Check(bool ok)
{
    if (!ok) throw new Exception("Contract failed");
}

sealed class Clock : TimeProvider
{
    public TimeSpan Offset;
    public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddDays(1) + Offset;
}

sealed class Mock : HttpMessageHandler
{
    public const string Vin = "WBA00000000000000";
    public bool Streaming;
    public Action? OnRead, OnRefresh;
    public bool OmitUser;
    public int Reads;
    public HttpStatusCode? NextStatus;
    public bool Refreshed;
    public string? RefreshError;
    string challenge = "";

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
    {
        var url = req.RequestUri!;
        if (url.Scheme != "https") throw new Exception();
        if (url.Host == "customer.bmwgroup.com")
        {
            var form = (await req.Content!.ReadAsStringAsync(ct)).Split('&').Select(x => x.Split('='))
                .ToDictionary(x => x[0], x => WebUtility.UrlDecode(x[1]));
            if (url.AbsolutePath.EndsWith("/device/code"))
            {
                var expected = Streaming ? "authenticate_user openid cardata:streaming:read cardata:api:read"
                                         : "authenticate_user openid cardata:api:read";
                if (form["scope"] != expected || form["code_challenge_method"] != "S256") throw new Exception();
                challenge = form["code_challenge"];
                return Ok("""{"user_code":"123456","device_code":"device","verification_uri":"https://customer.bmwgroup.com/oneid/link","expires_in":300}""");
            }
            if (form["grant_type"] == "refresh_token")
            {
                if (RefreshError != null)
                    return new HttpResponseMessage(HttpStatusCode.BadRequest)
                    {
                        Content = new StringContent(new JsonObject { ["error"] = RefreshError }.ToJsonString())
                    };
                if (form["refresh_token"] != "rotate") throw new Exception();
                OnRefresh?.Invoke();
                ct.ThrowIfCancellationRequested();
                Refreshed = true;
                if (OmitUser)
                    return Ok("""{"access_token":"renewed","id_token":"mqtt-next","refresh_token":"rotated-token","expires_in":3600}""");
                return Ok("""{"access_token":"renewed","gcid":"00000000-0000-0000-0000-000000000001","id_token":"mqtt-next","refresh_token":"rotated-token","expires_in":3600}""");
            }
            var hash = SHA256.HashData(Encoding.ASCII.GetBytes(form["code_verifier"]));
            if (challenge != System.Buffers.Text.Base64Url.EncodeToString(hash) || form["device_code"] != "device") throw new Exception();
            return Ok("""{"access_token":"first","gcid":"00000000-0000-0000-0000-000000000001","id_token":"mqtt-first","refresh_token":"rotate","expires_in":3600}""");
        }
        if (url.Host != "api-cardata.bmwgroup.com" || req.Headers.GetValues("x-version").Single() != "v1" ||
            req.Headers.Authorization?.ToString() != (Refreshed ? "Bearer renewed" : "Bearer first")) throw new Exception();
        if (req.Method == HttpMethod.Post && url.AbsolutePath == "/customers/containers")
        {
            var body = JsonNode.Parse(await req.Content!.ReadAsStringAsync(ct))!;
            if (body["technicalDescriptors"]![0]?.ToString() != "vehicle.vehicle.travelledDistance")
                throw new Exception("Missing mileage descriptor");
            return new HttpResponseMessage(HttpStatusCode.Created)
            {
                Content = new StringContent("""{"containerId":"XYZ1234567890"}""")
            };
        }
        if (req.Method != HttpMethod.Get) throw new Exception("Unexpected write");
        Reads++;
        OnRead?.Invoke();
        if (NextStatus is { } status)
        {
            NextStatus = null;
            return new HttpResponseMessage(status);
        }
        return url.Segments.Last() switch
        {
            "mappings" => Ok("""[{"vin":"WBA00000000000000","mappingType":"PRIMARY"},{"vin":"WBA00000000000001","mappingType":"SECONDARY"}]"""),
            "basicData" => Ok("""{"vin":"WBA00000000000000","brand":"BMW"}"""),
            "containers" => Ok("""{"containers":[{"state":"ACTIVE","containerId":"ABC1234567890"}]}"""),
            "telematicData" when url.Query == "?containerId=ABC1234567890" =>
                Ok("""{"telematicData":{"vehicle.vehicle.travelledDistance":{"value":"123"},"latitude":{"value":"1"}}}"""),
            "chargingHistory" when url.Query.EndsWith("nextToken=a%26b") => Ok("{}"),
            _ => throw new Exception("Unexpected API call")
        };
    }

    static HttpResponseMessage Ok(string json) => new(HttpStatusCode.OK) { Content = new StringContent(json) };
}
