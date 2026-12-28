# Hosted server

An MCP server on Cloudflare Workers for a small group of invited people. Each
person signs in with their own GitHub account. Each person connects their own BMW account and can
read only their own cars. BMW access has been tested with a synthetic BMW service
only, not with a real account. Live streaming is not included yet.

## Who can see what

- Each person has a separate storage object, chosen by the GitHub account in their
  checked token. No tool has a parameter that names a person.
- BMW logins and readings are encrypted with a random key. That key exists only
  inside the access of the app that connected, for example Claude. The server
  stores no usable copy, so the person who runs it cannot read the data in the
  Cloudflare dashboard. That person can see GitHub IDs, times of use and the number
  of BMW requests.
- **This does not protect against a dishonest operator.** Whoever runs the server can
  publish changed code that reads data while people use it. Only running your own
  copy removes that trust.
- Keep `observability` off. Request traces contain BMW addresses with the VIN.
- Because of the key, each app connects to BMW once, and signing in again in an app
  means connecting BMW again.
- `disconnect_bmw` deletes the data of all your apps. Logins that are unused for 30
  days are deleted, also those of people who were removed from the list.
- Location, trips and charging history are never requested.

BMW allows 50 requests a day. When they are used up, or BMW is down, the last saved
reading is returned with its age and a warning.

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

The tests run the Worker locally with a fake GitHub and a fake BMW. `ONLINE=1 npm test` also
reads the public identity documents of Claude and VS Code.

## Settings

| Name | Kind | Value |
|---|---|---|
| `PUBLIC_ORIGIN` | variable | Public address of the Worker without a trailing slash |
| `ALLOWED_GITHUB_IDS` | variable | Numeric IDs separated by commas, from `https://api.github.com/users/<login>` |
| `GITHUB_CLIENT_ID` | variable | From your GitHub OAuth app |
| `GITHUB_CLIENT_SECRET` | secret | From your GitHub OAuth app |
| `ACCOUNT` | Durable Object | One per person, for encrypted BMW data |
| `OAUTH_KV` | KV namespace | Stores hashed tokens and encrypted sign-in data |

The callback address of the GitHub OAuth app is `<PUBLIC_ORIGIN>/callback`.
