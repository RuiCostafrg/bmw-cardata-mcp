import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Action } from "./account.ts";
import { type Env, isInvited, type Props } from "./env.ts";

type Run = (action: Action) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;

function build(run: Run): McpServer {
  const server = new McpServer({ name: "bmw-cardata", version: "0.2.0" });
  const reads = { readOnlyHint: true, openWorldHint: true };
  const car = z.object({ car: z.number().int().min(1).default(1).describe("Number of the car from connection_status") });
  server.registerTool("connection_status", {
    title: "Connection status",
    description: "Lists the cars of the user's own BMW account and the BMW requests left today.",
    annotations: reads,
  }, () => run({ do: "status" }));
  server.registerTool("disconnect_bmw", {
    title: "Disconnect BMW",
    description: "Deletes the user's saved BMW logins and car data from this server and signs out all their apps.",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, () => run({ do: "disconnect" }));
  server.registerTool("car_details", {
    title: "Car details", description: "Model, equipment and specifications of the user's car.", inputSchema: car, annotations: reads,
  }, args => run({ do: "read", section: "vehicle", car: args.car }));
  server.registerTool("car_status", {
    title: "Car status",
    description: "Everything the car last reported, such as mileage, range, fuel, charge, doors, windows, tyre pressures, service, warnings, trips and location. Only values that BMW has for this car are returned, so an electric car has more about charging. Mention the location only when the user asks for it. While the user is active, new values from the car arrive live. Tell the user when the car last reported (carLastReportedHoursAgo), not when BMW was asked. Single values can be older, see their timestamps. The first use adds a data list named CarData MCP hosted full to the user's BMW account.",
    inputSchema: car.extend({ listEmpty: z.boolean().default(false).describe("Also list the names of the values that BMW does not have for this car") }),
    annotations: { ...reads, readOnlyHint: false, destructiveHint: false },
  }, args => run({ do: "read", section: "telemetry", car: args.car, listEmpty: args.listEmpty }));
  server.registerTool("tyre_diagnosis", {
    title: "Tyre diagnosis", description: "BMW tyre wear and condition diagnosis.", inputSchema: car, annotations: reads,
  }, args => run({ do: "read", section: "tyres", car: args.car }));
  return server;
}

/** Runs only after the OAuth library has accepted the token for this server. */
export const mcp = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { props, auth } = ctx as unknown as { props?: Props; auth?: { scope?: string[]; token: string } };
    // Checked on every request, so removing an invite takes effect at once and not when the token expires.
    if (!props?.person || !props.dataKey || !auth?.scope?.includes("cardata:read") || !await isInvited(env, props.invite))
      return Response.json({ error: "access_denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    // Browsers send Origin. Apps connect from their servers or from native code and do not need it.
    const origin = request.headers.get("Origin");
    if (origin && origin !== env.PUBLIC_ORIGIN) return new Response(null, { status: 403 });
    // The person comes only from the checked token. No tool can name another one.
    const { person, dataKey } = props, oauth = env.OAUTH_PROVIDER;
    const run: Run = async action => {
      const { text, failed, ended } = await env.ACCOUNT.getByName(person).call(dataKey, action);
      // Ending the access makes the app ask the person to sign in again.
      if (action.do === "disconnect") await revokeAll(oauth, person);
      else if (ended) {
        const token = await oauth.unwrapToken(auth.token);
        if (token) await oauth.revokeGrant(token.grantId, person);
      }
      return { content: [{ type: "text", text }], ...(failed && { isError: true }) };
    };
    return createMcpHandler(() => build(run)).fetch(request);
  },
};

async function revokeAll(oauth: Env["OAUTH_PROVIDER"], person: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(person, cursor ? { cursor } : {});
    await Promise.all(page.items.map(grant => oauth.revokeGrant(grant.id, person)));
    cursor = page.cursor;
  } while (cursor);
}
