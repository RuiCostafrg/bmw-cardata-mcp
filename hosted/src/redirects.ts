/** Where an app may receive access: the apps we support, or the user's own device. */
export function isKnownRedirect(value: string): boolean {
  const url = URL.parse(value);
  if (!url || url.username || url.password) return false;
  if (url.protocol === "https:" && !url.port) return ["claude.ai", "claude.com", "chatgpt.com"].includes(url.hostname);
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}
