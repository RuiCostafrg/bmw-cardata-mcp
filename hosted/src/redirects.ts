const google = ["https://antigravity.google/oauth-callback", "https://antigravity.google.com/oauth/callback"];
// Google also relays sign-ins for other companies' projects here, so only custom Gemini apps are accepted.
// Gemini registers all six addresses at once.
const gemini = /^https:\/\/oauth-redirect(-sandbox|-test)?\.googleusercontent\.com\/[ra]\/user_bound_custom-mcp-[\w.-]+$/;

/** Where an app may receive access: the apps we support, or the user's own device. */
export function isKnownRedirect(value: string): boolean {
  const url = URL.parse(value);
  if (!url || url.username || url.password) return false;
  if (google.includes(value) || gemini.test(value)) return true;
  if (url.protocol === "https:" && !url.port) return ["claude.ai", "claude.com", "chatgpt.com"].includes(url.hostname);
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}
