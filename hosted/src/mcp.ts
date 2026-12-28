import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Action } from "./account.ts";
import { type Env, isAllowed, type Props } from "./env.ts";

type Run = (action: Action) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;

function build(run: Run): McpServer {
  const server = new McpServer({ name: "bmw-cardata", version: "0.2.0" });
  const reads = { readOnlyHint: true, openWorldHint: true };
  const car = z.object({ car: z.number().int().min(1).default(1).describe("Number of the car from connection_status") });
  server.registerTool("connection_status", {
    title: "Connection status",
    description: "Shows whether the user's own BMW account is connected and lists their cars. Call it after the user has entered the BMW code.",
    annotations: reads,
  }, () => run({ do: "status" }));
  server.registerTool("connect_bmw", {
    title: "Connect BMW",
    description: "Starts the connection to the user's own BMW account and returns a BMW address and a code for the user. Needs the CarData client ID that the user created in the My BMW portal. Never ask for a BMW password.",
    inputSchema: z.object({ client_id: z.guid().describe("CarData client ID from the My BMW portal") }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, ({ client_id }) => run({ do: "connect", clientId: client_id }));
  server.registerTool("disconnect_bmw", {
    title: "Disconnect BMW",
    description: "Deletes the user's saved BMW logins and car data from this server, for all their apps.",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, () => run({ do: "disconnect" }));
  server.registerTool("car_details", {
    title: "Car details", description: "Model, equipment and specifications of the user's car.", inputSchema: car, annotations: reads,
  }, args => run({ do: "read", section: "vehicle", car: args.car }));
  server.registerTool("car_status", {
    title: "Car status",
    description: "Last reported mileage, range, fuel, charge, doors, locks and tyre pressures. Always tell the user the age of the values. The first use adds a data list named CarData MCP hosted to the user's BMW account.",
    inputSchema: car, annotations: { ...reads, readOnlyHint: false, destructiveHint: false },
  }, args => run({ do: "read", section: "telemetry", car: args.car }));
  server.registerTool("tyre_diagnosis", {
    title: "Tyre diagnosis", description: "BMW tyre wear and condition diagnosis.", inputSchema: car, annotations: reads,
  }, args => run({ do: "read", section: "tyres", car: args.car }));
  return server;
}

/** Runs only after the OAuth library has accepted the token for this server. */
export const mcp = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { props, auth } = ctx as unknown as { props?: Props; auth?: { scope?: string[] } };
    // Checked on every request, so removing an account takes effect at once and not when its token expires.
    if (!props?.dataKey || !isAllowed(env, props.githubId) || !auth?.scope?.includes("cardata:read"))
      return Response.json({ error: "access_denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    // Browsers send Origin. Apps connect from their servers or from native code and do not need it.
    const origin = request.headers.get("Origin");
    if (origin && origin !== env.PUBLIC_ORIGIN) return new Response(null, { status: 403 });
    // The person comes only from the checked token. No tool can name another one.
    const { githubId, dataKey } = props;
    const run: Run = async action => {
      const { text, failed } = await env.ACCOUNT.getByName(githubId).call(dataKey, action);
      return { content: [{ type: "text", text }], ...(failed && { isError: true }) };
    };
    return createMcpHandler(() => build(run)).fetch(request);
  },
};
