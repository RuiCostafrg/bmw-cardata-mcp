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
label { display: block; margin: 1rem 0 }
input { font: inherit; box-sizing: border-box; width: 100%; padding: .6rem; border-radius: .5rem; border: 1px solid }
strong { overflow-wrap: anywhere }
.code { font-size: 1.4em; letter-spacing: .05em }
.problem { border-left: .3rem solid #d33; padding-left: .8rem }
li { margin: .5rem 0 }
</style>
${body}
</html>`;

const notice = (problem?: string) => problem ? `<p class="problem" role="alert">${escape(problem)}</p>` : "";

export function consentPage(details: ConsentDescription, handle: string, problem?: string, clientId = ""): string {
  const name = escape(details.clientName);
  return page("Connect your BMW", `<h1>Let ${name} read your BMW data?</h1>
${notice(problem)}
<p>${details.clientDomain
    ? `This app is published by <strong>${escape(details.clientDomain)}</strong>.`
    : "This app chose its own name, and nobody has checked it."}
Access goes to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback
    ? "<p><strong>This gives access to an app on your own device.</strong> Continue only if you just started connecting from it.</p>" : ""}
<p>It can read everything that BMW shares about your car, such as mileage, doors, service, trips and charging. <strong>This includes where the car is and its navigation destination.</strong> It cannot control your car.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">
<label>Invite code
<input name="invite" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="100"></label>
<label>BMW client ID
<input name="client_id" value="${escape(clientId)}" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="100"></label>
<details><summary>Where do I find my BMW client ID?</summary>
<ol>
<li>Sign in to the My BMW website of your country as the main user of the car.</li>
<li>Open your car and choose BMW CarData.</li>
<li>Create a CarData client and copy its client ID.</li>
<li>Turn on access to the CarData API for that client. For live updates, also turn on CarData Stream.</li>
</ol></details>
<p>Next, you approve the access on BMW's own page. This server never asks for your BMW password.</p>
<button name="decision" value="approve">Continue</button>
<button name="decision" value="deny">Cancel</button>
</form>`);
}

export function bmwPage(pending: { url: string; code: string }, state: string, problem?: string): string {
  return page("Approve at BMW", `<h1>Approve the access at BMW</h1>
${notice(problem)}
<ol>
<li><a href="${escape(pending.url)}" target="_blank" rel="noopener noreferrer">Open the BMW page</a> and sign in with your own BMW account.</li>
<li>Enter this code: <strong class="code">${escape(pending.code)}</strong></li>
<li>Come back to this page and continue.</li>
</ol>
<p>Enter only a code that you see here. Never enter a code that somebody sent you.</p>
<form action="/finish">
<input type="hidden" name="state" value="${escape(state)}">
<button>I approved it</button>
<button name="cancel" value="1">Cancel</button>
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
