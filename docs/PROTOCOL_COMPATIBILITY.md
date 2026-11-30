# Spaces protocol compatibility

Phase 2 baseline, November 30, 2026. The [upstream Spaces guide change](https://github.com/bluesky-social/atproto-website/pull/823) and published package exports were checked. The exact dependency graph and registry integrity hashes are in `package-lock.json`.

| Package | Version | Use and verification |
| --- | --- | --- |
| `@atproto/space` | 0.1.0 | Credential signatures, KEM, and commit MAC in `src/spaces.js`. Imports and local tests pass. Live sync remains unverified. |
| `@atproto/syntax` | 0.8.0 | Published grammar for room references and record URIs in `src/spaces.js`. Local tests cover valid references and malformed, old-alpha, and cross-room input. |
| `@atproto/crypto` | 0.5.9 | P-256 keys in `src/spaces.js`. Live credential issuance remains unverified. |
| `@atproto/oauth-client`, `@atproto/oauth-client-node` | 0.10.0, 0.5.22 | Server-side OAuth in `src/oauth.js`. The upstream guide confirms that explicit `collection` parameters are supported. Verify the granted scopes with a beta PDS. |
| `@atproto/lex-space` | 0.1.0 candidate | The upstream guide uses `SpaceReader`. Evaluate it during standalone sync work with Waystation's outbound request controls and per-view limits. |

All listed packages come from [bluesky-social/atproto](https://github.com/bluesky-social/atproto). Room and reaction references now use `at:space/`. Alpha room links and data require no migration under the project brief. Republish the updated reaction Lexicon with the rest of the namespace before live testing.

## Before release

- Review the final release guidance and verify OAuth, credential issuance, blob access, and revocation with a beta PDS.
- The upstream `listRepoOps` Lexicon permits truncated logs, supplies a pagination cursor, and calls for comparing the final set hash. The existing poller still uses the alpha sync algorithm. Verify SDK-based sync or implement equivalent verified snapshot recovery before claiming reliable restart catch-up or live beta compatibility.
- The npm audit reports one high-severity [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) through the current OAuth dependency tree. The installed upstream packages require Zod 3, and npm reports no compatible automatic fix. Recheck upstream updates before release.
