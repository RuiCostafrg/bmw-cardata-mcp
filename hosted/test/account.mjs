// Runs the real Account class in Node with a clock that can be moved and storage in memory.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes } from "node:crypto";
import { fakeBmw } from "./fake-bmw.mjs";

registerHooks({ resolve: (name, context, next) => name === "cloudflare:workers"
  ? { url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }", shortCircuit: true } : next(name, context) });
const { Account } = await import("../src/account.ts");
const { findInvite, isInvited } = await import("../src/env.ts");

let now = Date.parse("2026-12-28T09:00:00Z"), checks = 0;
Date.now = () => now;
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [now])); } };
const minute = 60_000, day = 1440 * minute;
const ok = name => console.log(` ok ${++checks} ${name}`);
const client = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", person = "11111111-1111-4111-8111-111111111111";

function setup() {
  const people = { [person]: { cars: ["WBA00000000000001"], distance: "111", model: "one" } };
  const bmw = fakeBmw(people, [client]), data = new Map();
  let alarm = null;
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
  const account = new Account({ id: "object", storage }, { TEST_BMW_ORIGIN: "http://127.0.0.1:1" });
  const key = randomBytes(32).toString("hex");
  const connect = (k = key) => {
    const { access_token, refresh_token } = bmw.issue(person, client);
    return account.signIn(k, client, { access: access_token, refresh: refresh_token, expires: now + 58 * minute });
  };
  const read = async (section = "telemetry", k = key, car = 1) => {
    const answer = await account.call(k, { do: "read", section, car });
    return answer.failed ? answer : { ...answer, ...JSON.parse(answer.text) };
  };
  return { people, bmw, data, account, key, connect, read };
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
  const { bmw, connect, read } = setup();
  await connect();
  const first = await read();
  assert.equal(first.data["vehicle.vehicle.travelledDistance"].value, "111");
  assert.doesNotMatch(first.text, /secret-place|WBA0/);
  assert.equal(first.carLastReportedHoursAgo, 73);
  assert.equal("vehicle.drivetrain.fuelSystem.level" in first.data, false);
  const used = bmw.log.requests;
  now += 5 * minute;
  assert.equal((await read()).askedBmwMinutesAgo, 5);
  assert.equal(bmw.log.requests, used);
  now += 6 * minute;
  assert.equal((await read()).askedBmwMinutesAgo, 0);
  assert.equal(bmw.log.requests, used + 1);
  ok("readings show their age, stay without location or VIN and are reused for 10 minutes");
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
console.log("passed", checks);
