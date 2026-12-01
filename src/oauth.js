// atproto OAuth client. Sessions (refresh tokens, DPoP keys) are stored
// encrypted in SQLite. Two scopes: members read and post; owners also
// create spaces and manage members.

import { NodeOAuthClient, buildAtprotoLoopbackClientMetadata } from '@atproto/oauth-client-node'
import { requestLocalLock } from '@atproto/oauth-client'
import { config, isLoopback } from './config.js'
import { kvStore } from './db.js'
import { FILE_TYPES } from './files.js'

// Two scope tokens: chat (read and post messages) and manage (create spaces,
// add and remove members). Members request only chat; hosts request both.
// The client metadata declares both, since a request must be a subset.
// Both also request upload permission for the attachment types.
const groupReads = ['org.atgrp.meta', 'org.atgrp.members']
  .map((type) => `space:${type}?authority=*&skey=self&action=read`)
const groupActions = [
  'space:org.atgrp.members?authority=*&skey=self&collection=org.atgrp.confirmation&action=create&action=delete',
  'rpc:org.atgrp.requestJoin?aud=*',
  'rpc:org.atgrp.leaveGroup?aud=*',
]

export function scopes({ groups = false, groupMembership = false } = {}) {
  const chat = `space:${config.spaceType}?authority=*&collection=${config.messageCollection}&collection=${config.reactionCollection}`
  const manage = `space:${config.spaceType}?authority=*&manage=create&manage=update&manage=delete`
  const upload = `blob?${[...FILE_TYPES].sort().map((t) => `accept=${t}`).join('&')}`
  const member = [
    'atproto', chat, upload,
    ...(groups || groupMembership ? groupReads : []),
    ...(groupMembership ? groupActions : []),
  ].join(' ')
  return { member, owner: `${member} ${manage}` }
}

export function canReadGroups(granted) {
  return hasScopes(granted, groupReads)
}

export function canManageGroupMembership(granted) {
  return hasScopes(granted, groupActions)
}

export function canDeleteSpace(granted) {
  return hasScopes(granted, [`space:${config.spaceType}?manage=delete`])
}

function hasScopes(granted, expected) {
  const tokens = String(granted ?? '').split(/\s+/)
  return expected.every((scope) => {
    const [resource, query] = scope.split('?')
    return tokens.some((token) => {
      const [name, params] = token.split('?')
      if (name !== resource) return false
      const actual = new URLSearchParams(params)
      return [...new URLSearchParams(query)].every(([key, value]) => actual.getAll(key).includes(value))
    })
  })
}

// Whether a granted scope string includes upload permission for every
// attachment type.
export function canUpload(granted) {
  const blob = String(granted ?? '').split(' ').find((s) => s === 'blob' || s.startsWith('blob:') || s.startsWith('blob?'))
  if (!blob) return false
  if (blob === 'blob:*/*') return true
  return FILE_TYPES.every((t) => blob.includes(t))
}

// Whether a granted scope string allows writing reactions.
export function canReact(granted) {
  return String(granted ?? '').split(' ').some((s) => s.startsWith(`space:${config.spaceType}?`)
    && s.split(/[?&]/).includes(`collection=${config.reactionCollection}`))
}

export const callbackPath = '/oauth/callback'

export function clientMetadata() {
  const { owner } = scopes({ groupMembership: true })
  if (isLoopback) {
    // Development only: the authorization server accepts loopback clients
    // without hosted metadata.
    return buildAtprotoLoopbackClientMetadata({
      scope: owner,
      redirect_uris: [`${config.publicUrl}${callbackPath}`],
    })
  }
  return {
    client_id: `${config.publicUrl}/client-metadata.json`,
    client_name: 'Waystation',
    client_uri: config.publicUrl,
    redirect_uris: [`${config.publicUrl}${callbackPath}`],
    scope: owner,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    application_type: 'web',
    token_endpoint_auth_method: 'none',
    dpop_bound_access_tokens: true,
  }
}

export function makeOAuthClient(db, cipher) {
  return new NodeOAuthClient({
    clientMetadata: clientMetadata(),
    stateStore: kvStore(db, 'oauth_state', 15 * 60 * 1000, cipher),
    sessionStore: kvStore(db, 'oauth_session', null, cipher),
    requestLock: requestLocalLock,
  })
}
