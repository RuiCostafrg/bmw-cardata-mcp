# Hosted access policy prototype

A small, standalone .NET 11 experiment for a multi-tenant hosted CarData
endpoint. It is **synthetic only**: no BMW calls, real accounts, VINs,
credentials, tokens, deployment or broker changes. Everything lives in this
directory and is exercised by a console test runner.

The prototype answers one question: after an upstream gateway has verified a
principal, may that principal read one vehicle container, and may a cached
answer be reused?

## What it proves

- A vehicle needs an **explicit `PRIMARY`** mapping for the verified principal.
  A missing, secondary or ambiguous mapping fails closed.
- The **container is bound** to the same account, principal and vehicle. A
  container owned by someone else, or attached to another vehicle, is denied.
- Missing mappings, the wrong user, not-yet-valid mappings, expired mappings
  and revoked mappings are denied.
- Authorization is checked **before** the cache on every read. Revocation or
  expiry therefore wins over a fresh cached entry, and a denied read invalidates
  that principal's cached entries for the requested binding.
- Cache keys include account, principal, vehicle, container and resource.
  Another account or another principal cannot address or receive the entry,
  even when the synthetic vehicle and container identifiers are identical.
- Every denied request is observable to the tests but never reaches the data
  source and never populates the cache.

## Auth boundary

```text
MCP client
   |  bearer token (not implemented here)
   v
Hosted gateway / auth adapter        <-- trusted boundary
   |  verifies issuer, audience, signature, expiry and scopes
   |  maps verified tenant + subject claims
   v
VerifiedPrincipal(account, principal)
   |
   +--> HostedAccessPolicy.Authorize(principal, vehicle, container, now)
   |       reads the authoritative mapping store
   |       requires explicit PRIMARY + live container binding
   |       returns an internal AccessGrant or a denial
   |
   +--> ScopedResponseCache (keyed by account, principal, vehicle, container, resource)
   |
   +--> IVehicleDataSource (synthetic in this prototype)
```

The important boundary rules are:

1. **Identity comes only from verified claims.** `VerifiedPrincipal` has an
   internal constructor. In production, only the OIDC/JWT adapter may create it,
   and it must validate the token on every request. Request headers, query
   parameters and tool arguments must never supply the account or principal.
2. **Vehicle and container are selectors, not identity.** They come from the
   request, so they are treated as untrusted. They can narrow a request; they
   cannot widen the verified principal's access.
3. **The mapping store is authoritative and per account.** A mapping record
   names the account, principal, vehicle and (for containers) the vehicle and
   container. There is no "first vehicle" or "default container" fallback.
4. **`PRIMARY` is explicit.** `MappingKind.Secondary` never grants access. Two
   `PRIMARY` records for the same principal and vehicle are treated as a
   configuration error and denied rather than guessed.
5. **The grant is an internal capability.** `AccessGrant` can only be produced
   by `HostedAccessPolicy`, and the cache and data source accept a grant rather
   than a bare vehicle/container pair.
6. **The cache is tenant-scoped.** A cache hit is only possible inside the exact
   account + principal + vehicle + container + resource scope. The cache never
   falls back to a vehicle-only or container-only key.
7. **The outbound reader is synthetic.** `SyntheticVehicleDataSource` performs
   no network I/O and returns only identifiers already present in the grant.

`SyntheticIdentityProvider` is a test double for the gateway. It is deliberately
not a real authenticator. Do not ship it, and do not treat a token string as
verified outside the adapter.

## Policy rules

| Condition | Result |
| --- | --- |
| No vehicle mapping for the account and vehicle | `MissingVehicleMapping` |
| Vehicle mapping exists, but for another principal in the account | `WrongPrincipal` |
| Principal has only `Secondary` vehicle mappings | `VehicleNotPrimary` |
| More than one `PRIMARY` vehicle mapping for the principal | `AmbiguousMapping` |
| Vehicle mapping revoked | `VehicleRevoked` |
| `now < ValidFrom` | `VehicleNotYetValid` |
| `now >= ExpiresAt` | `VehicleExpired` |
| No container mapping for the account, vehicle and container | `MissingContainerMapping` |
| Container mapping exists, but for another principal | `WrongPrincipal` |
| More than one container mapping for the principal | `AmbiguousMapping` |
| Container mapping revoked | `ContainerRevoked` |
| Container `now < ValidFrom` | `ContainerNotYetValid` |
| Container `now >= ExpiresAt` | `ContainerExpired` |
| Otherwise | allow; return a scoped `AccessGrant` |

