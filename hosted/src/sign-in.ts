import { AuthorizationError, authorizationErrorRedirect, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { type Env, isAllowed, type Props } from "./env.ts";
import { accountId, authorizeUrl, challenge } from "./github.ts";
import { isKnownRedirect } from "./redirects.ts";
import { newKey } from "./seal.ts";
import { consentPage, messagePage, secure } from "./pages.ts";

const redirect = (headers: Headers, location: string) => {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
};

/** Consent first, then GitHub. The library binds both steps to the browser that started them. */
async function authorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    const asked = await oauth.parseAuthRequest(request);
    // Registration checks this too, but an app with a metadata document never registers.
    if (!isKnownRedirect(asked.redirectUri)) return messagePage("Unknown app", "This server only accepts known apps.", 400);
    const details = await oauth.describeConsent(asked);
    const consent = await oauth.beginConsent(asked);
    return new Response(consentPage(details, consent.handle), { headers: secure(consent.headers) });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  const form = await request.formData();
  const handle = String(form.get("handle"));
  if (form.get("decision") !== "approve") return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
  // There is one scope, so the page offers no choice and the form cannot widen it.
  const approved = await oauth.approveConsent(request, handle, { scope: ["cardata:read"] });
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
  return redirect(headers, authorizeUrl(env, state, await challenge(verifier)));
}

async function callback(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const { request: asked, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
  const code = new URL(request.url).searchParams.get("code");
  if (!code) return redirect(headers, authorizationErrorRedirect(asked, "access_denied"));
  let githubId: string;
  try {
    githubId = await accountId(env, code, data.verifier);
  } catch {
    return messagePage("Sign-in failed", "GitHub could not confirm your account. Start again from your app.", 502, headers);
  }
  if (!isAllowed(env, githubId))
    return messagePage("No access", "This server is by invitation, and your GitHub account is not on its list yet.", 403, headers);
  const props: Props = { githubId, dataKey: newKey() };
  const { redirectTo } = await oauth.completeAuthorization({
    request: asked, userId: githubId, metadata: {}, scope: asked.scope, props,
  });
  return redirect(headers, redirectTo);
}

export const signIn = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/authorize") return await authorize(request, env);
      if (pathname === "/callback" && request.method === "GET") return await callback(request, env);
      return new Response(null, { status: 404 });
    } catch (error) {
      // Only an error that carries a checked redirect address may go back to the app.
      if (error instanceof AuthorizationError && error.redirectTo) return redirect(new Headers(), error.redirectTo);
      if (error instanceof AuthorizationError) return messagePage("Start again", error.description ?? "This page has expired.", 400);
      if (error instanceof CimdFetchError) return messagePage("Unknown app", "This app could not be verified.", 400);
      throw error;
    }
  },
};
