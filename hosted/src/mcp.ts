import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { type Env, isAllowed, type Props } from "./env.ts";

// No BMW data yet. This tool proves that a signed-in app reaches the server.
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "bmw-cardata", version: "0.1.0" });
  server.registerTool("connection_status", {
    title: "Connection status",
    description: "Shows whether you are signed in and whether a BMW account is connected.",
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => ({ content: [{ type: "text", text: "You are signed in. No BMW account is connected yet." }] }));
  return server;
});

/** Runs only after the OAuth library has accepted the token for this server. */
export const mcp = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { props, auth } = ctx as unknown as { props?: Props; auth?: { scope?: string[] } };
    // Checked on every request, so removing an account takes effect at once and not when its token expires.
    if (!isAllowed(env, props?.githubId) || !auth?.scope?.includes("cardata:read"))
      return Response.json({ error: "access_denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    // Browsers send Origin. Apps connect from their servers or from native code and do not need it.
    const origin = request.headers.get("Origin");
    if (origin && origin !== env.PUBLIC_ORIGIN) return new Response(null, { status: 403 });
    return handler.fetch(request);
  },
};
