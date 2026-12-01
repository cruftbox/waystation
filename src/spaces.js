// Spaces protocol calls. Two kinds:
//  - calls made as the user through their OAuth session (delegation token,
//    createRecord, createSpace, member management, listSpaces);
//  - credential calls to a space host or repo host (authorizeSpaceSync,
//    listWriters, listRepoOps), signed with a per-view keypair.
//
// SpaceView holds one user's read state for one space: a credential, the
// listWriters cursor, verified repo heads and CIDs, and recent messages.

import { P256Keypair } from '@atproto/crypto'
import { AtUri, SpaceRef, isSpaceRefString, isSpaceAtUriString } from '@atproto/syntax'
import { SpaceCredential, SpaceReader } from '@atproto/lex-space'
import { config } from './config.js'
import { pdsFor, resolveDid, forgetDid } from './identity.js'
import { safeFetch, checkUrl, MAX_RESPONSE_BYTES } from './net.js'
import { attachmentFromRecord } from './files.js'

const TIMEOUT_MS = 15000
const MAX_WRITERS = 200
const READ_CONCURRENCY = 4
const MAX_TRACKED_RECORDS = 10000
const FUTURE_SLACK_MS = 5 * 60 * 1000

export class XrpcError extends Error {
  constructor(method, status, body) {
    super(`${method}: HTTP ${status}${body?.error ? ` ${body.error}` : ''}${body?.message ? `: ${body.message}` : ''}`)
    this.method = method
    this.status = status
    this.error = body?.error
  }
}

// Read a fetch Response body with a size cap.
async function readCapped(res, maxBytes = MAX_RESPONSE_BYTES) {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new Error('response too large')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// res is a fetch Response (OAuth fetchHandler) or a safeFetch result.
async function parse(method, res) {
  const text = typeof res.text === 'string' ? res.text : await readCapped(res)
  let body = {}
  if (text) {
    try { body = JSON.parse(text) } catch { body = { error: 'BadResponse', message: text.slice(0, 200) } }
  }
  if (!res.ok) throw new XrpcError(method, res.status, body)
  return { body, headers: res.headers }
}

function qs(query) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null) p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `?${s}` : ''
}

// ---------- calls as the user (OAuth session, user's own PDS) ----------

export async function asUser(session, method, { query, body } = {}) {
  const res = await session.fetchHandler(`/xrpc/${method}${qs(query)}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  return (await parse(method, res)).body
}

// ---------- unauthenticated or credential calls to another host ----------

export async function hostCall(host, method, { query, body, headers = {} } = {}) {
  const res = await safeFetch(`${host}/xrpc/${method}${qs(query)}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined,
    timeoutMs: TIMEOUT_MS,
  })
  return parse(method, res)
}

export function parseSpaceUri(uri) {
  if (!isSpaceRefString(uri)) return null
  const ref = SpaceRef.parse(uri)
  return { uri: ref.toString(), authority: ref.spaceDid, spaceType: ref.spaceType, skey: ref.skey }
}

// ---------- message records ----------

function cleanText(s, max) {
  if (typeof s !== 'string') return null
  // Drop control characters except newline and tab.
  const t = s.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim()
  if (!t) return null
  const cps = [...t]
  return cps.length > max ? `${cps.slice(0, max).join('')}…` : t
}

function cleanDate(s) {
  const d = typeof s === 'string' ? Date.parse(s) : NaN
  return Number.isFinite(d) ? new Date(d).toISOString() : null
}

// ---------- reactions ----------

// The emoji a reaction may use, in display order. Compared without the
// emoji variation selector (U+FE0F), which clients add or omit.
export const REACTION_EMOJI = [
  '👍', '👎', '❤️', '😂', '😮', '😢', '😡', '🎉',
  '🔥', '💯', '🎲', '⚔️', '🛡️', '💀', '🐉', '💰',
]
const bareEmoji = (s) => String(s).replace(/\uFE0F/g, '')
const EMOJI_BY_BARE = new Map(REACTION_EMOJI.map((e) => [bareEmoji(e), e]))

// The palette form of an emoji, or null if it is not in the palette.
export function paletteEmoji(s) {
  return typeof s === 'string' && s.length <= 16 ? EMOJI_BY_BARE.get(bareEmoji(s)) ?? null : null
}

function messageUri(space, repo, rkey) {
  return SpaceRef.parse(space.uri).recordUri(repo, config.messageCollection, rkey).toString()
}

