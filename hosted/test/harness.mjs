// Local Wrangler with a fake GitHub on loopback. No real account is used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = Number(process.env.TEST_PORT ?? 8791), inspector = port + 1000, githubPort = port + 1;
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
async function start(allowed, extra = {}) {
  const vars = { ...extra, PUBLIC_ORIGIN: origin, ALLOWED_GITHUB_IDS: allowed, GITHUB_CLIENT_ID: "test-client", GITHUB_CLIENT_SECRET: secret, TEST_GITHUB_ORIGIN: github };
  worker = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", String(inspector), "--persist-to", state, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])],
    { detached: true, stdio: ["ignore", "pipe", "pipe"], 
    // The local trace store ignores the "observability" setting that turns tracing off on Cloudflare.
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", X_LOCAL_OBSERVABILITY: "false" } });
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

async function tokenFor(clientId, id) {
  const { response, verifier } = await signIn(clientId, id);
  const code = new URL(response.headers.get("Location")).searchParams.get("code");
  return (await (await exchange(clientId, code, verifier)).json()).access_token;
}

/** Runs one test file against a fresh Worker. */
async function run(test) {
  fake.listen(githubPort, "127.0.0.1");
  await once(fake, "listening");
  try {
    await test();
    console.log("passed", checks);
  } finally {
    if (worker) await stop();
    fake.close();
    rmSync(state, { recursive: true });
  }
}

export { port, origin, redirectUri, owner, friend, stranger, state, ok, start, stop, post, register, browser, authorizeUrl, consent, agree, signIn, exchange, mcp, run, tokenFor };
