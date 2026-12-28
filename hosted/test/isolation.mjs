// Two invited people with different BMW accounts use the same running server.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { fakeBmw } from "./fake-bmw.mjs";
import { friend, ok, origin, owner, port, redirectUri, register, run, start, state, tokenFor } from "./harness.mjs";

const people = {
  "11111111-1111-4111-8111-111111111111": { cars: ["WBAOWNER000001111"], distance: "111111", model: "owner-model", approved: true },
  "22222222-2222-4222-8222-222222222222": { cars: ["WBAFRIEND00002222"], distance: "222222", model: "friend-model", approved: true },
};
const [ownerBmw, friendBmw] = Object.keys(people), bmw = fakeBmw(people);
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const [status, value] = bmw.answer(request.method, request.url, request.headers, body);
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
}).listen(port + 2, "127.0.0.1");
await once(server, "listening");

async function connect(token) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + token } } }));
  return async (name, args = {}) => (await client.callTool({ name, arguments: args })).content[0].text;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const reads = ["connection_status", "car_details", "car_status", "tyre_diagnosis"];

await run(async () => {
  try {
    await start(`${owner},${friend}`, { TEST_BMW_ORIGIN: `http://127.0.0.1:${port + 2}` });
    const app = (await (await register([redirectUri])).json()).client_id;
    const otherApp = (await (await register([redirectUri])).json()).client_id;
    const mine = await connect(await tokenFor(app, owner)), theirs = await connect(await tokenFor(app, friend));

    await mine("connect_bmw", { client_id: ownerBmw });
    await pause(5500);
    assert.match(await mine("car_status"), /111111/);
    for (const name of reads) assert.match(await theirs(name), /No BMW account/);
    ok("a person without a BMW account sees nothing of the other person");

    await theirs("connect_bmw", { client_id: friendBmw });
    await pause(5500);
    const answers = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
      const isMine = i % 2 === 0;
      return [isMine, await (isMine ? mine : theirs)(reads[(i >> 1) % reads.length])];
    }));
    for (const [isMine, text] of answers) {
      assert.match(text, isMine ? /1111|owner-model/ : /2222|friend-model/);
      assert.doesNotMatch(text, isMine ? /2222|friend/i : /1111|owner/i);
    }
    ok("40 mixed requests at the same time each return only the person's own car");

    for (const args of [{ car: 2 }, { car: 1, githubId: friend, user: friend, vin: "WBAFRIEND00002222" }])
      assert.doesNotMatch(await mine("car_details", args), /friend-model/);
    ok("extra parameters cannot select another person");

    const mineElsewhere = await connect(await tokenFor(otherApp, owner));
    assert.match(await mineElsewhere("car_status"), /No BMW account/);
    ok("even the same person needs the key of the app that was connected");

    const files = readdirSync(state, { recursive: true, withFileTypes: true }).filter(x => x.isFile()).map(x => readFileSync(join(x.parentPath, x.name)));
    assert.ok(files.some(x => x.includes("login:")), "found no stored logins to inspect");
    for (const secret of ["WBAOWNER", "WBAFRIEND", "bmw-access-", "bmw-refresh-", "owner-model", "222222", ownerBmw, friendBmw])
      assert.ok(!files.some(x => x.includes(secret) || x.includes(Buffer.from(secret, "utf16le"))), "stored in plain text: " + secret);
    ok("the server's storage shows no car, reading or BMW login");

    assert.match(await mine("disconnect_bmw"), /deleted/);
    assert.match(await mine("car_status"), /No BMW account/);
    assert.match(await theirs("car_status"), /222222/);
    ok("disconnecting one person leaves the other connected");
  } finally { server.close(); }
});
