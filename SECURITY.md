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
Unix requires owner-only permissions. Windows relies on the user's private
profile ACL. Never copy or sync the vault, put it in a repository or set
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
