# Hosted server

A private MCP server on Cloudflare Workers. You sign in with GitHub, and only one
GitHub account is allowed. It has no BMW access yet. The only tool,
`connection_status`, confirms that you are signed in.

## How sign-in works

1. An app such as Claude asks for access and gets a page that names the app and
   the address that receives access.
2. After you allow it, GitHub confirms who you are. The server asks GitHub for no
   permissions and does not keep the GitHub token.
3. Only the account in `ALLOWED_GITHUB_ID` gets a token. It works for one hour and
   the app can renew it for 30 days.
4. Every request checks that account again, so changing the setting cuts off
   existing tokens at once.

Apps can only receive access at claude.ai, claude.com, chatgpt.com or on your own
device. OAuth, PKCE, token storage and the binding of each step to your browser
come from `@cloudflare/workers-oauth-provider`. Without `ALLOWED_GITHUB_ID`
nobody can sign in.

## Test

Node 24 or newer.

```sh
npm install
npx wrangler types --include-env=false
npm run check
npm test
```

The test runs the Worker locally with a fake GitHub. `ONLINE=1 npm test` also
reads the public identity documents of Claude and VS Code.

## Settings

| Name | Kind | Value |
|---|---|---|
| `PUBLIC_ORIGIN` | variable | Public address of the Worker without a trailing slash |
| `ALLOWED_GITHUB_ID` | variable | Your numeric ID from `https://api.github.com/users/<login>` |
| `GITHUB_CLIENT_ID` | variable | From your GitHub OAuth app |
| `GITHUB_CLIENT_SECRET` | secret | From your GitHub OAuth app |
| `OAUTH_KV` | KV namespace | Stores hashed tokens and encrypted sign-in data |

The callback address of the GitHub OAuth app is `<PUBLIC_ORIGIN>/callback`.