export function parseMessageRef(space, subject) {
  if (typeof subject !== 'string' || !isSpaceAtUriString(subject)) return null
  const record = new AtUri(subject)
  if (!record.authorDid || !record.rkey || record.collection !== config.messageCollection) return null
  if (SpaceRef.for(subject).toString() !== space.uri) return null
  if (messageUri(space, record.authorDid, record.rkey) !== subject) return null
  return { author: record.authorDid, rkey: record.rkey }
}

export function reactionFromRecord(value, space) {
  const emoji = paletteEmoji(value?.emoji)
  const subject = value?.subject
  if (!emoji || !parseMessageRef(space, subject)) return null
  return { subject, emoji }
}

// A message needs text, an attachment, or both. An attachment that fails
// validation is dropped; the message then needs text to be shown.
export function messageFromRecord(value, max = config.maxMessageLength) {
  if (!value || typeof value !== 'object') return null
  const text = cleanText(value.text, max)
  const attachment = attachmentFromRecord(value.attachment)
  if (!text && !attachment) return null
  return { text: text ?? '', createdAt: cleanDate(value.createdAt), attachment }
}

// Display order: createdAt, then author DID, then rkey. createdAt is
// author-supplied, so this is presentation order, not proof of sequence.
export function compareMessages(a, b) {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1
    : a.author < b.author ? -1 : a.author > b.author ? 1
    : a.rkey < b.rkey ? -1 : a.rkey > b.rkey ? 1 : 0
}

// ---------- SpaceView ----------

export class SpaceView {
  constructor({ session, space, reader }) {
    this.session = session
    this.space = space // parsed
    this.cred = null
    this.credentialPending = null
    this.cursor = undefined
    this.writers = new Set()
    this.repos = new Map() // repo -> verified head and CID index
    this.trackedRecords = 0
    this.reader = reader ?? new SpaceReader(
      { spaceType: space.spaceType, collections: [] },
      SpaceRef.parse(space.uri),
      {
        credentialProvider: (_ref, { renew } = {}) => this.credential(renew),
        didResolver: {
          async resolve(did, { noCache } = {}) {
            if (noCache) forgetDid(did)
            return (await resolveDid(did)).raw
          },
        },
        async fetch(input, init) {
          const request = new Request(input, init)
          const res = await safeFetch(request.url, {
            method: request.method,
            headers: Object.fromEntries(request.headers),
            signal: request.signal,
            binary: true,
          })
          const body = [204, 205, 304].includes(res.status) ? null : res.buffer
          return new Response(body, { status: res.status, headers: res.headers })
        },
      },
    )
    this.messages = new Map() // `${repo}/${rkey}` -> message
    this.reactions = new Map() // `${repo}/${rkey}` -> { author, rkey, subject, emoji, seq }
    this.version = 0
    this.lastSync = 0
    this.lastSweep = 0
    this.lastUsed = Date.now()
    this.syncing = null
    this.error = null
    this.seq = 0 // arrival counter, for trimming
    this.tooManyWriters = false
  }

  async credential(renew = false) {
    if (!renew && this.cred && !this.cred.needsRenewal) return this.cred
    if (!this.credentialPending) {
      this.cred = null
      this.credentialPending = this.mintCredential().finally(() => { this.credentialPending = null })
    }
    return this.credentialPending
  }

  async mintCredential() {
    const dt = await asUser(this.session, 'com.atproto.space.getDelegationToken', {
      query: { space: this.space.uri },
    })
    const keypair = await P256Keypair.create()
    const host = await pdsFor(this.space.authority)
    const { body } = await hostCall(host, 'com.atproto.space.authorizeSpaceSync', {
      body: { space: this.space.uri, credentialKey: keypair.did(), delegationToken: dt.token },
    })
    this.cred = SpaceCredential.parse(body.credential, keypair, { spaceRev: body.spaceRev })
    this.cred.issuedAt = Date.now()
    return this.cred
  }

  async signed(audience) {
    const c = await this.credential()
    return c.headers(audience)
  }

