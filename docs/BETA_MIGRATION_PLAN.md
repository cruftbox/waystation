# Waystation beta migration plan

Audit date: November 30, 2026. Local baseline: `4feb523`; 28 unit tests passed on Node 26.13.1. The app runs directly from source and has no build script. The existing browser E2E harness targets the alpha sandbox. No beta deployment or live test was performed.

## Upstream baseline

- The [official announcement](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) sets December 1 as the start of the PDS rollout. Check actual support on each test account's PDS.
- npm lists `@atproto/space@0.1.0` and `@atproto/lex-space@0.1.0` as latest. The merged [Spaces documentation](https://github.com/bluesky-social/atproto-website/pull/823) uses `@atproto/lex` and `@atproto/lex-space`, including `SpaceReader` and `delegationTokenProviderFor`. Compare released package exports and transitive versions before replacing the nine alpha pins and overrides. Confirm the official release guidance before treating this combination as the release baseline.
- The upstream guide shows canonical record references as `at:space/{authority}/{spaceType}/{skey}/{author}/{collection}/{rkey}` and gives action-based scope examples. Verify room and record grammars and the exact grants required by each operation against the released SDK and a live PDS.
- The published [Atmosphere Groups spec](https://www.atmospheregroups.org/spec/) defines a group DID, meta and members spaces, a host-maintained modality index in members, per-space `org.atgrp.policy`, and a separate group-account OAuth flow for acting as the group. Unlisted rooms can be omitted from the index. A usable live host and authorized test group remain unverified.

## Implementation map

| Existing mechanism | Proposed change |
| --- | --- |
| `src/spaces.js` owns URI parsing, XRPC, credentials, writer and repo polling, record validation, and blob access. | Keep it as the integration point. Update protocol calls and URI handling there first. Retain application record parsing and use the SDK for credential and verified sync operations once its behavior is confirmed. Test room, record, and reaction references together. |
| `src/oauth.js` and `src/server.js` own client metadata, scopes, DPoP-backed sessions, CSRF, and error handling. | Keep server-side OAuth and encrypted session storage. Reconcile personal scopes and capability errors with released endpoints. Add group-account OAuth only for authorized administrative operations. |
| `src/identity.js`, `src/net.js`, and `src/files.js` contain identity resolution, outbound request controls, and attachment validation. | Keep these controls in the request path, including SDK-backed requests where applicable. Verify that equivalent restrictions hold for resolved group and PDS hosts and protected attachments. |
| `src/server.js` and `src/db.js` maintain the local room directory and open-by-invite flow. Chat views and sync cursors live in memory, keyed by viewer and room. | Keep the directory and invitation path so a newly added reader can open a room before posting. Keep content in bounded per-user views. Verify restart catch-up from the upstream source and define and test how quickly removed users lose access to messages and attachments. Consider persisted cursors only if needed and only with a way to rebuild the view. |
| `public/app.js` and the `/api/space*` routes serve the browser chat client. | Add group navigation before the shared room entry point. Start with explicit group DID entry and authorized modality discovery. Open eligible rooms through the existing chat path. Add supported management after participation works. |
| `lexicons/` defines Waystation space, plain-text and attachment messages, and reactions. External clients share those records. | Preserve the namespace and supported behavior. Document changes to room and message references and verify interoperability with a separate authorized identity. Message replies, rich text, editing, and deletion are outside the existing UI baseline. |
| `test/unit/core.test.js` and `test/e2e.mjs` cover local behavior and two-account sandbox flows. | Test URI grammar, authorization and network errors, visibility after revocation, restart catch-up, and group discovery using deterministic fixtures. Adapt live checks to an explicit beta target and dedicated accounts. |
| `deploy/` and `DEPLOY.md` use Apache and a Node service. `scripts/publish-lexicons.mjs` publishes the schemas required by OAuth. | Keep the deployment model. Prepare a fresh separate database and rollback instructions. Publish with an authorized production account, then provide the DNS operator with the exact record names, types, and values. Verify authoritative DNS and live OAuth before release. |

## Order and approval

1. Approve this plan before coding.
2. Verify package exports, pins, URI grammar, and scopes. Update the existing protocol boundary and run the automated suite.
3. Prove standalone OAuth, room access before first post, chat, reactions, attachments, restart catch-up, and revocation.
4. Add Groups participation first, then host-supported administration. Use the shared chat path.
5. Verify released packages and production-capable PDSes. Record exact dependency versions and finalization steps. Test with two authorized accounts and an existing compatible group when available.

Commit and push completed phases to `spaces-beta` after applicable build and automated checks pass. Record blocked live checks and complete required live verification before declaring readiness. DNS changes are performed by the project owner. Production deployment and merging to main require separate authorization.
