import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";

// Client names and addresses are chosen by whoever registers the client.
const escape = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root { color-scheme: light dark }
body { font: 17px/1.5 system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1.25rem }
button { font: inherit; padding: .7rem 1.2rem; margin: .5rem .5rem 0 0; border-radius: .5rem; border: 1px solid }
strong { overflow-wrap: anywhere }
</style>
${body}
</html>`;

export function consentPage(details: ConsentDescription, handle: string): string {
  const name = escape(details.clientName);
  return page("Connect your car", `<h1>Let ${name} read your car data?</h1>
<p>${details.clientDomain
    ? `This app is published by <strong>${escape(details.clientDomain)}</strong>.`
    : "This app chose its own name, and nobody has checked it."}
Access goes to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback
    ? "<p><strong>This gives access to an app on your own device.</strong> Continue only if you just started connecting from it.</p>" : ""}
<p>It can read data. It cannot control your car. Next, you sign in with GitHub.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="approve">Allow</button>
<button name="decision" value="deny">Cancel</button>
</form>`);
}

export function messagePage(title: string, message: string, status: number, headers = new Headers()): Response {
  secure(headers);
  return new Response(page(escape(title), `<h1>${escape(title)}</h1><p>${escape(message)}</p>`), { status, headers });
}

/** No scripts, no framing, no caching and no address of this page sent to other sites. */
export function secure(headers: Headers): Headers {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cache-Control", "no-store");
  return headers;
}
