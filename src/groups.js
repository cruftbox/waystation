// Read a group's published participation records using the viewer's own access.
import { isValidRecordKey } from '@atproto/syntax'
import { config } from './config.js'
import { parseSpaceUri, SpaceView } from './spaces.js'

const MAX_ROOM_CHECKS = 24
const ROOM_CHECK_BATCH = 4
const denied = (err) => ['SpaceNotFound', 'SpaceDeleted', 'NotAMember', 'Forbidden', 'AppNotAuthorized'].includes(err.error)
  || err.status === 403
const missingRecord = (err) => ['RecordNotFound', 'RepoNotFound'].includes(err.error)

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
