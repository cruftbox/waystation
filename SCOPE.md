# Waystation: scope

Waystation is a lightweight chat client for atproto Spaces. A player signs in with their atproto account over OAuth, finds the spaces they belong to, opens one, and chats. Waystation is generic: it contains no game logic. Its first use is testing Clockwork Conductor (a D&D bot) in Spaces, and development is expected to continue for other uses after that testing is complete.

All Waystation code lives in this repository. Clockwork-specific code, such as the bot reading Waystation messages, lives in the Clockwork Conductor repository.

## Decisions (2026-11-14)

- **Separate project.** Waystation has no Clockwork code or Clockwork concepts in it. MIT license; GitHub repository `cruftbox/waystation`.
- **Name (2026-11-15).** Renamed to Waystation because the earlier name sounded like an existing political social app. The rename moved the hostname, the lexicon NSIDs (`com.cruftmanor.waystation.*`), the server paths and the GitHub repository; spaces created under the earlier NSIDs were not carried over.
- **Server-side Node app.** A Node server holds each user's OAuth session and makes the Spaces calls; the browser talks only to Waystation's server. Node because Bluesky's official atproto OAuth and Spaces libraries are written for it, and OAuth on the Spaces sandbox was verified with them.
- **Hosting.** Runs at `waystation.cruftmanor.com` (A record plus TLS certificate) behind Apache, deployed over SSH. Setup is in DEPLOY.md; facts about the actual server are in `DEPLOY.local.md`, which is not committed.
- **Lexicon.** Space type `com.cruftmanor.waystation.space` and message record `com.cruftmanor.waystation.message` (`text` up to 1000 graphemes, `createdAt`). The schemas are published from the clockworkconductor sandbox account (did:plc:e2fj77s3rygus52me3ul6qka); DNS needs `_lexicon.waystation.cruftmanor.com` TXT `did=did:plc:e2fj77s3rygus52me3ul6qka`.
- **OAuth scopes.** Members: `space:com.cruftmanor.waystation.space?authority=*&collection=com.cruftmanor.waystation.message&collection=com.cruftmanor.waystation.reaction`. Hosts add `space:com.cruftmanor.waystation.space?authority=*&manage=create&manage=update`, chosen at sign-in with a checkbox. `listSpaces` is not used: it needs a read scope over every space type.
- **Target.** Build against the Spaces alpha sandbox (`https://spaces-alpha.host.bsky.network`) now. The public beta starts 2026-12-01 with an updated PDS and an official SDK; expect rework then.
- **Finding a space (revised 2026-11-14).** The first decision (a player enters a space owner's handle and Waystation lists that owner's spaces) does not work for a newly added member (see Known facts). Replacement, decided by the user: Waystation keeps a directory of the spaces created and members added through it, and a member sees those spaces after signing in. Any other space opens from an invite link that the owner copies in Waystation; the link carries the space URI and works only for members. There are no join requests: in a memberspace only the owner adds members.
- **Owner tools.** The owner of a space can create spaces and add or remove members by handle in Waystation.
- **Chat scope.** Plain text with a length cap; messages ordered by time with the author's handle; updates every few seconds. No editing or deleting. Emoji reactions from a fixed palette of 16 (added 2026-11-14).
- **Attachments (added 2026-11-14).** One file per message: PNG, JPEG, GIF or WebP shown inline, or a PDF offered as a download (12 MB cap for both, under the server-wide mod_security request body limit of 12.5 MB, so no filter change). The type is decided by the file's first bytes. Files are stored as blobs in the poster's repo and referenced from the message record; Waystation serves a file only if a message the viewer can currently see references it, fetched with the viewer's space credential (re-issued if older than 10 s), never cached by the browser.
- **Testers.** Anyone with a sandbox account can sign in. Testers must be told the sandbox is shared and unencrypted, and that nothing private belongs there.
- **Clockwork integration.** Clockwork's bot reads Waystation's generic message type and treats messages starting with "DM" as player actions. Waystation does not know about this.

## Known facts from sandbox testing

These come from the Clockwork Spaces assessment and were verified on the alpha sandbox, 2026-11-12 to 11-14.

