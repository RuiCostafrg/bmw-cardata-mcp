// AES-256-GCM. The key travels only inside a person's own access token, so stored data cannot be read without it.
const hex = (data: Uint8Array) => Array.from(data, x => x.toString(16).padStart(2, "0")).join("");
function bytes(key: string): Uint8Array<ArrayBuffer> {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid data key");
  return Uint8Array.from(key.match(/../g)!, x => parseInt(x, 16));
}
const load = (key: string, use: "encrypt" | "decrypt") => crypto.subtle.importKey("raw", bytes(key), "AES-GCM", false, [use]);

export const newKey = (): string => hex(crypto.getRandomValues(new Uint8Array(32)));

/** A name for the key that does not reveal it. */
export async function keyId(key: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(key))));
}

export async function seal(key: string, place: string, value: unknown): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(place);
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, await load(key, "encrypt"), new TextEncoder().encode(JSON.stringify(value)));
  const sealed = new Uint8Array(12 + body.byteLength);
  sealed.set(iv);
  sealed.set(new Uint8Array(body), 12);
  return sealed;
}

/** Fails for another key, another place or changed data. */
export async function open<T>(key: string, place: string, sealed: Uint8Array): Promise<T> {
  const additionalData = new TextEncoder().encode(place);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12), additionalData }, await load(key, "decrypt"), sealed.slice(12));
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}
