// Runs the test files at the same time, each with its own ports and storage.
import { spawn } from "node:child_process";

const files = [["account.mjs"], ["sign-in.mjs", 8791], ["isolation.mjs", 8801], ["live.mjs", 8811, 8000]];
const failed = await Promise.all(files.map(([file, port, lease]) => new Promise(resolve => {
  const child = spawn(process.execPath, ["test/" + file], { env: { ...process.env, ...(port && { TEST_PORT: String(port) }), ...(lease && { TEST_LEASE: String(lease) }) } });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  child.once("close", code => { console.log(`${file}${code ? " FAILED" : ""}\n${output}`); resolve(code !== 0); });
})));
process.exit(failed.includes(true) ? 1 : 0);