The deny reason is exposed here so tests can assert the exact failure. A
production gateway should log the reason internally and return a generic denial
to the client so it does not become an existence oracle for vehicles or
containers.

## Negative and boundary tests

Run `./run-tests.sh` (or `dotnet run --project HostedAccess.csproj -c Release`).
The runner prints one line per test and exits non-zero on failure.

| Requirement | Test |
| --- | --- |
| Unknown synthetic token is rejected | `authentication_rejects_unknown_synthetic_token` |
| Explicit `PRIMARY` mapping allows | `explicit_primary_mapping_allows_read` |
| Same-scope cache hit | `same_scope_cache_hit` |
| Cache expires at the TTL boundary | `cache_expiry_refetches_at_ttl_boundary` |
| Missing vehicle mapping | `missing_vehicle_mapping_denied` |
| Missing container mapping | `missing_container_mapping_denied` |
| Wrong user on the vehicle | `vehicle_mapping_for_another_principal_denied` |
| Wrong user on the container | `container_mapping_for_another_principal_denied` |
| Secondary mapping cannot borrow a primary | `secondary_mapping_cannot_borrow_another_principals_primary` |
| Ambiguous primary fails closed | `ambiguous_primary_mapping_denied` |
| Absent kind or unrecognized state | `missing_kind_and_unknown_states_are_denied` |
| Secondary mapping before revoked primary | `secondary_first_cannot_mask_primary_revocation` |
| Revoked vehicle mapping | `revoked_vehicle_mapping_denied` |
| Expired vehicle mapping, including the exact boundary | `expired_vehicle_mapping_denied_at_boundary` |
| Not-yet-valid vehicle mapping | `future_vehicle_mapping_denied` |
| Revoked container mapping | `revoked_container_mapping_denied` |
| Expired container mapping | `expired_container_mapping_denied` |
| Container bound to a different vehicle | `container_bound_to_another_vehicle_denied` |
| Another account's mapping is invisible | `mapping_from_another_account_is_not_visible` |
| Cross-account cache reuse is denied | `cross_account_cache_reuse_denied` |
| Cross-principal cache reuse in one account is denied | `cross_principal_same_account_cache_reuse_denied` |
| Revocation invalidates a cached read | `revocation_invalidates_cached_read` |
| Expiry invalidates a cached read | `expiry_invalidates_cached_read` |
| Container revocation invalidates a cached read | `container_revocation_invalidates_cached_read` |
| A denial does not evict another principal's cache | `denial_does_not_evict_another_principals_cache` |
| Cache is scoped by resource | `cache_is_scoped_by_resource` |
| Cache is scoped by container | `cache_is_scoped_by_container` |

## Run

```sh
cd tests/hosted-access
./run-tests.sh
```

On PRoot (Termux/Ubuntu), the script exports
`DOTNET_GCHeapHardLimit=40000000`. To run without the script:

```sh
DOTNET_GCHeapHardLimit=40000000 \
  dotnet run --project tests/hosted-access/HostedAccess.csproj -c Release
```

Expected final line: `27 passed, 0 failed`.

## Layout and why it is isolated

The parent `tests/Contract.csproj` compiles nested `*.cs` files. To avoid
colliding with that contract build, this experiment:

- keeps all C# in `*.source` files and includes them explicitly from
  `HostedAccess.csproj`;
- has no `*.cs` file under `tests/hosted-access/`;
- redirects `bin/` and `obj/` to the repository-level, already-ignored
  `bin/hosted-access/` through `Directory.Build.props`, so generated
  `*.AssemblyInfo.cs` files never appear under `tests/`.

The parent projects and the local broker are not modified. To confirm the
contract project does not see these files:

```sh
dotnet msbuild tests/Contract.csproj -getItem:Compile \
  | grep -i hosted-access || true
```

## Non-goals and production gaps

This is a policy prototype, not a hosted service. It does not implement:

- OAuth/OIDC, PKCE, token validation, session management or BMW consent binding;
- credential storage, token refresh, revocation webhooks or account deletion;
- mapping administration, provisioning or a durable mapping database;
- a persistent or distributed cache, eviction, concurrency control or quotas;
- audit logging, alerting, rate limiting or client-facing error hardening;
- real BMW REST/MQTT calls, VINs, containers, accounts or credentials;
- changes to the existing local broker, vault, streaming or pipe behavior.

Before using the rules in production, add the verified auth adapter, an
authoritative mapping source, a trusted UTC clock with explicit skew handling,
tenant-scoped storage for credentials/caches/quotas/streams, generic client
errors with internal reason logging, and independent security review. A
compromised host, mapping store or clock is outside this prototype's scope.
