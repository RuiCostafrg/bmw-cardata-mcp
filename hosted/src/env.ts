import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Account } from "./account.ts";

export interface Env {
  PUBLIC_ORIGIN: string;
  /** Secret. One `name:code` for each invited person, separated by commas. The name is only a note. */
  INVITES: string;
  /** Replaces BMW in local tests. Ignored unless it is a loopback address. */
  TEST_BMW_ORIGIN?: string;
  /** Replaces BMW's live stream in local tests. Ignored unless it is `127.0.0.1:port`. */
  TEST_MQTT?: string;
  /** Milliseconds that the stream stays open after the last request. Used only together with TEST_MQTT. */
  TEST_LEASE?: string;
  OAUTH_KV: KVNamespace;
  ACCOUNT: DurableObjectNamespace<Account>;
  /** Added to the environment by the OAuth library. */
  OAUTH_PROVIDER: OAuthHelpers;
}

/** What a token stands for. Encrypted by the OAuth library and readable only with the token. */
export interface Props {
  /** Hash of the account ID that BMW confirmed. */
  person: string;
  /** Hash of the invite code that was used. */
  invite: string;
  /** Opens the BMW data saved for this app. The server keeps no other copy. */
  dataKey: string;
}

export async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

// People type codes on a phone, so case, spaces and dashes do not matter.
const plain = (code: string) => code.toLowerCase().replace(/[\s-]/g, "");
const hash = (code: string) => sha256("invite:" + code);
/** Shorter codes could be guessed, so they do not work. */
const strong = (code: string) => /^[a-z0-9]{16,64}$/.test(code);

async function invites(env: Env): Promise<string[]> {
  const codes = (env.INVITES ?? "").split(",").map(entry => plain(entry.slice(entry.lastIndexOf(":") + 1)));
  return Promise.all(codes.filter(strong).map(hash));
}

/** Without a valid list nobody is invited. */
export async function isInvited(env: Env, invite: unknown): Promise<boolean> {
  return typeof invite === "string" && (await invites(env)).includes(invite);
}

export async function findInvite(env: Env, typed: string): Promise<string | undefined> {
  const code = plain(typed);
  if (!strong(code)) return undefined;
  const invite = await hash(code);
  return await isInvited(env, invite) ? invite : undefined;
}
