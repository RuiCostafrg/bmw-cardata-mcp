// The SharpFlare 0.2.1 shim runs every Durable Object of an isolate in one Wasm
// session. A background continuation of one object can then run while another
// object is active, and workerd rejects its I/O. Give each object its own session.
import { readFileSync, writeFileSync } from "node:fs";

let shim = readFileSync("bin/worker/shim.mjs", "utf8");
function replace(from, to) {
  // Fail on a different SDK version instead of writing a half-changed shim.
  if (shim.split(from).length !== 2) throw new Error("Shim changed, expected once: " + from);
  shim = shim.replace(from, () => to);
}

replace(`async function openSession() {`, `async function openSession(onEnd) {`);
replace(`session.failure.then(() => { flushConsole(); sessionPromise = null; });`,
  `session.failure.then(() => { flushConsole(); onEnd(); });`);
replace(`sessionPromise = openSession().catch(`,
  `sessionPromise = openSession(() => { sessionPromise = null; }).catch(`);
replace(`    const session = await getSharpFlareSession();
    if (!this._idPromise) {
      const state = this._state;
      const env = this._env;
      this._state = null;
      this._env = null;
`, `    if (!this._session) {
      const reset = () => { this._session = null; this._idPromise = null; };
      this._session = openSession(reset).catch((err) => { flushConsole(); reset(); throw err; });
    }
    const session = await this._session;
    if (!this._idPromise) {
      const state = this._state;
      const env = this._env;
`);
// The session and its memory go away with the object, so there is no ID to release.
replace(/const doFinalizer = [\s\S]*?\n\}\);\n/.exec(shim)?.[0] ?? "doFinalizer", "");
const register = /\s*\.then\(\(id\) => \{\s*doFinalizer\.register\([^;]*;\s*return id;\s*\}\)/.exec(shim)?.[0];
replace(register ?? "doFinalizer.register", "");
if (/doFinalizer/.test(shim)) throw new Error("Finalizer left in shim");
writeFileSync("bin/worker/isolated.mjs", shim);