- Spaces API names: `authorizeSpaceSync` (credential, about 605 s), `listWriters`, `putMembers` / `removeMembers`, `listSpaces`.
- Discovery gap: after a member was added, that member's `listSpaces` filtered by the owner's DID did not return the space. It appeared only after the member wrote a record there (brief, "Tested on the sandbox 2026-11-13"; `spaces-sandbox-test/run.mjs` test 23).
- OAuth scopes are enforced per collection, space type and management action. Owner tools need `manage=create` and `manage=update`. Production needs hosted `client-metadata.json`; the loopback client used in testing is development-only, and that test used in-memory session stores.
- Reading another member's records needs the space credential, an audience of the repo owner's DID, and an HPKE MAC request (`Accept-Signature`) on `listRepoOps` / `getRecord`.
- Writes into one's own repo are not gated; only the writer set is. A reader must read only repos in `listWriters`. Removal is enforced by the client, not revoked by the PDS: a removed member can keep writing, an existing credential keeps reading until it expires, and later credentials can still read the removed member's old repo. The client must stop reading a repo as soon as `listWriters` reports `repoRemoved`.
- The verified sync loop (`spaces-sandbox-test/python/soak.py`): keep a `listWriters` cursor, process `repoRemoved`, poll each active writer's repo with MAC-verified `listRepoOps`, keep a per-repo revision, sweep all active writers periodically as a safety net, and renew the credential about every nine minutes.
- `deleteSpace` does not remove members' records; each party clears their own.
- OAuth works when the space type has a published declaration found through a `_lexicon` DNS record.
- Measured latency (60-minute soak): write-to-detect p50 2.9 s, p95 5.0 s, with no duplicates, errors or rate limits.

Found while building (2026-11-14):

- A loopback OAuth client must declare every requested scope in its metadata; a request for a scope not declared fails with `invalid_scope`.
- `listSpaces` through OAuth needs `space:*?authority=<own DID>&action=read_self`.
- `authorizeSpaceSync` for a deleted space returns 400 `SpaceDeleted`.

## Unverified

- Whether the beta adds a member-discovery mechanism. The beta announcement says nothing about it, so Waystation is not designed on that assumption.

## Risks

- **Alpha-to-beta churn.** Revalidation is certain; the amount of rework is unknown.
- Deployment risks are tracked in `DEPLOY.local.md`, which is not committed.

## Plan (reviewed with Codex, 2026-11-14)

1. **Discovery decision (gate).** Owner-handle discovery fails for newly added members. Choose a replacement before building the space-list UI. Steps 2 to 5 do not depend on it.
2. **Host inventory, read-only.** On cruftmanor.com: existing reverse proxy, process manager, ports, users, backups and resource limits. Choose the setup to fit what is there.
3. **Lexicons and scope.** The minimal space type declaration, one message collection with its length rule, and the exact OAuth permission set (least privilege; `manage=create` and `manage=update` only for owner tools). Publish the declaration and the `_lexicon` TXT record.
4. **OAuth skeleton at the final hostname.** Hosted client metadata over HTTPS; durable per-user sessions; recovery after restart; logout and token revocation; `HttpOnly`, `Secure` session cookies; CSRF protection on every write and membership change. Verify the scopes, including owner management.
5. **One end-to-end chat slice.** Open a known space, renew credentials, run the verified sync loop, render messages with output escaping, post one message type into the user's own repo.
6. **Owner tools.** Create a space, add and remove members by handle, with tests of the removal behavior described in Known facts.
7. **Before outside testers.** Request-size limits, text validation, rate limits and resource quotas, and a notice on the sign-in page that the sandbox is shared and Spaces content is not end-to-end encrypted. No outside account signs in before this step is done.
8. **Beta revalidation.** After 2026-12-01, recheck discovery, OAuth, method names, credentials, sync, removal and lexicons before treating the alpha code as reusable. Expected changes are listed under "Beta revalidation" below.

Out of scope until beta: broader UI work, deployment polish, and abstractions around alpha APIs.

## Beta revalidation (researched 2026-11-25)

