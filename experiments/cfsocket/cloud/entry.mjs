// Checks the token and picks the object without starting the .NET runtime. Starting it
// here cost 13 to 102 ms of CPU per request, and the Workers Free limit is 10 ms.
export { LeaseProbe } from "./bin/worker/isolated.mjs";

export default {
  async fetch(request, env) {
    if (!env.PROBE_TOKEN || request.headers.get("x-probe-token") !== env.PROBE_TOKEN)
      return new Response(null, { status: 404 });
    const match = /^\/([ab])\/(use|short|log)$/.exec(new URL(request.url).pathname);
    if (!match) return new Response(null, { status: 404 });
    return env.PROBE.get(env.PROBE.idFromName(match[1])).fetch(request);
  },
};
