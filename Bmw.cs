using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

sealed class Failure(string message, int? status = null) : Exception(message)
{
    public int? Status { get; } = status;
}

// Only the interactive broker owns this object. Calls are serialized by the pipe listener.
sealed class Bmw(HttpClient http, string client, TimeProvider clock, Vault? vault = null, bool stream = false)
{
    const string Login = "https://customer.bmwgroup.com/gcdm/oauth/";
    const string Api = "https://api-cardata.bmwgroup.com/customers/";
    string? gcid, idToken;
    string access = "", refresh = "";
    DateTimeOffset expires, nextRenewal;
    readonly SemaphoreSlim tokenLock = new(1, 1);

    public void Restore(string savedRefresh) => refresh = savedRefresh;

    // Called after the mapping request and before any background work starts.
    public bool PrepareStream(Func<string?>? prompt)
    {
        if (!stream || string.IsNullOrWhiteSpace(idToken)) return false;
        if (string.IsNullOrWhiteSpace(gcid)) gcid = prompt?.Invoke();
        return Guid.TryParseExact(gcid, "D", out var id) && id != Guid.Empty;
    }

    bool pendingSave;
    readonly CancellationTokenSource revocation = new();
    public CancellationToken Revoked => revocation.Token;
    public Func<bool>? RetryStartupSave { get; set; }

    public void CheckAuthorization()
    {
        if (Revoked.IsCancellationRequested) throw new Failure("BMW authorization expired or was revoked. Stop the broker, run logout, then login.");
    }

    public async Task<(string User, string Password, TimeSpan Lifetime)> StreamCredentials(CancellationToken ct)
    {
        if (!stream) throw new Failure("Streaming disabled.");
        await EnsureAccess(false, ct);
        await tokenLock.WaitAsync(ct);
        try
        {
            CheckAuthorization();
            PersistPending();
            if (!Guid.TryParseExact(gcid, "D", out _) || string.IsNullOrWhiteSpace(idToken))
                throw new Failure("Streaming credentials unavailable.");
            return (gcid!, idToken, expires - clock.GetUtcNow());
        }
        finally { tokenLock.Release(); }
    }

    async Task<string> EnsureAccess(bool maintenance, CancellationToken ct, string? rejected = null)
    {
        await tokenLock.WaitAsync(ct);
        try
        {
            CheckAuthorization();
            PersistPending();
            if (rejected != null && rejected == access) expires = default;
            if (clock.GetUtcNow() < (maintenance ? nextRenewal : expires)) return access;
            if (refresh.Length == 0) throw new Failure("Reconnect to BMW.");
            // Once BMW rotates a saved login, shutdown must not discard the response.
            // Connect bounds the exchange with HttpClient's 20-second timeout.
            ct.ThrowIfCancellationRequested();
            var response = await Form("token", new() { ["grant_type"] = "refresh_token", ["refresh_token"] = refresh },
                vault == null ? ct : CancellationToken.None);
            if (response["error"]?.ToString() == "invalid_grant")
            {
                idToken = gcid = null;
                refresh = access = "";
                expires = nextRenewal = default;
                revocation.Cancel();
                try { vault?.Forget(); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException or Failure)
                {
                    Console.Error.WriteLine("Could not remove revoked login. Check storage and retry logout.");
                }
                CheckAuthorization();
            }
            if (response["error"] != null) throw new Failure("BMW token renewal failed. Retry later.");
            Accept(response);
            return access;
        }
        finally { tokenLock.Release(); }
    }

