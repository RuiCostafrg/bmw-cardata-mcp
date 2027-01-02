# Hosted server

An MCP server on Cloudflare Workers for a small group of invited people. Each
person signs in by approving the access at BMW and can read only their own cars. Reading was
tested with a real BMW account. Live updates were tested with a synthetic stream only.

## Who can see what

- Each person has a separate storage object, chosen by the account ID that
  BMW confirmed. What a person types never decides who they are. No tool has a parameter that names a person.
- BMW logins and readings are encrypted with a random key. That key exists only
  inside the access of the app that connected, for example Claude. The server
  stores no usable copy, so the person who runs it cannot read the data in the
  Cloudflare dashboard. That person can see times of use and the number
  of BMW requests, but no names, BMW accounts or cars.
- **This does not protect against a dishonest operator.** Whoever runs the server can
  publish changed code that reads data while people use it. Only running your own
  copy removes that trust.
- Keep `observability` off. Request traces contain BMW addresses with the VIN.
- Because of the key, each app has its own BMW login, and signing in again in an app
  means approving at BMW again.
- `disconnect_bmw` deletes the data of all your apps and signs them out. Logins that are unused for 30
  days are deleted, also those of people whose invite was removed.
- The server asks BMW for every value in [descriptors.txt](../descriptors.txt), including the
  location and navigation destination. The sign-in page says so. BMW only returns what it has for that car.

BMW allows 50 requests a day. When they are used up, or BMW is down, the last saved
reading is returned with its age and a warning.

## Live updates

- The first question opens BMW's stream for that person, and it closes 15 minutes after
  their last question. Nothing is received while nobody uses the server.
- New values replace older ones by the time the car reported them. While the stream has no
  gap, BMW's normal API is asked at most once an hour. After a gap it is asked again.
- The person needs CarData Stream turned on in the My BMW portal, with the wanted values
  selected there. Without it everything else still works.
- BMW allows one live connection per account. Another program that uses it blocks this one.
- The server cannot open a login without its owner's request. If Cloudflare restarts it,
  live updates return with the next question, and up to a minute of updates can be lost.
- On 2026-12-28 a test on Cloudflare refused expired, self-signed, untrusted and wrong-host
  certificates.

## How sign-in works

1. An app such as Claude asks for access and gets a page that names the app and
   the address that receives access.
2. The person enters their invite code and the client ID of their own CarData
   client. Without a valid invite the server sends nothing to BMW.
3. The page shows a BMW link and a code. The person approves on BMW's own page and
   comes back. The server never sees a BMW password.
4. BMW's answer contains the account ID, and the app gets a token. It works for one
   hour and the app can renew it as long as it is used every 30 days.
5. Every request checks the invite again, so removing one cuts off its tokens at
   once and leaves everyone else connected.

Apps can only receive access at claude.ai, claude.com, chatgpt.com, Google's
addresses for Antigravity and custom Gemini apps, or on your own device. OAuth, PKCE, token storage and the binding of each step to your browser
come from `@cloudflare/workers-oauth-provider`.

An invite does not belong to a BMW account, so a person could pass it on. Remove it
if that happens. As with every sign-in by code, nobody should enter a BMW code that
somebody else sent them, because that would give the sender access to their car.

## Invite someone

```sh
npm run invite -- anna
```

This prints a line such as `anna:code`. Add the line to the `INVITES` secret, with a
comma between people, and send only the code to that person. To remove somebody,
take their line out of the secret.

## Test

Node 24 or newer.

```sh
npm install
npx wrangler types --include-env=false
npm run check
npm test
```

The tests run the Worker locally with a fake BMW. `ONLINE=1 npm test` also
reads the public identity documents of Claude and VS Code.

## Deploy

Copy `wrangler.jsonc` to `wrangler.local.jsonc`, which Git ignores, and set the real
`PUBLIC_ORIGIN` and KV namespace ID there. Keep `INVITES` in a private JSON file
outside the repository.

```sh
npx wrangler kv namespace create bmw-cardata-oauth
npx wrangler deploy -c wrangler.local.jsonc --secrets-file FILE
```

## Settings

| Name | Kind | Value |
|---|---|---|
| `PUBLIC_ORIGIN` | variable | Public address of the Worker without a trailing slash |
| `INVITES` | secret | One `name:code` for each person, separated by commas. Empty means nobody |
| `ACCOUNT` | Durable Object | One per person, for encrypted BMW data |
| `OAUTH_KV` | KV namespace | Stores hashed tokens and encrypted sign-in data |
