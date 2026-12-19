# Security

Report vulnerabilities privately through GitHub security advisories.
Never include BMW codes, credentials, VINs, screenshots of your portal, or vehicle payloads.
Use synthetic examples. Maintainers should review workflow and dependency changes before execution.
CI uses synthetic data only and requires no BMW secrets.

## Local credential storage

Only the private terminal commands can open the vault. The stdio tools do
not accept credentials, change the privacy mode or offer a token export.
A saved login uses AES-256-GCM with a fresh 96-bit nonce for every write.
The authenticated header contains a version, key method and random 32-byte
salt. Writes flush an owner-only temporary file before atomic replacement.
Only one broker or setup command can use this login at a time.

The vault is under the OS local application data directory in
`bmw-cardata-mcp/login.vault` (normally `~/.local/share` on Linux).
Linux and macOS require owner-only permissions. Never copy or sync the
vault, put it in a repository or set
the application data directory to a shared folder.

Termux:API exposes RSA signing. A dedicated Android Keystore alias
`bmw-cardata-mcp-v1` signs a domain-separated challenge with the vault salt.
HKDF-SHA256 derives the encryption key from the private deterministic
signature. Never use this alias for any other purpose or disclose its
signatures. Hardware backing depends on the device. Processes with the
same Termux access can request signatures and unlock the vault.
Use passphrase mode on shared devices. Passphrase mode derives the key with
PBKDF2-HMAC-SHA256 and 600,000 iterations. No passphrase or decrypted key
is saved by this program.

Logout removes the local encrypted file and any abandoned encrypted staging
files with the exact temporary filename pattern while holding the login lock. The dedicated Android key stays
in Keystore. Logout cannot erase backups or revoke a token at BMW.
If credentials are exposed, unsubscribe the client in My BMW.
If a vault write fails during sign-in, connection or container setup, fix storage
and press Enter to retry the same encrypted save. The command keeps its lease
and pending token in memory. Typing `ABANDON` or terminating the process can
require fresh authorization. A revoked session stops serving cached readings.

If saving a rotation fails while the broker stays open, correct the storage
problem and retry. The broker retries saving before using or rotating the new
token. If the broker crashes between BMW rotating a token and the new file being
committed, a fresh device login may be necessary. Process memory, crash
dumps, compromised accounts and a hostile OS are outside this protection.

## Managed vault keys on Linux and macOS

Use a fresh OS account for a new installation. Existing Android and
passphrase vaults keep their original protection. Never overwrite an existing
key. Losing it requires a new BMW login.

For Linux desktops with an unlocked Secret Service and libsecret tools,
provision a key once if the entry does not already exist. Run in Bash.

```bash
set -o pipefail
openssl rand -base64 32 | secret-tool store --label='BMW CarData MCP' service bmw-cardata-mcp account vault
```

On macOS, use Keychain Access to create a generic password in the login
keychain. Set the service (item name) to `bmw-cardata-mcp`, account to
`vault` and password to 32 random bytes encoded in standard Base64.
Generate it in a trusted password manager. Avoid passwords on command lines.

On either desktop run `./bmw-keychain login` once and approve BMW, then
`./bmw-keychain connect` on each restart. The wrapper only reads an existing
entry. It passes the key to the broker process via `BMW_MCP_VAULT_KEY`.
Use the regular `./bmw-mcp serve` for MCP clients. Never give them the key.
Logout leaves the keychain entry intact.

## Managed infrastructure

A secret manager can inject the same 44-character Base64 key directly into
the broker environment. Use `./bmw-mcp login --managed` once in a private
terminal and `./bmw-mcp connect --headless` from the same user profile on
subsequent starts. Headless mode requires exactly one primary vehicle and
keeps location and charging history disabled. The key is removed from the
managed environment after reading, but privileged processes, host diagnostics
and process environment snapshots may still see it. Use a dedicated account.
The key protects a rotating encrypted vault. Never use a BMW token as the key.

- [Cloudflare Containers](https://developers.cloudflare.com/containers/examples/env-vars-and-secrets/)
  can inject a Worker secret with `ctx.container.start({env: {BMW_MCP_VAULT_KEY: env.BMW_MCP_VAULT_KEY}})`.
  Never return the binding to a caller. The container still needs durable
  private storage with locking and atomic replacement for the vault.
- [Vercel](https://vercel.com/docs/functions/runtimes) exposes sensitive
  environment variables to server-side functions. Keep the key out of client
  bundles, preview deployments and builds. Vercel Functions cannot host this
  long-lived stdio broker with a persistent vault. Keep the broker and its key
  on a private Linux host. A future Vercel gateway should use its own separate
  authentication credential.

Secret injection alone does not deploy a remote MCP endpoint. Use one
persistent Linux host and one writer per vault. Never use ephemeral storage,
an image layer or a read-only secret for the rotating vault.
