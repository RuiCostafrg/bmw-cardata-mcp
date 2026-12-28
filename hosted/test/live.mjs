// Live updates in the real Worker runtime with two people. The stream closes 8 seconds after the last request here.
import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { friend, invites, mqtt, ok, origin, owner, pause, people, redirectUri, register, run, start, tokenFor } from "./harness.mjs";

async function connect(token) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + token } } }));
  return async name => (await client.callTool({ name, arguments: {} })).content[0].text;
}
const until = async (test, what) => { for (let i = 0; i < 60; i++) { if (await test()) return; await pause(250); } assert.fail(`waited for ${what}: ${mqtt.log}`); };
const km = "vehicle.vehicle.travelledDistance", value = (id, number) => mqtt.send(id, people[id].cars[0], { [km]: { value: number, unit: "km", timestamp: new Date().toISOString() } });
const count = line => mqtt.log.filter(x => x === line).length;

await run(async () => {
  await start(invites.both);
  const app = (await (await register([redirectUri])).json()).client_id;
  const [mine, theirs] = await Promise.all((await Promise.all([tokenFor(app, owner), tokenFor(app, friend)])).map(connect));
  assert.deepEqual(mqtt.log, []);
  await Promise.all([mine("car_status"), theirs("car_status")]);
  await until(() => mqtt.open.get(owner)?.topics.length && mqtt.open.get(friend)?.topics.length, "both streams");
  ok("signing in opens no stream, the first question does");

  value(owner, 333333);
  value(friend, 444444);
  await until(async () => /333333/.test(await mine("car_status")) && /444444/.test(await theirs("car_status")), "the live values");
  assert.doesNotMatch(await mine("car_status"), /444444|222222/);
  assert.doesNotMatch(await theirs("car_status"), /333333|111111/);
  ok("each person receives only the live values of their own car");

  mqtt.drop(owner);
  await until(async () => /updates: on/.test(await mine("connection_status")) && count("connect " + owner) === 2, "the new connection");
  value(owner, 555555);
  await until(async () => /555555/.test(await mine("car_status")), "a value after the loss");
  ok("a lost connection returns while the person is active");

  await theirs("disconnect_bmw");
  await until(() => count("disconnect " + friend) === 1, "the end for the friend");
  assert.ok(mqtt.open.has(owner));
  await until(() => count("disconnect " + owner) === 1, "the end after the last request");
  await pause(3000);
  assert.equal(mqtt.open.size, 0);
  ok("the stream ends on disconnect and after the last request, and stays closed");

  assert.match(await mine("car_status"), /555555/);
  await until(() => mqtt.open.has(owner), "the stream after a new question");
  ok("the next question opens it again and still knows the last value");
});