  // Page through listWriters from the cursor. Returns repos with new writes.
  async pollWriters() {
    const host = await pdsFor(this.space.authority)
    const dirty = new Set()
    for (let page = 0; page < 20; page++) {
      const { body } = await hostCall(host, 'com.atproto.space.listWriters', {
        query: { space: this.space.uri, cursor: this.cursor },
        headers: await this.signed(this.space.authority),
      })
      const repos = body.repos ?? []
      for (const w of repos) {
        const did = w.repo ?? w.did
        if (!did) continue
        if (String(w.$type ?? '').endsWith('repoRemoved')) {
          // Removal is enforced here: stop reading the repo and hide its
          // messages. The PDS would still serve them.
          if (this.writers.delete(did) || this.repos.has(did)) this.dropRepo(did)
          // If the viewer was removed, drop the credential so the next call
          // has to re-authorize (and fails).
          if (did === this.session.did) await this.reader.authorize({ renew: true })
          continue
        }
        if (!this.writers.has(did) && this.writers.size >= MAX_WRITERS) {
          this.tooManyWriters = true
          continue
        }
        this.writers.add(did)
        dirty.add(did)
      }
      if (body.cursor) this.cursor = body.cursor
      if (repos.length === 0 || !body.cursor) break
    }
    return dirty
  }

  dropRepo(did) {
    this.trackedRecords -= this.repos.get(did)?.cids.size ?? 0
    this.repos.delete(did)
    for (const k of [...this.messages.keys()]) {
      if (k.startsWith(`${did}/`)) this.messages.delete(k)
    }
    for (const k of [...this.reactions.keys()]) {
      if (k.startsWith(`${did}/`)) this.reactions.delete(k)
    }
    this.version++
  }

  applyOps(repo, ops) {
    let changed = false
    for (const op of ops) {
      if (op.collection === config.reactionCollection) {
        changed = this.applyReaction(repo, op.rkey, op.cid == null ? null : op.value) || changed
        continue
      }
      if (op.collection !== config.messageCollection) continue
      const key = `${repo}/${op.rkey}`
      if (op.cid == null) {
        changed = this.messages.delete(key) || changed
        continue
      }
      const m = messageFromRecord(op.value)
      if (!m) {
        changed = this.messages.delete(key) || changed
        continue
      }
      // createdAt is author-supplied. Clamp future dates to the time seen,
      // so a writer cannot pin messages to the end of the list.
      const seenAt = new Date().toISOString()
      const createdAt = !m.createdAt || Date.parse(m.createdAt) > Date.now() + FUTURE_SLACK_MS ? seenAt : m.createdAt
      this.messages.set(key, {
        seq: this.seq++,
        uri: messageUri(this.space, repo, op.rkey),
        author: repo,
        rkey: op.rkey,
        text: m.text,
        attachment: m.attachment,
        replyTo: parseMessageRef(this.space, op.value.replyTo) ? op.value.replyTo : null,
        editedAt: cleanDate(op.value.editedAt),
        createdAt,
      })
      changed = true
    }
    if (this.messages.size > config.maxMessagesPerView) {
      // Trim in arrival order, not createdAt order, so back- or
      // forward-dated records cannot push out messages that arrived later.
      const sorted = [...this.messages.entries()].sort((a, b) => a[1].seq - b[1].seq)
      for (const [k] of sorted.slice(0, this.messages.size - config.maxMessagesPerView)) this.messages.delete(k)
    }
    if (changed) this.version++
  }

  // Add (value) or remove (null) one reaction record. Returns whether the
  // view changed. Also used right after the viewer's own write, so the
  // change shows before the next sync.
  applyReaction(repo, rkey, value) {
    const key = `${repo}/${rkey}`
    if (value === null) return this.reactions.delete(key)
    const r = reactionFromRecord(value, this.space)
    if (!r) return this.reactions.delete(key)
    this.reactions.set(key, { author: repo, rkey, subject: r.subject, emoji: r.emoji, seq: this.seq++ })
    if (this.reactions.size > config.maxReactionsPerView) {
      const sorted = [...this.reactions.entries()].sort((a, b) => a[1].seq - b[1].seq)
      for (const [k] of sorted.slice(0, this.reactions.size - config.maxReactionsPerView)) this.reactions.delete(k)
    }
    return true
  }

