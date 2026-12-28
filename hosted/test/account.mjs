// Runs the real Account class in Node with a clock that can be moved and storage in memory.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fakeBmw } from "./fake-bmw.mjs";
import { fakeMqtt } from "./fake-mqtt.mjs";

registerHooks({ resolve: (name, context, next) => name === "cloudflare:workers"
  ? { shortCircuit: true, url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }" }
  : name === "cloudflare:sockets" ? { shortCircuit: true, url: "data:text/javascript,export const connect = (...args) => globalThis.connectSocket(...args)" } : next(name, context) });
const { Account } = await import("../src/account.ts");
const { findInvite, isInvited } = await import("../src/env.ts");

let now = Date.parse("2026-12-28T09:00:00Z"), checks = 0;
Date.now = () => now;
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [now])); } };
const latitude = "vehicle.cabin.infotainment.navigation.currentLocation.latitude";
const minute = 60_000, day = 1440 * minute;
const ok = name => console.log(` ok ${++checks} ${name}`);
const client = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", person = "11111111-1111-4111-8111-111111111111";

function setup() {
  const people = { [person]: { cars: ["WBA00000000000001"], distance: "111", model: "one" } };
  const bmw = fakeBmw(people, [client]), data = new Map();
  const mqtt = fakeMqtt(bmw.streamUser);
  let alarm = null;
  globalThis.connectSocket = () => {
    let input, over, connection;
    const closed = new Promise(resolve => { over = resolve; });
    const end = () => { try { input.close(); } catch {} over(); connection.closed(); };
    connection = mqtt.accept(x => input.enqueue(new Uint8Array(x)), end);
    return { closed, close: async () => end(), readable: new ReadableStream({ start: x => { input = x; } }),
      writable: new WritableStream({ write: x => connection.data(Buffer.from(x)) }) };
  };
  globalThis.fetch = async (url, init) => {
    const [status, body] = bmw.answer(init.method, new URL(url).pathname + new URL(url).search,
      Object.fromEntries(new Headers(init.headers)), init.body?.toString());
    return Response.json(body, { status });
  };
  const storage = {
    get: async key => data.get(key), put: async (key, value) => void data.set(key, structuredClone(value)),
    delete: async keys => [keys].flat().forEach(x => data.delete(x)),
    list: async ({ prefix }) => new Map([...data].filter(([x]) => x.startsWith(prefix))),
    getAlarm: async () => alarm, setAlarm: async at => void (alarm = at),
  };
  const account = new Account({ id: "object", storage }, { TEST_BMW_ORIGIN: "http://127.0.0.1:1", TEST_MQTT: "127.0.0.1:1" });
  const key = randomBytes(32).toString("hex");
  const connect = (k = key, { live = false, expires = now + 58 * minute } = {}) => {
    const { access_token, refresh_token, id_token } = bmw.issue(person, client, live ? undefined : "other");
    return account.signIn(k, client, { access: access_token, refresh: refresh_token, expires, ...(live && { stream: { user: person, password: id_token } }) });
  };
  const read = async (section = "telemetry", k = key, car = 1) => {
    const answer = await account.call(k, { do: "read", section, car });
    return answer.failed ? answer : { ...answer, ...JSON.parse(answer.text) };
  };
  return { mqtt, alarmAt: () => alarm, people, bmw, data, account, key, connect, read };
}

