import { type Env, sha256 } from "./env.ts";

/** An error whose message may be shown to the user. */
export class Failure extends Error {
  readonly kind: "refused" | "unavailable" | "quota" | "ended" | "other";
  constructor(message: string, kind: Failure["kind"] = "other") {
    super(message);
    this.kind = kind;
  }
}

export interface Tokens {
  access: string;
  refresh: string;
  expires: number;
  /** Only when BMW granted live updates. */
  stream?: { user: string; password: string };
}
export interface Pending { deviceCode: string; verifier: string; url: string; code: string; interval: number; nextPoll: number; expires: number }

async function challenge(verifier: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

const readScope = "authenticate_user openid cardata:api:read", streamScope = "cardata:streaming:read";

function origins(env: Env): { login: string; api: string } {
  const test = env.TEST_BMW_ORIGIN;
  if (test && /^http:\/\/127\.0\.0\.1:\d+$/.test(test)) return { login: test, api: test };
  return { login: "https://customer.bmwgroup.com", api: "https://api-cardata.bmwgroup.com" };
}

async function send(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Failure("BMW could not be reached. Try again later.", "unavailable");
  }
  if (response.status >= 500) throw new Failure("BMW is not available right now. Try again later.", "unavailable");
  return response;
}

async function form(env: Env, endpoint: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await send(`${origins(env).login}/gcdm/oauth/${endpoint}`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const body = await response.json<Record<string, unknown> | null>().catch(() => null);
  if (!body || typeof body !== "object" || (!response.ok && !body.error))
    throw new Failure("BMW sent an unexpected sign-in answer. Try again later.", "unavailable");
  return body;
}

function tokens(body: Record<string, unknown>, previous?: Tokens): Tokens {
  const lifetime = Number(body.expires_in), refresh = body.refresh_token ?? previous?.refresh;
  if (typeof body.access_token !== "string" || !body.access_token || typeof refresh !== "string" || !refresh || !(lifetime > 90))
    throw new Failure("BMW sent an incomplete sign-in answer. Try again.");
  const granted = typeof body.scope === "string" ? body.scope.split(" ").includes(streamScope) : !previous || !!previous.stream;
  const user = body.gcid || previous?.stream?.user, password = body.id_token;
  return { access: body.access_token, refresh, expires: Date.now() + (lifetime - 90) * 1000,
    ...(granted && typeof user === "string" && typeof password === "string" && password && { stream: { user, password } }) };
}

export async function startLogin(env: Env, clientId: string): Promise<Pending> {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const codeChallenge = await challenge(verifier);
  const ask = (scope: string) => form(env, "device/code", {
    client_id: clientId, response_type: "device_code", scope, code_challenge: codeChallenge, code_challenge_method: "S256",
  });
  let body = await ask(`${readScope} ${streamScope}`);
  // A client without the stream still works, only without live updates.
  if (body.error) body = await ask(readScope);
  if (body.error) throw new Failure("BMW did not accept this client ID. Check it, and check that it is subscribed to the CarData API.");
  const url = URL.parse(String(body.verification_uri)), code = String(body.user_code);
  if (url?.protocol !== "https:" || url.port || url.username || url.password || !/\.(bmwgroup|bmw)\.com$/.test(url.hostname)
    || !/^[A-Za-z0-9-]{1,32}$/.test(code) || typeof body.device_code !== "string" || !(Number(body.expires_in) > 0))
    throw new Failure("BMW sent an unexpected sign-in address.");
  const interval = Math.max(5, Number(body.interval) || 5);
  return { deviceCode: body.device_code, verifier, url: url.href, code, interval,
    nextPoll: Date.now() + interval * 1000, expires: Date.now() + Number(body.expires_in) * 1000 };
}

/** Returns nothing while the person has not finished at BMW. The account ID comes from BMW itself. */
export async function finishLogin(env: Env, clientId: string, pending: Pending): Promise<{ person: string; tokens: Tokens } | undefined> {
  const body = await form(env, "token", {
    client_id: clientId, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: pending.deviceCode, code_verifier: pending.verifier,
  });
  if (body.error === "slow_down") pending.interval += 5;
  if (body.error === "slow_down" || body.error === "authorization_pending") {
    pending.nextPoll = Date.now() + pending.interval * 1000;
    return undefined;
  }
  if (body.error) throw new Failure("The BMW sign-in was declined or has expired. Start again from your app.", "ended");
  const account = String(body.gcid ?? "").toLowerCase();
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(account) || /^[0-]+$/.test(account))
    throw new Failure("BMW did not say which account this is, so the server cannot connect it safely.");
  return { person: await sha256("bmw:" + account), tokens: tokens(body) };
}

export async function renew(env: Env, clientId: string, previous: Tokens): Promise<Tokens> {
  const body = await form(env, "token", { client_id: clientId, grant_type: "refresh_token", refresh_token: previous.refresh });
  if (body.error === "invalid_grant") throw new Failure("BMW has ended this connection. Connect this server again in your app.", "ended");
  if (body.error) throw new Failure("BMW did not renew the connection. Try again later.", "unavailable");
  return tokens(body, previous);
}

export function api(env: Env, access: string, path: string, create?: unknown): Promise<Response> {
  return send(`${origins(env).api}/customers/${path}`, {
    method: create ? "POST" : "GET",
    headers: { Accept: "application/json", Authorization: "Bearer " + access, "x-version": "v1", ...(create ? { "Content-Type": "application/json" } : {}) },
    ...(create ? { body: JSON.stringify(create) } : {}),
  });
}