Compiled from public sources before the beta: the atproto blog ("Getting Ready for the Spaces Public Beta", 2026-11-13; "Devex goals for spaces", 2026-10-14), the Atmosphere forum threads "Atproto spaces alpha updates" (to 2026-11-25) and "Prepping Atmosphere Groups spec for beta release" (2026-11-21 to 11-25), and reiver.link/atproto/space (third party, describing proposal 0016 and the unmerged lexicon PR #5187 as of 2026-11-20). Recheck everything here against the official docs and SDK published on 2026-12-01.

Already current: the code is on the 2026-11-12 alpha build, which has the `com.atproto.space.*` namespace, `authorizeSpaceSync` with the delegation token in the body, HTTP Message Signatures, the `#atproto_kem` key, `com.atproto.memberspace.putMembers` / `removeMembers` / `listMembers`, and `repoRemoved` in `listWriters`. Nothing published so far renames these.

Likely required:

1. **Space URI format.** The forum post of 2026-11-25 says the beta rejects `at://<did>/space/<type>/<skey>` and uses `at:space/...`. Affects `parseSpaceUri` (`src/spaces.js`), invite links (`src/server.js`, `public/app.js`), the space directory in SQLite, and tests. The exact grammar is not published. If record URIs inside a space change too, the reaction lexicon's `subject` and `messageUri` change with them (inference).
2. **Dependencies.** Nine packages are pinned to `0.0.0-spaces-alpha-20261112204144`. Beta package names may differ: the draft docs (atproto-website PR #823) use `@bsky/space-sync`, which a reviewer says is about to be renamed; `@atproto/lex-space` is described as the stable layer.
3. **Leaving the sandbox.** Users will be on their real PDSes, and spaces on the alpha sandbox do not carry over. The lexicon declaration must be republished from a real account with `scripts/publish-lexicons.mjs` and the `_lexicon.waystation.cruftmanor.com` TXT record pointed at it, or OAuth fails.
4. **Real accounts.** Beta users are outside testers in practice: recheck the plan step 7 limits, and replace the sandbox wording on the sign-in page, `/privacy` and the README.

Possibly required (unverified):

5. **OAuth scope syntax.** `src/oauth.js` uses `collection=`. Reiver shows `action=read|create|update|delete` and no `collection=`. If so, the member scope and the scope check in `src/oauth.js` change.
6. **Blob upload.** Waystation uploads with `com.atproto.repo.uploadBlob` and reads with `com.atproto.space.getBlob`. Reiver's endpoint list has no space-specific upload; unclear whether that is an omission.
7. **Account status.** Reiver says a syncer must follow `com.atproto.sync.subscribeRepos` for `#account` events, since takedowns and deactivations are not delivered through space sync. Waystation does not, so it would keep showing a taken-down account's messages.

Optional, enabled by the beta:

8. **Notifications instead of polling.** Register for `notifySpaceUpdate` / `confirmRegistration` in `authorizeSpaceSync`. Needs a public XRPC endpoint on Waystation; `listWriters` still catches up missed notifications.
9. **Client attestation** in `authorizeSpaceSync`, with its key in the client metadata. Optional per reiver.
10. **SDK for the credential flow.** `lex-space` handles the delegation token, credential and signatures, which would replace most of the auth code in `SpaceView`, once the SDK is stable.

Ideas aligned with the community discussion (inference; some depend on the Atmosphere Groups lexicons, at tangled.org/opensocial.group/proposal, not yet read):

- **Group-owned spaces.** Atmosphere Groups (community spec, Atmosphere Coop, targeted for 2026-12-01) has group accounts with admin and member roles as records. A group could be a space's authority, giving co-hosts and a rule against removing the last admin. Waystation has one owner per space today.
- **Member discovery.** Per reiver, beta `listSpaces` returns spaces the user "has records in, or is the space authority of", the same gap seen on the sandbox. Waystation's directory stays necessary unless the Groups discovery mechanism covers it.
- **Public-read rooms.** memberspace policies have `publicRead`, and public spaces issue credentials without a delegation token: a read-only spectator view, such as a campaign log. Waystation creates spaces with `publicRead: false`.
- **Restricting writing apps.** The memberspace policy has `allowedApps`, which could limit writes to Waystation and the Clockwork bot.
- **managedspace.** Access decided by an app through `com.atproto.managedspace.checkAccess` instead of a member list. Waystation or Clockwork could be that app. Least understood of these.

No shared chat or message lexicon appeared in any source; Waystation's own message and reaction lexicons remain the only known option.

## Progress (2026-11-14)

1. Done. Directory plus invite links (user decision).
2. Done. Inventory recorded in `DEPLOY.local.md`.
3. Done. Lexicons in `lexicons/`, published to the sandbox; `_lexicon.waystation.cruftmanor.com` TXT record live.
4. Done. Live at https://waystation.cruftmanor.com (Apache proxy to the systemd service on 127.0.0.1:8791, Let's Encrypt certificate via acme.sh). 25/25 end-to-end checks pass against the hosted client with the production namespace.
5. Done. 25/25 end-to-end checks against the sandbox (`npm run e2e`): sign-in with both scopes, CSRF, create, add, discovery, open by link, post, read (about 0.5 to 0.7 s to see the other user's message), plain-text rendering, removal (messages hidden within about 2 s, removed member refused), sign-out.
6. Done (same test).
7. Done in code (size, rate and count limits, sandbox notice). Codex reviewed the code and found 10 issues (1 high, 5 medium, 4 low); all were fixed. Outside testers can sign in.
8. After 2026-12-01.
9. Attachments done. 40/40 end-to-end checks on the hosted site, including a PDF near the 12 MB cap through Apache and mod_security. Codex review: three findings (download slot released before sending, stale credential on downloads, browser cache shared across accounts) fixed; the 10 s credential window is a deliberate trade-off.
10. Image thumbnails (2026-11-14). The poster's browser draws PNG, JPEG and WebP images at 720 pixels on the long side and uploads that copy (WebP, or JPEG where the browser cannot write WebP; at most 256 KB) with the image's width and height. The chat shows the thumbnail in a box sized before it loads, with the file name and full size below; clicking opens the full file. GIFs and images already small enough get no thumbnail. Older messages show the full image. The thumbnail is served under the same rule as the file. The message lexicon gained optional `thumb`, `width` and `height` and was republished. 46/46 end-to-end checks.
11. Image preview before sending, and drag and drop onto the open chat (2026-11-14).
12. Reactions (2026-11-14). Record `com.cruftmanor.waystation.reaction` (`subject` = Waystation message URI, `emoji`, `createdAt`) in the reacting member's repo; removing a reaction deletes the record. Palette of 16: 👍 👎 ❤️ 😂 😮 😢 😡 🎉 🔥 💯 🎲 ⚔️ 🛡️ 💀 🐉 💰 (matched with or without U+FE0F). Counted once per author, emoji and message; only from current writers, only on shown messages. Chips under each message (yours highlighted, names on hover), "+" opens the palette. The space declaration now lists both collections. A probe showed the sandbox does not check the declaration's collection list on writes, so spaces created before the change take reactions. The sign-in scope gained the reaction collection, so existing sign-ins must sign in again to react. 57/57 end-to-end checks.

## Open items (2026-11-14)

- **Hosted e2e can sign the owner out.** A new sign-in whose host checkbox differs ends that account's web sessions of the other scope, so `npm run e2e` against the hosted site (signs in as the owner with host scope) can sign the owner out elsewhere. Run e2e against a local server.
- **Test-namespace lexicons.** `com.cruftbox.clockwork.waystationspace` and `.waystationmessage` stay published on the sandbox bot account because the local `.env` uses them (see README). They go away with the alpha.
- **Space deleted outside Waystation.** Its entry stays in the owner's list until clicked; opening it then removes it.
- **Beta revalidation** (plan step 8): lexicons and the `_lexicon.waystation.cruftmanor.com` record point at the sandbox bot account, which ends with the alpha.

## Future work

- None listed.

## Rules

- Credentials and OAuth session data never enter the repository. Local secrets live in `.env`.
- No passwords, tokens or DPoP keys in logs. Session storage is readable only by Waystation's service user and excluded from backups that leave the server.
- On its server, Waystation runs as its own OS user with its own directories and logs, listens on a loopback-only port behind the reverse proxy, and has resource limits, so it cannot affect other services on the host.
