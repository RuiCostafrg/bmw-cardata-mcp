import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env.ts";
import { mcp } from "./mcp.ts";
import { isKnownRedirect } from "./redirects.ts";
import { signIn } from "./sign-in.ts";

export { Account } from "./account.ts";

let provider: OAuthProvider<Env> | undefined;

// The public address is a setting, so the provider is built from the environment on first use.
const build = (env: Env) => new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: mcp as never,
  defaultHandler: signIn as never,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: ["cardata:read", "offline_access"],
  requiredScopes: ["cardata:read"],
  resourceMetadata: { resource: env.PUBLIC_ORIGIN + "/mcp", authorization_servers: [env.PUBLIC_ORIGIN] },
  accessTokenTTL: 3600,
  refreshTokenTTL: 30 * 24 * 3600,
  refreshTokenIdleTTL: 30 * 24 * 3600,
  clientRegistrationCallback: ({ clientMetadata }) => {
    const redirects = clientMetadata.redirect_uris;
    if (!Array.isArray(redirects) || !redirects.length || !redirects.every(x => typeof x === "string" && isKnownRedirect(x)))
      return { code: "invalid_redirect_uri", description: "This server only accepts known apps." };
  },
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    // One address only, so tokens and cookies cannot be used through another name of this Worker.
    if (new URL(request.url).origin !== env.PUBLIC_ORIGIN) return new Response(null, { status: 404 });
    return (provider ??= build(env)).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
