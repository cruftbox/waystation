# Spaces protocol compatibility

Phase 2 baseline, November 30, 2026. The [upstream Spaces guide change](https://github.com/bluesky-social/atproto-website/pull/823) and published package exports were checked. The exact dependency graph and registry integrity hashes are in `package-lock.json`.

| Package | Version | Use and verification |
| --- | --- | --- |
| `@atproto/space` | 0.1.0 | Low-level protocol primitives used by the Spaces SDK. Live sync remains unverified. |
| `@atproto/syntax` | 0.8.0 | Published grammar for room references and record URIs in `src/spaces.js`. Local tests cover valid references and malformed, old-alpha, and cross-room input. |
| `@atproto/crypto` | 0.5.9 | P-256 keys in `src/spaces.js`. Live credential issuance remains unverified. |
| `@atproto/oauth-client`, `@atproto/oauth-client-node` | 0.10.0, 0.5.22 | Server-side OAuth in `src/oauth.js`. The upstream guide confirms that explicit `collection` parameters are supported. Verify the granted scopes with a beta PDS. |
| `@atproto/lex-space` | 0.1.0 | `SpaceReader.pullRepo` verifies snapshots and incremental updates using Waystation's outbound request controls. `SpaceCredential` validates key binding and signs credential requests. The SDK results are exercised with deterministic fixtures. |

All listed packages come from [bluesky-social/atproto](https://github.com/bluesky-social/atproto). Room and reaction references now use `at:space/`. Alpha room links and data require no migration under the project brief. Republish the updated reaction Lexicon with the rest of the namespace before live testing.

## Before release

- Review the final release guidance and verify OAuth, credential issuance, blob access, and revocation with a beta PDS.
- Verify live restart catch-up and truncated-log recovery. Local fixtures exercise how Waystation applies SDK results. Each room view retains its verified repo heads and CID indexes in memory. A fresh view starts with snapshots. Large rooms remain subject to writer, response-size, and record limits.
- Live browser tests require a dedicated Waystation instance, published production Lexicons, and two authorized accounts on a compatible PDS. Run the harness with explicit `WAYSTATION_URL` and `WAYSTATION_E2E_ENV`.
- Groups participation follows the [Groups spec at 0885261](https://tangled.org/atmospheregroups.org/spec/commit/0885261c9cd1af80e89908571f926c2d0c71771f). Verify opt-in read grants, metadata, membership confirmation, indexed room access, and sending as a personal account with an authorized live test group. The interface shows role IDs and room keys. Discovery checks up to 24 compatible rooms and omits unlisted rooms. It uses a verified snapshot of the group account's members repo.
- Personal membership actions require separate opt-in grants. Verify service-auth audience routing on a compatible host, redeeming an inbox invite, pending and open admission, confirmation, and leaving. Confirm that the member loses access and that confirmation cleanup succeeds or reports a partial result.
- Invitations sent as the group, member removal, and room creation require the group-account OAuth flow. The spec describes host-side role enforcement and tracking of the personal authorizer. Waystation still needs a verified host contract or test setup for binding the resulting session to the personal identity already signed in. Keep these operations unavailable pending that verification.
- The npm audit reports one high-severity [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) through the current OAuth dependency tree. The installed upstream packages require Zod 3, and npm reports no compatible automatic fix. Recheck upstream updates before release.
