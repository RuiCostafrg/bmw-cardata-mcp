import { type AuthRequest, AuthorizationError, authorizationErrorRedirect, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { Failure, finishLogin, type Pending, startLogin } from "./bmw.ts";
import { type Env, findInvite, isInvited, type Props } from "./env.ts";
import { newKey } from "./seal.ts";
import { isKnownRedirect } from "./redirects.ts";
import { bmwPage, consentPage, messagePage, secure } from "./pages.ts";

/** Kept encrypted between the pages. Only the browser that started can open it, once. */
interface Started { clientId: string; invite: string; pending: Pending }

const redirect = (headers: Headers, location: string) => {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
};
const merge = (into: Headers, from: Headers) => {
  for (const cookie of from.getSetCookie()) into.append("Set-Cookie", cookie);
  return into;
};

async function askConsent(env: Env, asked: AuthRequest, headers = new Headers(), problem?: string, clientId?: string): Promise<Response> {
  const details = await env.OAUTH_PROVIDER.describeConsent(asked);
  const consent = await env.OAUTH_PROVIDER.beginConsent(asked);
  return new Response(consentPage(details, consent.handle, problem, clientId), { status: problem ? 400 : 200, headers: secure(merge(consent.headers, headers)) });
}

async function askBmw(env: Env, asked: AuthRequest, data: Started, headers: Headers, problem?: string): Promise<Response> {
  const next = await env.OAUTH_PROVIDER.beginUpstream(asked, { data, headers });
  return new Response(bmwPage(data.pending, next.state, problem), { headers: secure(next.headers) });
}

/** The person agrees, shows an invite and names their BMW client. Then BMW gives a code to approve. */
async function authorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    const asked = await oauth.parseAuthRequest(request);
    // Registration checks this too, but an app with a metadata document never registers.
    if (!isKnownRedirect(asked.redirectUri)) return messagePage("Unknown app", "This server only accepts known apps.", 400);
    return askConsent(env, asked);
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  const form = await request.formData();
  const handle = String(form.get("handle"));
  if (form.get("decision") !== "approve") return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
  // There is one scope, so the page offers no choice and the form cannot widen it.
  const { request: asked, headers } = await oauth.approveConsent(request, handle, { scope: ["cardata:read"] });
  const clientId = String(form.get("client_id") ?? "").trim().toLowerCase();
  // The invite comes first, so that strangers cannot use this server to send requests to BMW.
  const invite = await findInvite(env, String(form.get("invite") ?? ""));
  if (!invite) return askConsent(env, asked, headers, "This invite code is not valid.", clientId);
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(clientId))
    return askConsent(env, asked, headers, "This is not a BMW client ID. It looks like 12345678-abcd-1234-abcd-123456789012.", clientId);
  let pending: Pending;
  try {
    pending = await startLogin(env, clientId);
  } catch (error) {
    if (error instanceof Failure) return askConsent(env, asked, headers, error.message, clientId);
    throw error;
  }
  return askBmw(env, asked, { clientId, invite, pending }, headers);
}

/** The person comes back from BMW. BMW's answer, and nothing that was typed, decides who they are. */
async function finish(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const { request: asked, data, headers } = await oauth.finishUpstream<Started>(request);
  if (new URL(request.url).searchParams.has("cancel")) return redirect(headers, authorizationErrorRedirect(asked, "access_denied"));
  if (!await isInvited(env, data.invite)) return messagePage("No access", "This invite is no longer valid.", 403, headers);
  const { clientId, invite, pending } = data;
  if (Date.now() >= pending.expires) return messagePage("Start again", "The BMW code has expired. Start again from your app.", 400, headers);
  const waiting = "BMW has not confirmed it yet. Finish on the BMW page, wait a few seconds and continue.";
  if (Date.now() < pending.nextPoll) return askBmw(env, asked, data, headers, waiting);
  let login: Awaited<ReturnType<typeof finishLogin>>;
  try {
    login = await finishLogin(env, clientId, pending);
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    if (error.kind === "unavailable") return askBmw(env, asked, data, headers, error.message);
    return messagePage("Sign-in failed", error.message, 403, headers);
  }
  if (!login) return askBmw(env, asked, data, headers, waiting);
  const props: Props = { person: login.person, invite, dataKey: newKey() };
  await env.ACCOUNT.getByName(props.person).signIn(props.dataKey, clientId, login.tokens);
  const { redirectTo } = await oauth.completeAuthorization({
    request: asked, userId: props.person, metadata: {}, scope: asked.scope, props,
  });
  return redirect(headers, redirectTo);
}

export const signIn = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/authorize") return await authorize(request, env);
      if (pathname === "/finish" && request.method === "GET") return await finish(request, env);
      return new Response(null, { status: 404 });
    } catch (error) {
      // Only an error that carries a checked redirect address may go back to the app.
      if (error instanceof AuthorizationError && error.redirectTo) return redirect(new Headers(), error.redirectTo);
      if (error instanceof AuthorizationError) return messagePage("Start again", "This page has expired or was already used. Start again from your app.", 400);
      if (error instanceof CimdFetchError) return messagePage("Unknown app", "This app could not be verified.", 400);
      throw error;
    }
  },
};
