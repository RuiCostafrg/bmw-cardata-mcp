import assert from "node:assert/strict";

const url = "http://127.0.0.1:18791/mcp";
const version = "2025-06-18";
const headers = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};

async function send(body, status = 200, extra = {}) {
  const response = await fetch(url, { method: "POST", headers: { ...headers, ...extra }, body });
  const text = await response.text();
  assert.equal(response.status, status, text);
  if (!text) return;
  assert.match(response.headers.get("content-type"), /^application\/json/);
  const rpc = JSON.parse(text);
  assert.equal(rpc.jsonrpc, "2.0");
  return rpc;
}

async function request(id, method, params = {}) {
  const rpc = await send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  assert.equal(rpc.id, id);
  return rpc;
}

const init = await request(1, "initialize", {
  protocolVersion: version, capabilities: {}, clientInfo: { name: "smoke", version: "1" },
});
assert.equal(init.result.protocolVersion, version);
assert.deepEqual(init.result.capabilities, { tools: {} });
headers["MCP-Protocol-Version"] = version;
assert.equal(await send('{"jsonrpc":"2.0","method":"notifications/initialized"}', 202), undefined);
const tools = (await request('list"1', "tools/list")).result.tools;
assert.equal(tools.length, 1);
const [{ name, annotations }] = tools;
assert.equal(name, "bmw_demo_charge");
assert.equal(annotations.readOnlyHint, true);
const call = (await request(0, "tools/call", { name, arguments: {} })).result;
assert.equal(call.isError, false);
assert.deepEqual(call.content, [{ type: "text", text: "Synthetic BMW battery charge: 72%" }]);
assert.equal((await request(3, "tools/call", { name, arguments: { extra: 1 } })).error.code, -32602);
assert.equal((await request(4, "tools/call", { name: "unknown" })).error.code, -32602);
assert.equal((await request(5, "unknown")).error.code, -32601);
assert.equal((await send("{", 400)).error.code, -32700);
assert.equal((await send("[]", 400)).error.code, -32600);
await send("{}", 400, { "MCP-Protocol-Version": "unsupported" });
await send("{}", 403, { Origin: "https://example.invalid" });
assert.equal((await fetch(url)).status, 405);
console.log("MCP smoke passed");