  // Reactions on the messages shown, by message URI:
  // Map(uri -> [{ emoji, authors: [did] }]) in palette order. Each author
  // counts once per emoji per message.
  reactionSummary() {
    const shown = new Set([...this.messages.values()].map((m) => m.uri))
    const by = new Map()
    for (const r of this.reactions.values()) {
      if (!shown.has(r.subject) || !this.writers.has(r.author)) continue
      if (!by.has(r.subject)) by.set(r.subject, new Map())
      const e = by.get(r.subject)
      if (!e.has(r.emoji)) e.set(r.emoji, new Set())
      e.get(r.emoji).add(r.author)
    }
    const out = new Map()
    for (const [uri, e] of by) {
      out.set(uri, REACTION_EMOJI.filter((x) => e.has(x)).map((x) => ({ emoji: x, authors: [...e.get(x)] })))
    }
    return out
  }

  // The rkeys of this author's reaction records for one message and emoji.
  ownReactions(did, subject, emoji) {
    return [...this.reactions.values()]
      .filter((r) => r.author === did && r.subject === subject && r.emoji === emoji)
      .map((r) => r.rkey)
  }

  async readRepo(repo) {
    const previous = this.repos.get(repo)
    const pulled = await this.reader.pullRepo({
      repo,
      head: previous?.head,
      lookup: (collection, rkey) => previous?.cids.get(`${collection}/${rkey}`),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((err) => {
      if (['RepoTakendown', 'RepoSuspended', 'RepoDeactivated'].includes(err.error)) return { type: 'empty' }
      throw err
    })
    if (!this.writers.has(repo)) return
    if (pulled.type === 'empty') {
      this.dropRepo(repo)
      return
    }
    const snapshot = pulled.type === 'snapshot'
    const records = snapshot ? pulled.records : pulled.changes
    const cids = snapshot ? new Map() : new Map(previous.cids)
    for (const { collection, rkey, cid } of records) {
      const key = `${collection}/${rkey}`
      if (cid === null) cids.delete(key)
      else cids.set(key, cid)
    }
    const count = this.trackedRecords - (previous?.cids.size ?? 0) + cids.size
    if (count > MAX_TRACKED_RECORDS) throw new Error('Space exceeds the verified record limit')
    if (snapshot) this.dropRepo(repo)
    this.applyOps(repo, records.map(({ record, ...op }) => ({ ...op, value: record })))
    this.repos.set(repo, { head: pulled.head, cids })
    this.trackedRecords = count
  }

  async syncNow() {
    const now = Date.now()
    const sweep = now - this.lastSweep >= config.fullSweepSeconds * 1000
    // An existing credential keeps working after the viewer is removed
    // (until it expires, about 10 minutes). Re-authorizing on each sweep
    // bounds how long a removed member can keep reading through Waystation.
    if (sweep) await this.reader.authorize({ renew: true })
    const dirty = await this.pollWriters()
    if (sweep) this.lastSweep = now
    const repos = sweep ? [...this.writers] : [...dirty].filter((d) => this.writers.has(d))
    // Read at most READ_CONCURRENCY repos at a time.
    const failed = []
    for (let i = 0; i < repos.length; i += READ_CONCURRENCY) {
      const batch = await Promise.allSettled(repos.slice(i, i + READ_CONCURRENCY).map((r) => this.readRepo(r)))
      for (const r of batch) if (r.status === 'rejected') failed.push(r.reason)
    }
    this.error = failed.length ? failed[0].message : null
    this.lastSync = Date.now()
  }

  // Sync unless one ran within minSyncSeconds; concurrent callers share one.
  async sync() {
    this.lastUsed = Date.now()
    if (Date.now() - this.lastSync < config.minSyncSeconds * 1000) return
    if (!this.syncing) {
      this.syncing = this.syncNow().finally(() => { this.syncing = null })
    }
    await this.syncing
  }

  list() {
    return [...this.messages.values()].sort(compareMessages)
  }

  // The file with this CID (an attachment or its thumbnail) on a message by
  // this author that the view currently shows, as { mime, size, name, thumb },
  // or null. Serving only these keeps file access tied to what the viewer
  // can read in this space.
  findFile(repo, cid) {
    for (const m of this.messages.values()) {
      const a = m.author === repo ? m.attachment : null
      if (!a) continue
      if (a.cid === cid) return { mime: a.mime, size: a.size, name: a.name, thumb: false }
      if (a.thumb?.cid === cid) return { mime: a.thumb.mime, size: a.thumb.size, name: a.name, thumb: true }
    }
    return null
  }

  // Download a blob from the author's repo host with this view's credential.
  async fetchBlob(repo, cid, maxBytes) {
    const doc = await resolveDid(repo)
    if (!doc.pds) throw new Error(`${repo} has no PDS endpoint`)
    checkUrl(doc.pds)
    const method = 'com.atproto.space.getBlob'
    const res = await safeFetch(`${doc.pds}/xrpc/${method}${qs({ space: this.space.uri, repo, cid })}`, {
      headers: await this.signed(repo),
      timeoutMs: 60000,
      maxBytes,
      binary: true,
    })
    if (!res.ok) await parse(method, res) // throws XrpcError
    return res.buffer
  }
}

// ---------- user-side operations ----------

// attachment: { blob, name, thumb?, width?, height? } where blob and thumb
// are refs returned by uploadBlob.
export async function postMessage(session, space, text, attachment = null, replyTo = null) {
  const record = { $type: config.messageCollection, text, createdAt: new Date().toISOString() }
  if (replyTo) record.replyTo = replyTo
  if (attachment) {
    record.attachment = { file: attachment.blob, name: attachment.name }
    if (attachment.thumb) record.attachment.thumb = attachment.thumb
    if (attachment.width && attachment.height) {
      record.attachment.width = attachment.width
      record.attachment.height = attachment.height
    }
  }
  return asUser(session, 'com.atproto.space.createRecord', {
    body: { space: space.uri, repo: session.did, collection: config.messageCollection, record },
  })
}

export async function editMessage(session, space, rkey, text) {
  const ref = { space: space.uri, repo: session.did, collection: config.messageCollection, rkey }
  const { value } = await asUser(session, 'com.atproto.space.getRecord', { query: ref })
  if (value?.$type !== config.messageCollection) throw new XrpcError('com.atproto.space.getRecord', 404, { error: 'RecordNotFound' })
  if (!text && !attachmentFromRecord(value.attachment)) return false
  await asUser(session, 'com.atproto.space.putRecord', {
    body: { ...ref, record: { ...value, text, editedAt: new Date().toISOString() } },
  })
  return true
}

export async function deleteMessage(session, space, rkey) {
  await asUser(session, 'com.atproto.space.deleteRecord', {
    body: { space: space.uri, repo: session.did, collection: config.messageCollection, rkey },
  })
}

// Write a reaction record into the user's own repo. Returns its rkey and value.
export async function addReaction(session, space, subject, emoji) {
  const value = { $type: config.reactionCollection, subject, emoji, createdAt: new Date().toISOString() }
  const out = await asUser(session, 'com.atproto.space.createRecord', {
    body: { space: space.uri, repo: session.did, collection: config.reactionCollection, record: value },
  })
  return { rkey: String(out.uri ?? '').split('/').pop(), value }
}

export async function deleteReaction(session, space, rkey) {
  await asUser(session, 'com.atproto.space.deleteRecord', {
    body: { space: space.uri, repo: session.did, collection: config.reactionCollection, rkey },
  })
}

// Upload a file to the user's own repo host. The file stays unattached (and
// is eventually discarded by the host) until a record refers to it.
export async function uploadBlob(session, bytes, mime) {
  const method = 'com.atproto.repo.uploadBlob'
  const res = await session.fetchHandler(`/xrpc/${method}`, {
    method: 'POST',
    headers: { 'content-type': mime },
    body: bytes,
  })
  const { body } = await parse(method, res)
  if (!body.blob?.ref?.$link) throw new XrpcError(method, 502, { error: 'BadResponse' })
  return body.blob
}

export async function createSpace(session) {
  const body = await asUser(session, 'com.atproto.space.createSpace', {
    body: {
      spaceType: config.spaceType,
      policy: { $type: 'com.atproto.memberspace.policy', publicRead: false },
    },
  })
  return body.space
}

export async function listMembers(session, space) {
  const body = await asUser(session, 'com.atproto.memberspace.listMembers', { query: { space: space.uri } })
  return body.members ?? []
}

export async function deleteSpace(session, space) {
  await asUser(session, 'com.atproto.space.deleteSpace', { body: { space: space.uri } })
}

export async function addMember(session, space, did) {
  await asUser(session, 'com.atproto.memberspace.putMembers', {
    body: { space: space.uri, members: [{ did, read: true, write: true }] },
  })
}

export async function removeMember(session, space, did) {
  await asUser(session, 'com.atproto.memberspace.removeMembers', {
    body: { space: space.uri, dids: [did] },
  })
}
