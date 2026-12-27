import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  PUBLIC_ORIGIN: string;
  /** Numeric GitHub account IDs separated by commas. */
  ALLOWED_GITHUB_IDS: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  /** Replaces GitHub in local tests. Ignored unless it is a loopback address. */
  TEST_GITHUB_ORIGIN?: string;
  OAUTH_KV: KVNamespace;
  /** Added to the environment by the OAuth library. */
  OAUTH_PROVIDER: OAuthHelpers;
}

/** What a token stands for. Encrypted by the OAuth library and readable only with the token. */
export interface Props {
  githubId: string;
}

/** Only invited accounts may use this server. An unset list allows nobody, and a malformed entry matches nobody. */
export function isAllowed(env: Env, githubId: unknown): boolean {
  return typeof githubId === "string" && /^[1-9]\d*$/.test(githubId)
    && (env.ALLOWED_GITHUB_IDS ?? "").split(",").some(entry => entry.trim() === githubId);
}