    public async Task Maintain(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(6), clock);
        while (await timer.WaitForNextTickAsync(ct))
        {
            try { await EnsureAccess(true, ct); }
            catch (Failure e) when (Revoked.IsCancellationRequested)
            {
                Console.Error.WriteLine(e.Message);
                return;
            }
            catch (Exception) when (!ct.IsCancellationRequested)
            {
                Console.Error.WriteLine("BMW renewal failed. Check the connection or sign in again.");
            }
        }
    }
    readonly Quota quota = new();

    static string Encode(byte[] data) => Convert.ToBase64String(data).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    async Task<JsonNode> Form(string endpoint, Dictionary<string, string> fields, CancellationToken ct)
    {
        fields.Add("client_id", client);
        using var request = new HttpRequestMessage(HttpMethod.Post, Login + endpoint)
        {
            Content = new FormUrlEncodedContent(fields)
        };
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await http.SendAsync(request, ct);
        if ((int)response.StatusCode >= 500)
            throw new Failure("BMW authorization service unavailable. Try later.");
        JsonNode? body;
        try { body = JsonNode.Parse(await response.Content.ReadAsStringAsync(ct)); }
        catch (System.Text.Json.JsonException) { throw new Failure("Invalid BMW authorization response."); }
        if (body is not JsonObject) throw new Failure("Missing BMW authorization response.");
        if (!response.IsSuccessStatusCode && body["error"] is null)
            throw new Failure("BMW rejected authorization. Check the client and API subscription.");
        return body;
    }

    public async Task LoginAsync(Action<Uri, string> prompt, CancellationToken ct)
    {
        var verifier = Encode(RandomNumberGenerator.GetBytes(64));
        var device = await Form("device/code", new()
        {
            ["scope"] = stream ? "authenticate_user openid cardata:streaming:read cardata:api:read"
                               : "authenticate_user openid cardata:api:read",
            ["response_type"] = "device_code",
            ["code_challenge"] = Encode(SHA256.HashData(Encoding.ASCII.GetBytes(verifier))),
            ["code_challenge_method"] = "S256"
        }, ct);
        if (device["error"] != null) throw new Failure("Check your CarData API subscription and client ID.");
        var uri = new Uri(device["verification_uri"]!.ToString());
        var code = device["user_code"]!.ToString();
        if (uri.Scheme != "https" || !uri.IsDefaultPort || uri.UserInfo.Length != 0 ||
            !(uri.Host.EndsWith(".bmwgroup.com", StringComparison.OrdinalIgnoreCase) ||
              uri.Host.EndsWith(".bmw.com", StringComparison.OrdinalIgnoreCase)) ||
            code.Length is < 1 or > 32 || !code.All(c => char.IsAsciiLetterOrDigit(c) || c == '-'))
            throw new Failure("Unexpected verification URL or code.");
        var deadline = clock.GetUtcNow().AddSeconds((int)device["expires_in"]!);
        var seconds = Math.Max(5, (int?)device["interval"] ?? 5);
        prompt(uri, code);
        while (clock.GetUtcNow().AddSeconds(seconds) < deadline)
        {
            await Task.Delay(TimeSpan.FromSeconds(seconds), clock, ct);
            var result = await Form("token", new()
            {
                ["device_code"] = device["device_code"]!.ToString(),
                ["code_verifier"] = verifier,
                ["grant_type"] = "urn:ietf:params:oauth:grant-type:device_code"
            }, ct);
            switch (result["error"]?.ToString())
            {
                case "authorization_pending": continue;
                case "slow_down": seconds += 5; continue;
                case null: Accept(result); return;
                default: throw new Failure("BMW authorization declined or expired.");
            }
        }
        throw new Failure("Device code expired. Start connect again.");
    }

    void Accept(JsonNode result)
    {
        var issued = result["access_token"]?.GetValue<string>();
        var next = result["refresh_token"]?.GetValue<string>() ?? refresh;
        if (result["error"] != null || string.IsNullOrWhiteSpace(issued) ||
            (vault != null && string.IsNullOrWhiteSpace(next)) ||
            !int.TryParse(result["expires_in"]?.ToString(), out int lifetime) || lifetime <= 90)
            throw new Failure("Incomplete token response from BMW. Try again.");

        if (stream)
        {
            if (result["gcid"]?.ToString() is { Length: > 0 } user) gcid = user;
            idToken = result["id_token"]?.ToString();
        }
        access = issued;
        refresh = next;
        expires = clock.GetUtcNow().AddSeconds(lifetime - 90);
        nextRenewal = clock.GetUtcNow().AddDays(7);
        pendingSave = vault != null;
        PersistPending();
    }

    // BMW may already have invalidated the previous token. Never rotate again
    // or use this access token until the current pair has been committed.
    void PersistPending()
    {
        while (pendingSave)
        {
            try
            {
                vault!.Save(Guid.Parse(client), refresh);
                pendingSave = false;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or CryptographicException)
            {
                if (RetryStartupSave == null)
                    throw new Failure("Cannot save renewed login. Check storage and retry before stopping the broker.");
                if (!RetryStartupSave())
                    throw new Failure("Login save abandoned. You may need to authorize BMW again.");
            }
        }
    }

    public async Task<JsonNode> Request(string path, CancellationToken ct, string[]? create = null)
    {
        var token = await EnsureAccess(false, ct);
        using var first = await Send(path, create, token, ct);
        if (first.StatusCode == System.Net.HttpStatusCode.Unauthorized && create == null)
        {
            var renewed = await EnsureAccess(false, ct, token);
            using var retry = await Send(path, null, renewed, ct);
            return await Decode(retry, path, ct);
        }
        return await Decode(first, path, ct);
    }

    async Task<HttpResponseMessage> Send(string path, string[]? create, string token, CancellationToken ct)
    {
        if (!quota.TryReserve(clock.GetUtcNow())) throw new Failure("Daily BMW quota reached. Try after midnight UTC.");

        using var request = new HttpRequestMessage(create == null ? HttpMethod.Get : HttpMethod.Post, Api + path);
        if (create != null)
            request.Content = JsonContent.Create(new { name = "CarData MCP", purpose = "Personal vehicle data", technicalDescriptors = create });
        request.Headers.Authorization = new("Bearer", token);
        request.Headers.Add("x-version", "v1");
        bool image = path.EndsWith("/image", StringComparison.Ordinal);
        request.Headers.Accept.ParseAdd(image ? "*/*" : "application/json");
        return await http.SendAsync(request, ct);
    }

    async Task<JsonNode> Decode(HttpResponseMessage response, string path, CancellationToken ct)
    {
        if ((int)response.StatusCode == 429) quota.Exhaust();
        if (!response.IsSuccessStatusCode)
            throw new Failure($"BMW returned HTTP {(int)response.StatusCode}. Check permission, quota and data availability.", (int)response.StatusCode);
        if (path.EndsWith("/image", StringComparison.Ordinal))
            return new JsonObject { ["base64"] = Convert.ToBase64String(await response.Content.ReadAsByteArrayAsync(ct)) };
        return JsonNode.Parse(await response.Content.ReadAsStringAsync(ct)) ?? throw new Failure("No BMW data.");
    }
}
