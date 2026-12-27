import type { Env } from "./env.ts";

function origins(env: Env): { web: string; api: string } {
  const test = env.TEST_GITHUB_ORIGIN;
  if (test && /^http:\/\/127\.0\.0\.1:\d+$/.test(test)) return { web: test, api: test };
  return { web: "https://github.com", api: "https://api.github.com" };
}

const callback = (env: Env) => env.PUBLIC_ORIGIN + "/callback";

export async function challenge(verifier: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Asks for no scope. GitHub then only confirms who the user is. */
export function authorizeUrl(env: Env, state: string, codeChallenge: string): string {
  const url = new URL("/login/oauth/authorize", origins(env).web);
  url.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: callback(env),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    allow_signup: "false",
  }).toString();
  return url.href;
}

/** Exchanges the code and returns the numeric account ID. The GitHub token is not kept. */
export async function accountId(env: Env, code: string, verifier: string): Promise<string> {
  const { web, api } = origins(env);
  const exchanged = await fetch(web + "/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callback(env),
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  // GitHub answers 200 with an error field when a code is not valid.
  const token = exchanged.ok ? (await exchanged.json<{ access_token?: unknown }>()).access_token : undefined;
  if (typeof token !== "string" || !token) throw new Error("GitHub did not accept the sign-in code");
  const user = await fetch(api + "/user", {
    headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token, "User-Agent": "cardata-mcp" },
    signal: AbortSignal.timeout(10_000),
  });
  const id = user.ok ? (await user.json<{ id?: unknown }>()).id : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) throw new Error("GitHub did not return an account");
  return String(id);
}
