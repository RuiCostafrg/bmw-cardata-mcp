// Compares the Blood core with the TypeScript core on fixed and random input.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { typescriptCore as ts } from "./core.ts";
import { bloodCore } from "./blood-host.ts";
const blood = bloodCore(new WebAssembly.Module(readFileSync(new URL("./blood/core.wasm", import.meta.url))));
const text = value => new TextEncoder().encode(value);
const topic = text("prefix/u1");
let seed = 1;
const random = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const publish = (to, payload, type = 0x30) => {
  const length = 2 + to.length + payload.length;
  const size = length < 128 ? [length] : [(length % 128) | 128, length >> 7];
  return Uint8Array.from([type, ...size, to.length >> 8, to.length & 255, ...to, ...text(payload)]);
};
const good = publish(topic, "42 1798383642063");
assert.deepEqual(blood.parse(good, topic), { kind: 4, consumed: good.length, sequence: 42, sent: 1798383642063 });
assert.equal(blood.parse(publish(text("prefix/u2"), "42 1"), topic).kind, 6, "message of another user accepted");
assert.equal(blood.parse(publish(topic, "42 1", 0x31), topic).kind, 5);
const kinds = {};
const samples = [good, publish(topic, "7 8 9"), publish(topic, "x".repeat(300)), publish(topic, "9999999999 1"),
  publish(text("prefix/u2"), "1 2"), publish(topic, "1 2", 0x31), Uint8Array.of(0x20, 2, 0, 0), Uint8Array.of(0x20, 2, 0, 5),
  Uint8Array.of(0x90, 3, 0, 1, 0), Uint8Array.of(0x90, 3, 0, 1, 128), Uint8Array.of(0xd0, 0), Uint8Array.of(0x30, 255, 255, 255, 255, 1)];
for (let i = 0; i < 200000; i++) {
  let x = Uint8Array.from(samples[random(samples.length)]);
  for (let n = random(3); n > 0; n--) x[random(x.length)] = random(256);
  if (random(4) === 0) x = x.slice(0, random(x.length + 1));
  if (random(4) === 0) x = Uint8Array.from([...x, ...samples[random(samples.length)]]);
  const expected = ts.parse(x, topic);
  assert.deepEqual(blood.parse(x, topic), expected, "input " + Buffer.from(x).toString("hex"));
  kinds[expected.kind] = (kinds[expected.kind] ?? 0) + 1;
}
for (const name of ["a", "probe0123456789abcdef", "x".repeat(60)]) {
  assert.deepEqual(blood.connect(60, text(name)), ts.connect(60, text(name)));
  assert.deepEqual(blood.subscribe(text(name)), ts.subscribe(text(name)));
}
const time = (core, n = 300000) => { const t = performance.now(); for (let i = 0; i < n; i++) core.parse(good, topic); return ((performance.now() - t) * 1000 / n).toFixed(2); };
time(ts); time(blood);
console.log("200000 inputs agree, results by kind", kinds, "| microseconds per message: TypeScript", time(ts), "Blood", time(blood));
