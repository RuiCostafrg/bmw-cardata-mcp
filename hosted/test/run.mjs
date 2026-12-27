// End-to-end test in local Wrangler with a fake GitHub on loopback. No real account is used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const [port, inspector, githubPort] = [8791, 9791, 8792];
const origin = `http://localhost:${port}`, github = `http://127.0.0.1:${githubPort}`;
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
const owner = "1001", friend = "2002", stranger = "100", secret = "test-secret";
const state = mkdtempSync(join(tmpdir(), "hosted-"));
const s256 = value => createHash("sha256").update(value).digest("base64url");
const started = Date.now();
let checks = 0;
const ok = name => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(5)} ok ${++checks} ${name}`);

// The fake GitHub checks the client secret and PKCE, as the real one does.
const codes = new Map();
const fake = createServer(async (request, response) => {
  const reply = (status, body) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (request.url === "/login/oauth/access_token") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body), code = codes.get(form.get("code"));
    codes.delete(form.get("code"));
    if (!code || form.get("client_secret") !== secret || s256(form.get("code_verifier") ?? "") !== code.challenge)
      return reply(200, { error: "bad_verification_code" });
    return reply(200, { access_token: "gh-" + code.id });
  }
  const id = /^Bearer gh-(\d+)$/.exec(request.headers.authorization ?? "")?.[1];
  return request.url === "/user" && id ? reply(200, { id: Number(id), login: "someone" }) : reply(401, {});
});

let worker;
async function start(allowed) {
  const vars = { PUBLIC_ORIGIN: origin, ALLOWED_GITHUB_IDS: allowed, GITHUB_CLIENT_ID: "test-client", GITHUB_CLIENT_SECRET: secret, TEST_GITHUB_ORIGIN: github };
  worker = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", String(inspector), "--persist-to", state, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])],
    { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  let output = "";
  await new Promise((resolve, reject) => {
    const read = chunk => { output += chunk; if (output.includes("Ready on")) resolve(); };
    worker.stdout.on("data", read);
    worker.stderr.on("data", read);
    worker.once("exit", () => reject(new Error(output)));
  });
}
async function stop() {
  const gone = once(worker, "exit");
  try { process.kill(-worker.pid, "SIGKILL"); } catch { return; }
  await gone;
}

const post = (path, form, headers = {}) => fetch(origin + path, { method: "POST", body: new URLSearchParams(form), redirect: "manual", headers });
const register = (redirects, extra = {}) => fetch(origin + "/oauth/register", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ client_name: "<script>alert(1)</script>", redirect_uris: redirects, token_endpoint_auth_method: "none", ...extra }),
});
// A browser with its own cookies.
function browser() {
  const jar = new Map();
  return async (url, form) => {
    const response = await fetch(url, { redirect: "manual", ...(form && { method: "POST", body: new URLSearchParams(form) }),
      headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const cookie of response.headers.getSetCookie()) {
      assert.match(cookie, /^__Host-.*HttpOnly/i);
      assert.match(cookie, /Secure/i);
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie);
      if (value && !/max-age=0/i.test(cookie)) jar.set(name, value); else jar.delete(name);
    }
    return response;
  };
}
function authorizeUrl(clientId, changes = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, state: "client-state",
    scope: "cardata:read", code_challenge: s256(verifier), code_challenge_method: "S256", resource: origin + "/mcp" });
  for (const [key, value] of Object.entries(changes)) if (value === null) query.delete(key); else query.set(key, value);
  return { url: `${origin}/authorize?${query}`, verifier };
}
async function consent(visit, url, decision = "approve") {
  const page = await visit(url), html = await page.text();
  assert.equal(page.status, 200, html);
  const handle = /name="handle" value="([^"]+)"/.exec(html)[1];
  return { page, html, handle, next: await visit(origin + "/authorize", { handle, decision }) };
}
// What GitHub does after the user agrees.
function agree(response, id) {
  const url = new URL(response.headers.get("Location"));
  assert.equal(url.origin, github);
  assert.equal(url.searchParams.get("redirect_uri"), origin + "/callback");
  assert.equal(url.searchParams.has("scope"), false, "asked GitHub for access it does not need");
  const code = randomBytes(8).toString("hex");
  codes.set(code, { id, challenge: url.searchParams.get("code_challenge") });
  return `${origin}/callback?${new URLSearchParams({ code, state: url.searchParams.get("state") })}`;
}
async function signIn(clientId, id = owner) {
  const visit = browser(), { url, verifier } = authorizeUrl(clientId);
  const { next } = await consent(visit, url);
  return { verifier, response: await visit(agree(next, id)) };
}
const exchange = (clientId, code, verifier) => post("/oauth/token",
  { grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier, resource: origin + "/mcp" });
const mcp = (token, headers = {}) => fetch(origin + "/mcp", {
  method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token && { Authorization: "Bearer " + token }), ...headers },
});

fake.listen(githubPort, "127.0.0.1");
await once(fake, "listening");
try {
  await start(`${owner}, ${friend}`);

  const refused = await mcp();
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get("WWW-Authenticate"), /resource_metadata=/);
  assert.equal((await mcp("made-up")).status, 401);
  ok("no token and a made-up token are refused");

  for (const bad of ["https://evil.example/callback", "https://claude.ai.evil.example/x", "http://claude.ai/x", "https://claude.ai:8443/x", "https://user@claude.ai/x", "javascript:alert(1)"])
    assert.ok((await register([bad])).status >= 400, bad);
  assert.ok((await register([redirectUri, "https://evil.example/x"])).status >= 400);
  const registered = await register([redirectUri]);
  assert.equal(registered.status, 201);
  const clientId = (await registered.json()).client_id;
  ok("only known apps can register");

  const visit = browser(), { url, verifier } = authorizeUrl(clientId);
  const { page, html, handle, next } = await consent(visit, url);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /claude\.ai/);
  assert.match(page.headers.get("Content-Security-Policy"), /default-src 'none'.*frame-ancestors 'none'/);
  ok("consent page names the app, escapes it and cannot be framed");

  const back = agree(next, owner);
  assert.equal((await browser()(back)).status, 400, "callback worked in another browser");
  const finished = await visit(back);
  assert.equal(finished.status, 302, await finished.clone().text());
  const target = new URL(finished.headers.get("Location"));
  assert.equal(target.origin + target.pathname, redirectUri);
  assert.equal(target.searchParams.get("state"), "client-state");
  assert.equal((await visit(back)).status, 400, "callback worked twice");
  assert.equal((await visit(origin + "/authorize", { handle, decision: "approve" })).status, 400, "consent worked twice");
  ok("sign-in works once and only in the browser that started it");

  const code = target.searchParams.get("code");
  assert.equal((await exchange(clientId, code, "wrong".repeat(10))).status, 400);
  const again = await signIn(clientId), code2 = new URL(again.response.headers.get("Location")).searchParams.get("code");
  const issued = await exchange(clientId, code2, again.verifier);
  assert.equal(issued.status, 200, await issued.clone().text());
  const tokens = await issued.json();
  assert.equal(tokens.expires_in, 3600);
  ok("a code needs the matching PKCE proof");

  assert.equal((await mcp(tokens.access_token)).status, 200);
  assert.equal((await mcp(tokens.access_token.slice(0, -1) + (tokens.access_token.endsWith("a") ? "b" : "a"))).status, 401);
  assert.equal((await mcp(tokens.access_token, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await fetch(origin + "/mcp?access_token=" + tokens.access_token)).status, 401);
  ok("the token works, a changed token and another website do not");

  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + tokens.access_token } } }));
  assert.deepEqual((await client.listTools()).tools.map(x => x.name), ["connection_status"]);
  assert.match((await client.callTool({ name: "connection_status", arguments: {} })).content[0].text, /signed in/);
  await client.close();
  ok("the official MCP client lists and calls the tool");

  const outsider = await signIn(clientId, stranger);
  assert.equal(outsider.response.status, 403);
  assert.equal(outsider.response.headers.get("Location"), null);
  ok("an account that is not invited gets no code");

  const invited = await signIn(clientId, friend);
  assert.equal(invited.response.status, 302);
  const friendCode = new URL(invited.response.headers.get("Location")).searchParams.get("code");
  const friendTokens = await (await exchange(clientId, friendCode, invited.verifier)).json();
  assert.equal((await mcp(friendTokens.access_token)).status, 200);
  assert.equal((await mcp(tokens.access_token)).status, 200);
  ok("two invited people are signed in at the same time");

  const cross = browser(), attack = authorizeUrl(clientId);
  const form = await consent(cross, attack.url, "deny");
  assert.equal(new URL(form.next.headers.get("Location")).searchParams.get("error"), "access_denied");
  const forged = /name="handle" value="([^"]+)"/.exec(await (await cross(authorizeUrl(clientId).url)).text())[1];
  assert.equal((await post("/authorize", { handle: forged, decision: "approve" })).status, 400);
  ok("cancel works and another site cannot submit the consent form");

  for (const changes of [{ code_challenge: null, code_challenge_method: null }, { code_challenge_method: "plain" }, { resource: "https://other.example/mcp" }]) {
    const response = await browser()(authorizeUrl(clientId, changes).url);
    assert.ok(response.status === 400 || new URL(response.headers.get("Location")).searchParams.has("error"), JSON.stringify(changes));
  }
  const wrongRedirect = await browser()(authorizeUrl(clientId, { redirect_uri: "https://claude.ai/other" }).url);
  assert.equal(wrongRedirect.status, 400);
  ok("requests without PKCE, for another server or to another address are refused");

  if (process.env.ONLINE) { // Reads the public metadata documents of Claude and VS Code.
    const claude = await browser()(authorizeUrl("https://claude.ai/oauth/mcp-oauth-client-metadata").url);
    assert.equal(claude.status, 200);
    assert.match(await claude.text(), /published by <strong>claude\.ai</);
    const other = await browser()(authorizeUrl("https://vscode.dev/oauth/client-metadata.json", { redirect_uri: "https://vscode.dev/redirect" }).url);
    assert.equal(other.status, 400);
    assert.match(await other.text(), /only accepts known apps/);
    ok("Claude is recognized by its published identity and an unlisted site is refused");
  }

  const refreshed = await post("/oauth/token", { grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token });
  assert.equal(refreshed.status, 200, await refreshed.clone().text());
  const renewed = await refreshed.json();
  assert.equal((await mcp(renewed.access_token)).status, 200);
  ok("refresh works");

  assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`)).status, 404);
  ok("another address of the same Worker is refused");

  for (const [allowed, why] of [[friend, "removed"], ["", "unset"]]) {
    await stop();
    await start(allowed);
    assert.equal((await mcp(renewed.access_token)).status, 403, why);
    assert.equal((await mcp(friendTokens.access_token)).status, allowed ? 200 : 403, why);
    ok(allowed ? "removing one person stops only their token" : "with no list, every token stops working");
  }
  const nobody = await signIn(clientId, owner);
  assert.equal(nobody.response.status, 403);
  ok("with no list, nobody can sign in");
  console.log("passed", checks);
} finally {
  await stop();
  fake.close();
  rmSync(state, { recursive: true });
}
