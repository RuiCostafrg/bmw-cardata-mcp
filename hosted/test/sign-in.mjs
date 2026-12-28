// Sign-in from start to finish.
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { authorizeUrl, bmw, bmwDelay, bmwStep, browser, consent, exchange, friend, friendClient, friendCode, invites, mcp, ok, origin, owner,
  ownerClient, ownerCode, people, post, redirectUri, register, run, signIn, start, stop, tokenFor } from "./harness.mjs";

const codeIn = response => new URL(response.headers.get("Location")).searchParams.get("code");

await run(async () => {
  await start(invites.both);

  const refused = await mcp();
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get("WWW-Authenticate"), /resource_metadata=/);
  assert.equal((await mcp("made-up")).status, 401);
  ok("no token and a made-up token are refused");

  for (const bad of ["https://evil.example/callback", "https://claude.ai.evil.example/x", "http://claude.ai/x", "https://claude.ai:8443/x", "https://user@claude.ai/x", "javascript:alert(1)"])
    assert.ok((await register([bad])).status >= 400, bad);
  assert.ok((await register([redirectUri, "https://evil.example/x"])).status >= 400);
  const relay = "https://oauth-redirect.googleusercontent.com/r/";
  for (const known of ["https://antigravity.google/oauth-callback", "https://antigravity.google.com/oauth/callback", relay + "user_bound_custom-mcp-1a2b"])
    assert.equal((await register([known])).status, 201, known);
  const six = ["r", "a"].flatMap(path => ["-sandbox", "-test", ""].map(stage => `https://oauth-redirect${stage}.googleusercontent.com/${path}/user_bound_custom-mcp-52a4febd6c6db7273bffcebc`));
  const gemini = await register(six, { client_name: "Google", response_types: ["code"], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "client_secret_post" });
  assert.equal(gemini.status, 201);
  assert.ok((await register([...six, relay + "another-project"])).status >= 400);
  for (const other of [relay + "another-project", "https://oauth-redirect-test.googleusercontent.com/a/another-project", relay + "user_bound_custom-mcp-1/../another-project", "https://antigravity.google/other",
    "https://oauth-redirect.googleusercontent.com.evil.example/r/user_bound_custom-mcp-1"])
    assert.ok((await register([other])).status >= 400, other);
  const registered = await register([redirectUri]);
  assert.equal(registered.status, 201);
  const clientId = (await registered.json()).client_id;
  ok("only known apps can register");

  // Wrong answers return to the form, and BMW hears nothing from people without an invite.
  const visit = browser(), { url } = authorizeUrl(clientId);
  const { page, html, handle, next } = await consent(visit, url, { invite: "guess-guess-guess-guess", client_id: '"><script>' });
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /claude\.ai/);
  assert.match(page.headers.get("Content-Security-Policy"), /default-src 'none'.*frame-ancestors 'none'/);
  ok("the page names the app, escapes it and cannot be framed");

  let form = await next.text();
  assert.equal(next.status, 400);
  assert.match(form, /invite code is not valid/);
  assert.doesNotMatch(form, /<script/i);
  const retry = async fields => {
    const response = await visit(origin + "/authorize", { handle: /name="handle" value="([^"]+)"/.exec(form)[1], decision: "approve", ...fields });
    return form = await response.clone().text(), response;
  };
  for (const invite of ["", "me", "me:" + ownerCode, ownerCode.slice(0, -1)]) assert.match((await (await retry({ invite, client_id: ownerClient })).text()), /not valid/, invite);
  assert.equal(bmw.log.logins, 0, "BMW was asked without an invite");
  assert.match(await (await retry({ invite: ownerCode, client_id: "nonsense" })).text(), /not a BMW client ID/);
  assert.equal(bmw.log.logins, 0);
  assert.match(await (await retry({ invite: ownerCode, client_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" })).text(), /did not accept this client ID/);
  ok("a wrong invite or client ID can be corrected, and only invited people reach BMW");

  const shown = await bmwStep(await retry({ invite: " " + ownerCode.toUpperCase().replaceAll("-", " "), client_id: ownerClient.toUpperCase() }));
  assert.equal((await visit(origin + "/authorize", { handle, decision: "approve" })).status, 400, "consent worked twice");
  await bmwDelay();
  const waiting = await bmwStep(await visit(shown.back));
  assert.match(waiting.html, /not confirmed it yet/);
  assert.equal(waiting.code, shown.code);
  assert.equal((await visit(shown.back)).status, 400, "an old page worked twice");
  assert.equal((await browser()(waiting.back)).status, 400, "another browser could finish");
  bmw.approve(shown.code, owner);
  await bmwDelay();
  const finished = await visit(waiting.back);
  assert.equal(finished.status, 302, await finished.clone().text());
  const target = new URL(finished.headers.get("Location"));
  assert.equal(target.origin + target.pathname, redirectUri);
  assert.equal(target.searchParams.get("state"), "client-state");
  assert.equal((await visit(waiting.back)).status, 400, "finish worked twice");
  ok("sign-in waits for BMW, works once and only in the browser that started it");

  assert.equal((await exchange(clientId, target.searchParams.get("code"), "wrong".repeat(10))).status, 400);
  const again = await signIn(clientId);
  const issued = await exchange(clientId, codeIn(again.response), again.verifier);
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
  assert.deepEqual((await client.listTools()).tools.map(x => x.name), ["connection_status", "disconnect_bmw", "car_details", "car_status", "tyre_diagnosis"]);
  assert.match((await client.callTool({ name: "connection_status", arguments: {} })).content[0].text, /is connected.*1111\)/);
  await client.close();
  ok("the official MCP client lists the tools and the car is there right after sign-in");

  const start2 = async () => { const visit = browser(); return { visit, ...await bmwStep((await consent(visit, authorizeUrl(clientId).url)).next) }; };
  const [declined, nameless, cancelled] = [await start2(), await start2(), await start2()];
  bmw.decline(declined.code);
  people["33333333-3333-4333-8333-333333333333"] = { cars: [], nameless: true };
  bmw.approve(nameless.code, "33333333-3333-4333-8333-333333333333");
  await bmwDelay();
  for (const [step, text] of [[declined, /declined/], [nameless, /did not say which account/]]) {
    const response = await step.visit(step.back);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Location"), null);
    assert.match(await response.text(), text);
  }
  assert.equal(new URL((await cancelled.visit(cancelled.back + "&cancel=1")).headers.get("Location")).searchParams.get("error"), "access_denied");
  ok("without BMW's approval or account ID there is no access, and cancel works");

  const cross = browser();
  const denied = await consent(cross, authorizeUrl(clientId).url, { decision: "deny" });
  assert.equal(new URL(denied.next.headers.get("Location")).searchParams.get("error"), "access_denied");
  const forged = /name="handle" value="([^"]+)"/.exec(await (await cross(authorizeUrl(clientId).url)).text())[1];
  assert.equal((await post("/authorize", { handle: forged, decision: "approve", invite: ownerCode, client_id: ownerClient })).status, 400);
  ok("another site cannot submit the form");

  for (const changes of [{ code_challenge: null, code_challenge_method: null }, { code_challenge_method: "plain" }, { resource: "https://other.example/mcp" }]) {
    const response = await browser()(authorizeUrl(clientId, changes).url);
    assert.ok(response.status === 400 || new URL(response.headers.get("Location")).searchParams.has("error"), JSON.stringify(changes));
  }
  assert.equal((await browser()(authorizeUrl(clientId, { redirect_uri: "https://claude.ai/other" }).url)).status, 400);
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

  assert.equal((await fetch(origin.replace("localhost", "127.0.0.1") + "/mcp")).status, 404);
  ok("another address of the same Worker is refused");

  const friendToken = await tokenFor(clientId, friend);
  const open = browser(), unfinished = await bmwStep((await consent(open, authorizeUrl(clientId).url)).next);
  bmw.approve(unfinished.code, owner);
  await stop();
  await start(invites.friend);
  assert.equal((await mcp(renewed.access_token)).status, 403);
  assert.equal((await mcp(friendToken)).status, 200);
  assert.equal((await open(unfinished.back)).status, 403);
  assert.equal((await consent(browser(), authorizeUrl(clientId).url)).next.status, 400);
  assert.equal((await consent(browser(), authorizeUrl(clientId).url, { invite: friendCode, client_id: friendClient })).next.status, 200);
  ok("removing one invite stops only that person, also in the middle of signing in");
});
