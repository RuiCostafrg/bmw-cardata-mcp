// Two invited people with different BMW accounts use the same running server.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { bmw, friend, friendClient, friendCode, invites, mcp, ok, origin, owner, ownerClient, ownerCode, redirectUri, register, run, start, state, tokenFor } from "./harness.mjs";

async function connect(token) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + token } } }));
  return async (name, args = {}) => (await client.callTool({ name, arguments: args })).content[0].text;
}
const newApp = async () => (await (await register([redirectUri])).json()).client_id;
const reads = ["connection_status", "car_details", "car_status", "tyre_diagnosis"];

await run(async () => {
  await start(invites.both);
  const [app, second, third] = [await newApp(), await newApp(), await newApp()];
  const [mineToken, theirToken, mixedToken, elsewhereToken] = await Promise.all([
    tokenFor(app, owner), tokenFor(app, friend),
    // The friend types everything that belongs to the owner and approves with their own BMW account.
    tokenFor(second, friend, { invite: ownerCode, client_id: ownerClient }),
    tokenFor(third, owner),
  ]);
  const [mine, theirs, mixed, elsewhere] = await Promise.all([mineToken, theirToken, mixedToken, elsewhereToken].map(connect));

  const answers = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
    const isMine = i % 2 === 0;
    return [isMine, await (isMine ? mine : theirs)(reads[(i >> 1) % reads.length])];
  }));
  for (const [isMine, text] of answers) {
    assert.match(text, isMine ? /1111|owner-model/ : /2222|friend-model/);
    assert.doesNotMatch(text, isMine ? /2222|friend/i : /1111|owner/i);
  }
  ok("40 mixed requests at the same time each return only the person's own car");

  for (const name of reads.slice(0, 3)) assert.doesNotMatch(await mixed(name), /1111|owner/i);
  assert.match(await mixed("car_details"), /friend-model/);
  ok("typing another person's invite and client ID gives no access to their car");

  for (const args of [{ car: 2 }, { car: 1, person: friend, user: friend, vin: "WBAFRIEND00002222" }])
    assert.doesNotMatch(await mine("car_details", args), /friend-model/);
  ok("extra parameters cannot select another person");

  const files = readdirSync(state, { recursive: true, withFileTypes: true }).filter(x => x.isFile()).map(x => readFileSync(join(x.parentPath, x.name)));
  assert.ok(files.some(x => x.includes("login:")), "found no stored logins to inspect");
  for (const secret of ["WBAOWNER", "WBAFRIEND", "bmw-access-", "bmw-refresh-", "bmw-id-", "owner-model", "222222", owner, friend, ownerClient, friendClient, ownerCode, friendCode])
    assert.ok(!files.some(x => x.includes(secret) || x.includes(Buffer.from(secret, "utf16le"))), "stored in plain text: " + secret);
  ok("the server's storage shows no car, reading, BMW login, account ID or invite");

  assert.match(await mine("disconnect_bmw"), /deleted/);
  assert.equal((await mcp(mineToken)).status, 401);
  assert.equal((await mcp(elsewhereToken)).status, 401, "another app of the same person is still signed in");
  assert.match(await theirs("car_status"), /222222/);
  await assert.rejects(elsewhere("car_status"));
  ok("disconnecting signs out all apps of one person and leaves the other connected");

  bmw.revoke();
  assert.match(await theirs("tyre_diagnosis"), /222222|friend-model/); // Saved less than 10 minutes ago.
  assert.match(await mixed("tyre_diagnosis"), /ended this connection/);
  assert.equal((await mcp(mixedToken)).status, 401);
  assert.equal((await mcp(theirToken)).status, 200);
  ok("when BMW ends the access, only that app has to sign in again");
});
