<img src="public/icon.svg" width="64" height="64" alt="Waystation icon: a brown armchair on a cream tile">

# Waystation

A lightweight chat client for the atproto Spaces public beta. Sign in with your Atmosphere account, open a space, and chat. You can share images and PDFs, react, reply, search loaded messages, and edit or delete your own messages.

<p>
  <img src="docs/screenshots/desktop-dark.png" width="640" alt="Waystation in the Ocean theme, with hosted and joined spaces, image attachments in the chat, and active members">
  <img src="docs/screenshots/mobile-light.png" width="180" alt="Waystation on a phone in light mode: the space list above a chat with an image and a message">
</p>

The public beta is live at [waystation.cruftmanor.com](https://waystation.cruftmanor.com). You need an account on a server that supports Spaces. See [SCOPE.md](SCOPE.md) for the project history, [DEPLOY.md](DEPLOY.md) for the server setup, and [Privacy](https://waystation.cruftmanor.com/privacy) for what the server can see and store.

## Rooms and groups

To host a room, check **I want to host spaces** when signing in. Choose **Private** if you want to add people by handle, or **Public** if you want anyone with the short invite link to be able to join. People sign in and join before they can read or post. Hosts can rename rooms without changing their short links, remove members, and block an account from rejoining a public room. Members can leave an individual chat.

To browse an existing Atmosphere Group, opt into Groups access at sign-in and enter the group DID. Waystation lists compatible rooms you can access. The membership option at sign-in lets you request access, redeem an invitation, confirm membership, or leave a group when its host supports those actions.

[Clockwork Conductor](https://github.com/cruftbox/clockwork-conductor) can run a D&D campaign in a Waystation room. The bot is a separate service and joins as a member.

## How it works

Waystation keeps the OAuth session on the server and makes the Spaces requests on your behalf. It encrypts session credentials in SQLite with a key held on the same server. The operator can read chat content that passes through Waystation.

For each viewer, Waystation gets a Space credential, tracks the writer list, and uses the Spaces SDK to verify repo snapshots and incremental updates. Recent message contents live in memory. SQLite stores room directory information, short link codes, read positions, and rejoin blocks.

Messages and reactions are written to the author's Space repository. Attachments are stored as blobs on the author's account server. The Active panel shows members who've posted or reacted. The header offers System, Light, Dark, Ocean, Forest, and Midnight themes.

## Lexicons

`lexicons/space.json` declares the Space type. `lexicons/message.json` and `lexicons/reaction.json` define the chat records. Publish all three as `com.atproto.lexicon.schema` records and point the `_lexicon.<authority>` DNS record at the publisher's DID. See the environment variables in [the publishing script](scripts/publish-lexicons.mjs).

## Development

Requires Node 22.13 or later (uses `node:sqlite`).

    npm install
    cp .env.example .env     # set SESSION_KEY; PUBLIC_URL=http://127.0.0.1:8790 uses the loopback OAuth client
    npm start
    npm test                 # unit tests
    npm run e2e              # requires WAYSTATION_URL, WAYSTATION_E2E_ENV, and Edge or Chrome

With a loopback `PUBLIC_URL`, the configured Space type declaration must already resolve. Run the [browser harness](test/e2e.mjs) only against a dedicated beta test instance with a fresh SQLite database and two dedicated accounts on the same PDS. Its cleanup currently uses app passwords and still needs to be updated for the public beta.

## Contributors

- Codex

## License

MIT