{
  const code = "abcde-fghjk-mnpqr-stuvw", env = { INVITES: `anna:${code}, short:abc, ben:zzzzz-zzzzz-zzzzz-zzzzz` };
  const invite = await findInvite(env, " ABCDE fghjk-MNPQR stuvw ");
  assert.equal(await isInvited(env, invite), true);
  for (const typed of ["", "abc", "short", "anna", env.INVITES, code + "x"]) assert.equal(await findInvite(env, typed), undefined, typed);
  for (const list of [undefined, "", ",", "anna:", "anna:abc", "ben:zzzzz-zzzzz-zzzzz-zzzzz"]) assert.equal(await isInvited({ INVITES: list }, invite), false, list);
  assert.equal(await isInvited({ INVITES: "" }, undefined), false);
  ok("only listed codes work, short ones never do and an empty list invites nobody");
}
{
  const { bmw, connect, read, account, key } = setup();
  await connect();
  const first = await read();
  assert.equal(first.data["vehicle.vehicle.travelledDistance"].value, "111");
  assert.equal(first.data[latitude].value, "48.1");
  assert.doesNotMatch(first.text, /unlisted|WBA0/);
  assert.deepEqual(bmw.log.requested, readFileSync(new URL("../../descriptors.txt", import.meta.url), "utf8").trim().split("\n"));
  assert.equal(first.valuesBmwDoesNotHaveForThisCar, bmw.log.requested.length - 5);
  const all = JSON.parse((await account.call(key, { do: "read", section: "telemetry", car: 1, listEmpty: true })).text);
  assert.ok(all.valuesBmwDoesNotHaveForThisCar.includes("vehicle.drivetrain.fuelSystem.level"));
  assert.equal(all.valuesBmwDoesNotHaveForThisCar.includes(latitude), false);
  assert.equal(first.carLastReportedHoursAgo, 73);
  assert.equal("vehicle.drivetrain.fuelSystem.level" in first.data, false);
  const used = bmw.log.requests;
  now += 5 * minute;
  assert.equal((await read()).askedBmwMinutesAgo, 5);
  assert.equal(bmw.log.requests, used);
  now += 6 * minute;
  assert.equal((await read()).askedBmwMinutesAgo, 0);
  assert.equal(bmw.log.requests, used + 1);
  ok("readings show their age, include all listed values, stay without VIN and are reused for 10 minutes");
}
{
  const { bmw, connect, read, account, key } = setup();
  await connect();
  await read();
  for (let i = 0; i < 60; i++) { now += 11 * minute; await read(); }
  assert.equal(bmw.log.requests, 50);
  const old = await read();
  assert.match(old.warning, /outdated.*50 BMW requests/);
  assert.ok(old.askedBmwMinutesAgo > 60);
  assert.equal((await read("tyres")).failed, true);
  await account.call(key, { do: "disconnect" });
  await connect();
  assert.match((await account.call(key, { do: "status" })).text, /used up/);
  now = Math.ceil(now / day) * day;
  assert.match((await account.call(key, { do: "status" })).text, /left today: 49/);
  ok("after 50 requests the old reading comes with a warning, until midnight UTC, also after reconnecting");
}
{
  const { bmw, connect, read } = setup();
  await connect();
  await read();
  now += 61 * minute;
  await Promise.all([read("vehicle"), read("tyres"), read()]);
  assert.equal(bmw.log.renewals, 1);
  bmw.expireAccess();
  now += 11 * minute;
  assert.equal((await read()).failed, false);
  assert.equal(bmw.log.renewals, 2);
  bmw.log.status = 503;
  now += 11 * minute;
  assert.match((await read()).warning, /outdated/);
  bmw.log.status = 0;
  bmw.revoke();
  now += 61 * minute;
  assert.match((await read()).text, /ended this connection/);
  const after = await read();
  assert.match(after.text, /no longer connected/);
  assert.equal(after.ended, true);
  ok("parallel reads renew once, an outage shows the old reading and a revoked login is deleted with it");
}
{
  const { people, connect, read } = setup();
  await connect();
  await read();
  people[person].cars = ["WBA00000000000009"];
  assert.equal((await read("telemetry", undefined, 2)).failed, true);
  now += day;
  const other = await read();
  assert.equal(other.askedBmwMinutesAgo, 0);
  people[person].cars = [];
  now += day;
  assert.match((await read()).text, /no car/);
  ok("a car that no longer belongs to the person disappears");
}
{
  const { data, connect, read, account, key } = setup();
  const second = randomBytes(32).toString("hex");
  await connect();
  await read();
  assert.equal((await read("telemetry", second)).failed, true);
  await connect(second);
  assert.equal([...data.keys()].filter(x => x.startsWith("login:")).length, 2);
  now += 20 * day;
  await account.call(second, { do: "status" });
  now += 11 * day;
  await account.alarm();
  assert.equal([...data.keys()].filter(x => x.startsWith("login:")).length, 1);
  await account.call(key, { do: "disconnect" });
  assert.deepEqual([...data.keys()], ["quota"]);
  ok("each app has its own login, unused ones are deleted after 30 days and disconnect deletes all");
}
{
  const { data, connect, read } = setup();
  await connect();
  const [slot, stored] = [...data].find(([x]) => x.startsWith("login:"));
  data.set(slot, { ...stored, sealed: stored.sealed.map((x, i) => i === 40 ? x ^ 1 : x) });
  await assert.rejects(read());
  ok("changed stored data is rejected");
}
const until = async (test, what) => { for (let i = 0; i < 400; i++) { if (await test()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail("waited for " + what); };
const car = "WBA00000000000001", km = "vehicle.vehicle.travelledDistance";
const at = ms => new RealDate(ms).toISOString();
{
  const { mqtt, bmw, connect, read, account, key, alarmAt, data } = setup();
  await connect(key, { live: true });
  assert.deepEqual(mqtt.log, [], "the stream opened before a request");
  const first = await read();
  await until(() => mqtt.open.get(person)?.topics.length, "the stream");
  assert.equal(alarmAt(), now + minute);
  now += 11 * minute;
  assert.equal((await read()).liveUpdates, "on"); // Read again after connecting, so nothing is missing from here on.
  const used = bmw.log.requests;
  mqtt.send(person, car, { [km]: { value: 200, unit: "km", timestamp: at(now) }, [latitude]: { value: 1, timestamp: at(now) }, "vehicle.unknown": { value: 1, timestamp: at(now) } });
  await until(async () => (await read()).data[km].value === 200, "the new value");
  assert.equal((await read()).carLastReportedHoursAgo, 0);
  assert.equal((await read()).data[latitude].value, 1);
  assert.doesNotMatch((await read()).text, /unknown/);
  now += 30 * minute;
  for (const [what, ...args] of [
    ["older", { [km]: { value: 1, timestamp: at(now - 40 * minute) } }], ["from the future", { [km]: { value: 2, timestamp: at(now + 10 * minute) } }],
    ["no time", { [km]: { value: 3 } }], ["empty", { [km]: { value: null, timestamp: at(now) } }], ["an object", { [km]: { value: { a: 1 }, timestamp: at(now) } }],
    ["another car", { [km]: { value: 4, timestamp: at(now) } }, "WBAFRIEND00002222"], ["another topic", { [km]: { value: 5, timestamp: at(now) } }, car, "someone/" + car],
    ["broken", "{"], ["null", "null"], ["a list", "[]"]]) assert.ok(mqtt.send(person, car, ...args), what);
  mqtt.send(person, car, { "vehicle.drivetrain.fuelSystem.level": { value: 50, timestamp: at(now) } });
  await until(async () => (await read()).data["vehicle.drivetrain.fuelSystem.level"]?.value === 50, "the last message");
  assert.equal((await read()).data[km].value, 200);
  assert.equal(bmw.log.requests, used, "BMW was asked although the stream had no gap");
  ok("live values appear without a BMW request, and old, foreign and broken messages are ignored");

  await account.alarm();
  assert.equal(alarmAt(), now + minute);
  now += 16 * minute;
  await account.alarm();
  await until(() => !mqtt.open.size, "the end of the stream");
  assert.deepEqual(mqtt.log, ["connect " + person, "disconnect " + person]);
  assert.equal(alarmAt(), now + day);
  const after = new Account(account.ctx, { ...account.env, TEST_MQTT: undefined });
  bmw.log.status = 503;
  assert.equal(JSON.parse((await after.call(key, { do: "read", section: "telemetry", car: 1 })).text).data[km].value, 200);
  assert.ok(![...data.values()].some(x => JSON.stringify(x).includes("travelledDistance")));
  await after.call(key, { do: "disconnect" }); // Ends its stream, so that it does not disturb the next test.
  ok("15 minutes after the last request the stream ends, and the last values stay saved");
}
{
  const { mqtt, connect, read, account, key, bmw } = setup(), second = randomBytes(32).toString("hex");
  await connect(key, { live: true });
  await connect(second, { live: true });
  await Promise.all([read(), read("telemetry", second), read()]);
  await until(() => mqtt.open.get(person)?.topics.length, "the stream");
  mqtt.send(person, car, { [km]: { value: 300, timestamp: at(now) } });
  await until(async () => (await read("telemetry", second)).data[km].value === 300, "the value in the other app");
  assert.deepEqual(mqtt.log, ["connect " + person]);
  mqtt.drop(person);
  await until(async () => (await read()).liveUpdates === "connecting", "the loss to be noticed");
  await until(async () => (await read()).liveUpdates === "on", "the new connection");
  const used = bmw.log.requests;
  now += 11 * minute;
  await read();
  assert.equal(bmw.log.requests, used + 1, "a gap in the stream was not filled");
  await account.call(key, { do: "disconnect" });
  await until(() => !mqtt.open.size, "the end");
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.equal(mqtt.log.at(-1), "disconnect " + person, "it connected again after disconnecting");
  ok("two apps share one connection, a lost one returns and fills the gap, and disconnect ends it");
}
{
  const { mqtt, connect, read, key, bmw } = setup();
  await connect(key, { live: true, expires: now + 300 });
  await read();
  await until(() => mqtt.open.get(person)?.topics.length, "the stream");
  now += 1000;
  await until(() => mqtt.log.length === 3 && mqtt.open.get(person)?.topics.length, "the renewed connection");
  assert.equal(bmw.log.renewals, 1);
  assert.equal((await read()).liveUpdates, "on");
  ok("the stream continues with a renewed login");
}
{
  const { mqtt, connect, read, key } = setup();
  await connect();
  assert.match((await read()).liveUpdates, /^off.*CarData Stream/);
  await connect(key, { live: true });
  mqtt.open.set(person, { close() {}, topics: [] }); // Another program already uses the only connection.
  await read();
  await until(async () => /Another app/.test((await read()).liveUpdates), "the reason");
  assert.equal((await read()).data[km].value, "111");
  ok("without the permission or with the connection taken, normal readings still work and say why");
}
console.log("passed", checks);
process.exit(0); // Streams of the tests above may still be open.
