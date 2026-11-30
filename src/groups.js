// Read a group's published participation records using the viewer's own access.
import { AtUri, isSpaceAtUriString, isValidRecordKey } from '@atproto/syntax'
import { config } from './config.js'
import { pdsFor } from './identity.js'
import { asUser, hostCall, parseSpaceUri, SpaceView } from './spaces.js'

const MAX_ROOM_CHECKS = 24
const ROOM_CHECK_BATCH = 4
const denied = (err) => ['SpaceNotFound', 'SpaceDeleted', 'NotAMember', 'Forbidden', 'AppNotAuthorized'].includes(err.error)
  || err.status === 403
const missingRecord = (err) => ['RecordNotFound', 'RepoNotFound'].includes(err.error)

export function validGroupInvite(invite, groupDid, memberDid) {
  if (!isSpaceAtUriString(invite)) return false
  const ref = new AtUri(invite)
  return ref.spaceDid === memberDid && ref.spaceType === 'org.atgrp.inbox'
    && ref.skey === 'self' && ref.authorDid === groupDid
    && ref.collection === 'org.atgrp.invite' && Boolean(ref.rkey)
    && ref.toString() === invite && !ref.search && !ref.hash
}

export async function changeGroupMembership(session, did, action, invite, {
  userCall = asUser, remoteCall = hostCall, resolveHost = pdsFor,
} = {}) {
  const space = `at:space/${did}/org.atgrp.members/self`
  const collection = 'org.atgrp.confirmation'
  const ref = { space, repo: session.did, collection, rkey: 'self' }
  if (action === 'confirm') {
    try {
      await userCall(session, 'com.atproto.space.createRecord', {
        body: { ...ref, record: { $type: collection, createdAt: new Date().toISOString() } },
      })
    } catch (err) {
      if (err.error !== 'RecordAlreadyExists') throw err
    }
    return { status: 'confirmed' }
  }
  const method = action === 'join' ? 'org.atgrp.requestJoin' : 'org.atgrp.leaveGroup'
  const host = await resolveHost(did)
  const { token } = await userCall(session, 'com.atproto.server.getServiceAuth', { query: { aud: did, lxm: method } })
  if (typeof token !== 'string' || !token) throw new Error('Missing group service authorization')
  const { body } = await remoteCall(host, method, {
    headers: { authorization: `Bearer ${token}` },
    body: { group: did, ...(invite ? { invite } : {}) },
  })
  if (action === 'join') return { status: body.status }
  try {
    await userCall(session, 'com.atproto.space.deleteRecord', { body: ref })
  } catch (err) {
    if (!missingRecord(err)) return { status: 'left', confirmationCleanupPending: true }
  }
  return { status: 'left' }
}

export async function readGroup(session, did, openView = (space) => new SpaceView({ session, space })) {
  const groupSpace = (type) => openView(parseSpaceUri(`at:space/${did}/org.atgrp.${type}/self`))
  const meta = groupSpace('meta')
  const members = groupSpace('members')
  const signal = AbortSignal.timeout(15000)
  const getRecord = async (view, collection, rkey, repo) => {
    try {
      const { body } = await view.reader.getRecord(collection, rkey, { repo, signal })
      return body.value?.$type === collection ? body.value : null
    } catch (err) {
      if (missingRecord(err)) return null
      throw err
    }
  }

  const about = await getRecord(meta, 'org.atgrp.about', 'self', did).catch((err) => {
    if (denied(err)) return null
    throw err
  })
  const group = {
    did,
    name: typeof about?.displayName === 'string' ? about.displayName.slice(0, 640) : did,
    membership: 'unknown',
    roles: [],
    rooms: [],
    limited: false,
  }
  const index = await members.reader.pullRepo({ repo: did, signal }).catch((err) => {
    if (denied(err)) return null
    throw err
  })
  if (!index) return group
  const records = index.type === 'snapshot' ? index.records : []
  const membership = records.find(({ collection, rkey, record }) =>
    collection === 'org.atgrp.membership' && rkey === session.did && record?.$type === collection)?.record
  const confirmation = membership && await getRecord(members, 'org.atgrp.confirmation', 'self', session.did)
  group.membership = confirmation ? 'confirmed' : membership ? 'unconfirmed' : 'not-listed'
  group.roles = Array.isArray(membership?.roles) ? membership.roles.slice(0, 100).filter(isValidRecordKey) : []

  const candidates = new Map()
  for (const { collection, record } of records) {
    if (collection !== 'org.atgrp.space' || record?.$type !== collection) continue
    const space = parseSpaceUri(record.space)
    if (space?.authority === did && space.spaceType === config.spaceType) candidates.set(space.uri, space)
  }
  group.limited = candidates.size > MAX_ROOM_CHECKS
  const rooms = [...candidates.values()].slice(0, MAX_ROOM_CHECKS)
  for (let i = 0; i < rooms.length; i += ROOM_CHECK_BATCH) {
    if (signal.aborted) {
      group.limited = true
      break
    }
    const accessible = await Promise.all(rooms.slice(i, i + ROOM_CHECK_BATCH).map(async (space) => {
      try {
        await openView(space).credential()
        return { uri: space.uri, name: space.skey }
      } catch (err) {
        if (!denied(err)) group.limited = true
        return null
      }
    }))
    group.rooms.push(...accessible.filter(Boolean))
  }
  return group
}
