// Sign-in from start to finish.
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { port, origin, redirectUri, owner, friend, stranger, ok, start, stop, post, register, browser, authorizeUrl, consent, agree, signIn, exchange, mcp, run } from "./harness.mjs";

await run(async () => {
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
  assert.deepEqual((await client.listTools()).tools.map(x => x.name), ["connection_status", "connect_bmw", "disconnect_bmw", "car_details", "car_status", "tyre_diagnosis"]);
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
});
