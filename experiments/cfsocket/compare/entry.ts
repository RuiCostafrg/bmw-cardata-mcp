// The same front door for all three versions. No Wasm runs here.
export const entry = {
  async fetch(request: Request, env: any): Promise<Response> {
    if (!env.PROBE_TOKEN || request.headers.get("x-probe-token") !== env.PROBE_TOKEN)
      return new Response(null, { status: 404 });
    const match = /^\/([ab]|[un]\d{1,2})\/(?:use|short|log)$/.exec(new URL(request.url).pathname);
    if (!match) return new Response(null, { status: 404 });
    return env.PROBE.get(env.PROBE.idFromName(match[1])).fetch(request);
  },
};
