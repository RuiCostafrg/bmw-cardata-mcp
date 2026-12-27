# Hosted server

An MCP server on Cloudflare Workers for a small group of invited people. Each
person signs in with their own GitHub account. It has no BMW access yet. The only tool,
`connection_status`, confirms that you are signed in.

## How sign-in works

1. An app such as Claude asks for access and gets a page that names the app and
   the address that receives access.
2. After you allow it, GitHub confirms who you are. The server asks GitHub for no
   permissions and does not keep the GitHub token.
3. Only accounts in `ALLOWED_GITHUB_IDS` get a token. It works for one hour and
   the app can renew it for 30 days.
4. Every request checks the list again, so removing a person cuts off their
   existing tokens at once and leaves everyone else connected.

Apps can only receive access at claude.ai, claude.com, chatgpt.com or on your own
device. OAuth, PKCE, token storage and the binding of each step to your browser
come from `@cloudflare/workers-oauth-provider`. Without `ALLOWED_GITHUB_IDS`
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
| `ALLOWED_GITHUB_IDS` | variable | Numeric IDs separated by commas, from `https://api.github.com/users/<login>` |
| `GITHUB_CLIENT_ID` | variable | From your GitHub OAuth app |
| `GITHUB_CLIENT_SECRET` | secret | From your GitHub OAuth app |
| `OAUTH_KV` | KV namespace | Stores hashed tokens and encrypted sign-in data |

The callback address of the GitHub OAuth app is `<PUBLIC_ORIGIN>/callback`.
