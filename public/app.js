// Waystation browser client. Talks only to the Waystation server. All text from
// the network is inserted with textContent, never as HTML.

const $ = (id) => document.getElementById(id)
const POLL_MS = 3000
const GROUP_MS = 5 * 60 * 1000

let me = null
let current = null // { uri, name, isOwner, version }
const unreadSpaces = new Set()
let listedSpaces = []
let activityIndex = 0
let checkingActivity = false
let editingMessage = null
let pollTimer = null
let openedGroup = null

function flash(text) {
  const el = $('flash')
  el.textContent = text ?? ''
  el.hidden = !text
}

// Notes about sending, attaching and reacting, shown under the composer
// where the eye already is.
function note(text) {
  $('post-note').textContent = text ?? ''
  $('post-note').classList.toggle('warn', !!text)
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (method !== 'GET' && me?.csrf) headers['x-csrf-token'] = me.csrf
  const res = await fetch(path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin',
  })
  let data = {}
  try { data = await res.json() } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401) showSignedOut()
    const err = new Error(data.message || data.error || `HTTP ${res.status}`)
    err.code = data.error
    throw err
  }
  return data
}

function el(tag, text, cls) {
  const e = document.createElement(tag)
  if (text !== undefined && text !== null) e.textContent = text
  if (cls) e.className = cls
  return e
}

function shortTime(iso) {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// ---------- signed out ----------

function showSignedOut() {
  me = null
  closeSpace()
  unreadSpaces.clear()
  listedSpaces = []
  $('group-rooms').replaceChildren()
  $('group-status').textContent = ''
  $('group-did').value = ''
  openedGroup = null
  $('group-membership-form').hidden = true
  $('group-invite').value = ''
  $('group-action-status').textContent = ''
  $('signed-in').hidden = true
  $('who').hidden = true
  $('signed-out').hidden = false
}

$('login-form').addEventListener('submit', (ev) => {
  ev.preventDefault()
  const handle = $('handle').value.trim().replace(/^@/, '')
  if (!handle) return
  const p = new URLSearchParams({ handle })
  if ($('owner').checked) p.set('owner', '1')
  if ($('groups-access').checked) p.set('groups', '1')
  if ($('group-membership-access').checked) p.set('groupMembership', '1')
  // A plain navigation, so the redirect to the sign-in server is allowed.
  window.location.href = `/oauth/login?${p}`
})

// ---------- signed in ----------

async function showSignedIn() {
  $('signed-out').hidden = true
  $('signed-in').hidden = false
  $('who').hidden = false
  $('who-handle').textContent = me.handle
  $('create-form').hidden = !me.host
  $('host-hint').hidden = me.host
  $('group-form').hidden = !me.canReadGroups
  $('group-hint').hidden = me.canReadGroups
  await loadSpaces()
}

$('logout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST', body: {} }) } catch { /* ignore */ }
  showSignedOut()
})

function spaceItem(s, sub) {
  const li = el('li')
  const name = s.name || 'Unnamed space'
  const b = el('button', s.openJoin ? `${name} (public)` : name, 'space')
  b.type = 'button'
  b.dataset.uri = s.uri
  const marker = el('span', ' · Unread', 'unread-marker')
  marker.hidden = !unreadSpaces.has(s.uri)
  b.append(marker)
  b.addEventListener('click', () => openSpace(s.uri, s.name))
  li.append(b)
  if (sub) li.append(el('span', sub, 'small'))
  if (current?.uri === s.uri) b.classList.add('active')
  return li
}

async function loadSpaces() {
  const data = await api('/api/spaces')
  listedSpaces = [...data.owned, ...data.member, ...data.opened].map((space) => space.uri)
  for (const uri of unreadSpaces) if (!listedSpaces.includes(uri)) unreadSpaces.delete(uri)
  const owned = $('owned')
  owned.replaceChildren(...data.owned.map((s) => spaceItem(s)))
  if (!data.owned.length) owned.append(el('li', 'None', 'small'))
  const member = $('member')
  member.replaceChildren(...data.member.map((s) => spaceItem(s, `hosted by ${s.owner}`)))
  if (!data.member.length) member.append(el('li', 'None', 'small'))
  const opened = $('opened')
  opened.replaceChildren(...data.opened.map((s) => spaceItem(s)))
  if (!data.opened.length) opened.append(el('li', 'None', 'small'))
  return data
}

function setUnread(uri, unread) {
  if (unread) unreadSpaces.add(uri)
  else unreadSpaces.delete(uri)
  for (const button of document.querySelectorAll('#sidebar button.space')) {
    if (button.dataset.uri === uri) button.querySelector('.unread-marker').hidden = !unread
  }
}

setInterval(async () => {
  if (!me?.signedIn || document.hidden || checkingActivity || !listedSpaces.length) return
  const uri = listedSpaces[activityIndex++ % listedSpaces.length]
  if (uri === current?.uri) return
  const viewer = me
  checkingActivity = true
  try {
    const data = await api(`/api/space?${new URLSearchParams({ uri, activity: '1' })}`)
    if (viewer === me && current?.uri !== uri) setUnread(uri, data.unread)
  } catch {
    setUnread(uri, false)
  } finally {
    checkingActivity = false
  }
}, 8000)

$('group-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const viewer = me
  const did = $('group-did').value.trim()
  const status = $('group-status')
  const rooms = $('group-rooms')
  const submit = ev.currentTarget.querySelector('button')
  submit.disabled = true
  openedGroup = null
  $('group-membership-form').hidden = true
  $('group-invite').value = ''
  $('group-action-status').textContent = ''
  rooms.replaceChildren()
  status.textContent = 'Opening group…'
  try {
    const group = await api(`/api/group?${new URLSearchParams({ did })}`)
    if (me !== viewer) return
    openedGroup = group
    $('group-membership-form').hidden = !me.canManageGroupMembership
    const membership = {
      confirmed: 'Membership confirmed',
      unconfirmed: 'Membership awaiting confirmation',
      'not-listed': 'Membership not listed',
      unknown: 'Membership information unavailable',
    }
    status.textContent = [
      group.name,
      membership[group.membership],
      group.roles.length ? `Roles: ${group.roles.join(', ')}` : '',
      group.rooms.length ? '' : 'No accessible Waystation rooms found',
      group.limited ? 'Some rooms could not be checked' : '',
    ].filter(Boolean).join(' · ')
    rooms.replaceChildren(...group.rooms.map((room) => {
      const item = el('li')
      const button = el('button', room.name, 'space')
      button.type = 'button'
      button.dataset.uri = room.uri
      button.addEventListener('click', () => openInvite(room.uri, room.name))
      item.append(button)
      return item
    }))
  } catch (err) {
    if (me === viewer) status.textContent = err.message
  } finally {
    submit.disabled = false
  }
})

$('group-membership-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const group = openedGroup
  const viewer = me
  if (!group || !ev.submitter) return
  const action = ev.submitter.value
  const invite = action === 'join' ? $('group-invite').value.trim() : ''
  const status = $('group-action-status')
  const form = ev.currentTarget
  const buttons = [...form.querySelectorAll('button')]
  buttons.forEach((button) => { button.disabled = true })
  status.textContent = 'Contacting the group host…'
  try {
    const result = await api('/api/group/membership', { method: 'POST', body: { did: group.did, action, invite } })
    if (me !== viewer || openedGroup !== group) return
    status.textContent = {
      pending: 'Join request sent',
      admitted: 'Admitted. Confirm your membership to finish joining.',
      confirmed: 'Membership confirmed. Reopen the group to refresh its rooms.',
      left: 'You left the group.',
    }[result.status] ?? 'The host returned an unknown membership status.'
    if (result.confirmationCleanupPending) status.textContent += ' The host did not confirm cleanup of your confirmation record.'
    if (result.status === 'left') {
      $('group-rooms').replaceChildren()
      $('group-status').textContent = group.name
      if (current?.uri.startsWith(`at:space/${group.did}/`)) {
        stopPolling()
        current = null
        $('chat').hidden = true
        $('active').hidden = true
        $('empty').hidden = false
      }
    }
  } catch (err) {
    if (me === viewer && openedGroup === group) status.textContent = err.message
  } finally {
    buttons.forEach((button) => { button.disabled = false })
  }
})

$('create-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  flash()
  try {
    const s = await api('/api/spaces', {
      method: 'POST',
      body: { name: $('create-name').value, visibility: $('create-visibility').value },
    })
    $('create-form').reset()
    await loadSpaces()
    await openSpace(s.uri, s.name)
  } catch (err) { flash(err.message) }
})

$('open-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  flash()
  await openInvite($('open-invite').value)
  $('open-invite').value = ''
})

async function openInvite(invite, name) {
  try {
    const s = await api('/api/spaces/open', { method: 'POST', body: { invite, name } })
    if (s.joinRequired) {
      const dialog = $('join-space-dialog')
      if (dialog.open) return
      $('join-space-title').textContent = `Join “${s.name}”?`
      dialog.returnValue = ''
      dialog.addEventListener('close', async () => {
        if (dialog.returnValue !== 'join') return
        try {
          const joined = await api('/api/spaces/join', { method: 'POST', body: { uri: s.uri } })
          await loadSpaces()
          await openSpace(joined.uri, joined.name)
        } catch (err) { flash(err.message) }
      }, { once: true })
      dialog.showModal()
      return
    }
    await loadSpaces()
    await openSpace(s.uri, s.name)
  } catch (err) { flash(err.message) }
}

// ---------- chat ----------

async function openSpace(uri, name) {
  flash()
  stopPolling()
  current = { uri, name, version: -1, isOwner: false, messages: [], reply: null }
  $('search-messages').value = ''
  $('reply-draft').hidden = true
  fileNodes.clear()
  $('empty').hidden = true
  $('chat').hidden = false
  $('active').hidden = false
  $('active-list').replaceChildren()
  $('active-head').textContent = 'Active'
  $('chat-name').textContent = name || 'Space'
  $('messages').replaceChildren(el('li', 'Loading…', 'small empty-state'))
  note()
  $('members').hidden = true
  $('members-toggle').hidden = true
  $('leave-space').hidden = true
  $('rename-space').hidden = true
  $('invite-link').value = ''
  $('chat-warning').hidden = true
  for (const b of document.querySelectorAll('#sidebar button.space')) b.classList.remove('active')
  await poll()
  await loadSpaces().catch(() => {})
}

async function poll() {
  if (!current) return
  const space = current
  const { uri } = space
  try {
    const data = await api(`/api/space?${new URLSearchParams({ uri, v: String(current.version) })}`)
    if (current !== space) return
    current.isOwner = data.isOwner
    $('members-toggle').hidden = !data.isOwner
    $('leave-space').hidden = !data.canLeave
    $('rename-space').hidden = !data.canRename
    if (data.name) {
      space.name = data.name
      $('chat-name').textContent = data.name
    }
    setUnread(uri, data.unread)
    $('chat-warning').textContent = data.warning ?? ''
    $('chat-warning').hidden = !data.warning
    if (!data.unchanged) {
      const first = space.version === -1
      current.version = data.version
      space.messages = data.messages
      if (first) space.dividerAfter = data.readThrough
      renderMessages(space.messages, first)
      renderActive(data.active ?? [])
    }
    void markRoomRead()
  } catch (err) {
    if (current !== space) return
    flash(err.message)
    if (err.code === 'NoAccess') {
      closeSpace()
      loadSpaces().catch(() => {})
      return
    }
  }
  schedulePoll()
}

function closeSpace() {
  stopPolling()
  current = null
  $('reply-draft').hidden = true
  $('chat').hidden = true
  $('active').hidden = true
  $('empty').hidden = false
}

async function markRoomRead() {
  const space = current
  const latest = space?.messages.at(-1)
  const list = $('messages')
  if (!latest || document.hidden || $('search-messages').value.trim() || space.readPending
    || space.markedThrough === latest.position || list.scrollHeight - list.scrollTop - list.clientHeight >= 40) return
  space.readPending = true
  try {
    await api('/api/space/read', { method: 'POST', body: { uri: space.uri, message: latest.uri } })
    space.markedThrough = latest.position
    if (space === current && space.messages.at(-1)?.position === latest.position) setUnread(space.uri, false)
  } catch {
    // Retry on the next poll or scroll.
  } finally {
    space.readPending = false
  }
}

$('messages').addEventListener('scroll', markRoomRead, { passive: true })
$('search-messages').addEventListener('input', () => {
  if (current) renderMessages(current.messages)
})

function schedulePoll() {
  stopPolling()
  pollTimer = setTimeout(() => {
    if (document.hidden) schedulePoll()
    else poll()
  }, POLL_MS)
}

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && current) poll()
})

// Members who have written in this space (posted or reacted), from the
// server's writer list.
function renderActive(active) {
  $('active-head').textContent = `Active (${active.length})`
  $('active-list').replaceChildren(...active.map((a) => {
    const li = el('li', undefined, a.me ? 'me' : undefined)
    li.title = a.handle
    // First label of the handle on its own line, the rest smaller below,
    // so long sandbox handles do not run into the next entry. An
    // unresolved DID is shown whole.
    const dot = a.handle.startsWith('did:') ? -1 : a.handle.indexOf('.')
    const head = el('span', dot > 0 ? a.handle.slice(0, dot) : a.handle, dot > 0 ? 'name' : 'name did')
    li.append(head)
    if (a.me) li.append(el('span', ' (you)', 'you'))
    if (dot > 0) li.append(el('span', a.handle.slice(dot), 'rest'))
    return li
  }))
}

function renderMessageText(text) {
  const body = el('div', undefined, 'text')
  let offset = 0
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    let label = match[0]
    const brackets = [['(', ')'], ['[', ']'], ['{', '}']]
    const excess = new Map(brackets.map(([open, close]) => [
      close, label.split(close).length - label.split(open).length,
    ]))
    while (label) {
      const last = label.at(-1)
      if (/[.,!?;:…]/.test(last)) {
        label = label.slice(0, -1)
      } else if (excess.get(last) > 0) {
        excess.set(last, excess.get(last) - 1)
        label = label.slice(0, -1)
      } else {
        break
      }
    }
    let url
    try { url = new URL(label) } catch { continue }
    const link = el('a', label)
    link.href = url.href
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    body.append(text.slice(offset, match.index), link)
    offset = match.index + label.length
  }
  body.append(text.slice(offset))
  return body
}

function renderMessages(messages, first = false) {
  const list = $('messages')
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40
  const query = $('search-messages').value.trim().toLowerCase()
  const visible = query ? messages.filter((m) => [m.author, m.text, m.file?.name].some((value) =>
    value?.toLowerCase().includes(query))) : messages
  if (!visible.length) {
    list.replaceChildren(el('li', query ? 'No matching messages.' : 'No messages yet.', 'small empty-state'))
    fileNodes.clear()
    return
  }
  const used = new Set()
  const byUri = new Map(messages.map((message) => [message.uri, message]))
  const dividerIndex = query || !current.dividerAfter ? -1 : visible.findIndex((m) => !m.mine && m.position > current.dividerAfter)
  let prev = null
  const items = visible.map((m, i) => {
    // A message from the same author within GROUP_MS of the one before
    // continues that run: no name, and the time shows on hover.
    const cont = i !== dividerIndex && prev && prev.author === m.author
      && Math.abs(Date.parse(m.createdAt) - Date.parse(prev.createdAt)) < GROUP_MS
    prev = m
    const li = el('li', undefined, ['msg', m.mine && 'mine', cont && 'cont'].filter(Boolean).join(' '))
    li.dataset.message = m.uri
    const time = el('time', shortTime(m.createdAt), cont ? 'small cont-time' : 'small')
    time.dateTime = m.createdAt
    if (cont) {
      li.append(time)
    } else {
      const head = el('div', undefined, 'msg-head')
      head.append(el('span', m.author, 'author'), time)
      li.append(head)
    }
    if (m.replyTo) {
      const target = byUri.get(m.replyTo)
      const context = el('div', target ? messageExcerpt(target) : 'Original message unavailable', 'reply-context small')
      li.append(context)
    }
    if (m.text) li.append(renderMessageText(m.text))
    if (m.file) li.append(cachedFileElement(m, used))
    if (m.editedAt) li.append(el('span', 'Edited', 'small'))
    li.append(reactionRow(m))
    li.append(messageActions(m))
    return li
  })
  let divider
  if (dividerIndex >= 0) {
    divider = el('li', 'New messages', 'unread-divider small')
    items.splice(dividerIndex, 0, divider)
  }
  list.replaceChildren(...items)
  for (const k of [...fileNodes.keys()]) if (!used.has(k)) fileNodes.delete(k)
  if (first && divider) list.scrollTop += divider.getBoundingClientRect().top - list.getBoundingClientRect().top
  else if (atBottom || first) list.scrollTop = list.scrollHeight
}

function messageExcerpt(message) {
  const text = message.text || message.file?.name || 'Attachment'
  return `${message.author}: ${[...text].slice(0, 100).join('')}`
}

const messageActionPaths = {
  Reply: 'M12 3.5c-5 0-9 3.4-9 7.7 0 2.3 1.1 4.3 3 5.8l-.8 3.5 4.2-1.9c.8.2 1.7.3 2.6.3 5 0 9-3.4 9-7.7S17 3.5 12 3.5Z',
  Edit: 'M4 20l1.1-4.8L16.8 3.5a1.5 1.5 0 0 1 2.1 0l1.6 1.6a1.5 1.5 0 0 1 0 2.1L8.8 18.9 4 20Zm10.9-14.6 3.7 3.7',
  Delete: 'M4 6.5h16M9 6.5V4h6v2.5M6.3 6.5l.9 13h9.6l.9-13M10 10v6m4-6v6',
}

function messageActions(message) {
  const row = el('div', undefined, 'message-actions')
  const button = (label, action) => {
    const node = el('button', undefined, 'message-action')
    node.type = 'button'
    node.title = label
    node.setAttribute('aria-label', label)
    const ns = 'http://www.w3.org/2000/svg'
    const icon = document.createElementNS(ns, 'svg')
    icon.setAttribute('viewBox', '0 0 24 24')
    icon.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', messageActionPaths[label])
    icon.append(path)
    node.append(icon)
    node.addEventListener('click', action)
    row.append(node)
  }
  button('Reply', () => {
    current.reply = message
    $('reply-draft-label').textContent = `Replying to ${messageExcerpt(message)}`
    $('reply-draft').hidden = false
    $('post-text').focus()
  })
  if (message.mine) {
    button('Edit', () => {
      editingMessage = { space: current, message }
      $('edit-message-text').value = message.text
      $('edit-message-error').textContent = ''
      $('edit-message-dialog').showModal()
      $('edit-message-text').focus()
    })
    button('Delete', async () => {
      const space = current
      if (!confirm('Delete this message?')) return
      try {
        await api('/api/space/message', { method: 'DELETE', body: { uri: space.uri, message: message.uri } })
        if (current === space) await poll()
      } catch (err) { flash(err.message) }
    })
  }
  return row
}

$('cancel-reply').addEventListener('click', () => {
  if (current) current.reply = null
  $('reply-draft').hidden = true
})
$('cancel-edit-message').addEventListener('click', () => $('edit-message-dialog').close())
$('edit-message-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const { space, message } = editingMessage
  const button = $('save-edit-message')
  if (button.disabled) return
  button.disabled = true
  try {
    await api('/api/space/message', {
      method: 'PATCH', body: { uri: space.uri, message: message.uri, text: $('edit-message-text').value },
    })
    $('edit-message-dialog').close()
    if (current === space) await poll()
  } catch (err) {
    $('edit-message-error').textContent = err.message
  } finally {
    button.disabled = false
  }
})

// ---------- reactions ----------

// Chips under a message ("👍 2"), highlighted when one is yours; click to
// add or remove yours. The "+" button opens the palette.
function reactionRow(m) {
  const row = el('div', undefined, 'reactions')
  const mine = new Set()
  for (const r of m.reactions ?? []) {
    if (r.mine) mine.add(r.emoji)
    const b = el('button', `${r.emoji} ${r.count}`, r.mine ? 'react mine' : 'react')
    b.type = 'button'
    b.setAttribute('aria-pressed', String(r.mine))
    const more = r.count - r.by.length
    b.title = r.by.join(', ') + (more > 0 ? ` and ${more} more` : '')
    b.addEventListener('click', () => react(m.uri, r.emoji, !r.mine))
    row.append(b)
  }
  const add = el('button', undefined, 'react-add')
  add.append(reactIcon())
  add.type = 'button'
  add.title = 'Add a reaction'
  add.setAttribute('aria-label', 'Add a reaction')
  add.addEventListener('click', (ev) => {
    ev.stopPropagation()
    openPalette(add, m.uri, mine)
  })
  row.append(add)
  return row
}

// Smiley face with a small plus, drawn in the text color.
function reactIcon() {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '18')
  svg.setAttribute('height', '18')
  svg.setAttribute('aria-hidden', 'true')
  const parts = [
    ['path', { d: 'M20.5 11.2A8.5 8.5 0 1 1 12.8 3.5', fill: 'none' }],
    ['circle', { cx: '8.8', cy: '10', r: '1.1', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '14.2', cy: '10', r: '1.1', fill: 'currentColor', stroke: 'none' }],
    ['path', { d: 'M8 14.2c1 1.5 2.4 2.2 3.9 2.2s2.9-.7 3.9-2.2', fill: 'none' }],
    ['path', { d: 'M19 2v6M16 5h6', fill: 'none' }],
  ]
  for (const [tag, attrs] of parts) {
    const n = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
    svg.append(n)
  }
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.7')
  svg.setAttribute('stroke-linecap', 'round')
  return svg
}

async function react(message, emoji, on) {
  closePalette()
  if (!me?.canReact) return note('Sign out and sign in again to allow reactions.')
  note()
  try {
    await api('/api/space/react', { method: 'POST', body: { uri: current.uri, message, emoji, on } })
    await poll()
  } catch (err) {
    note(err.message)
  }
}

let palette = null
function closePalette() {
  if (palette) palette.remove()
  palette = null
}
function openPalette(anchor, message, mine) {
  const wasOpen = palette?.dataset.message === message
  closePalette()
  if (wasOpen) return
  palette = el('div', undefined, 'palette')
  palette.dataset.message = message
  palette.setAttribute('role', 'menu')
  for (const e of me?.reactions ?? []) {
    const b = el('button', e, mine.has(e) ? 'mine' : undefined)
    b.type = 'button'
    b.setAttribute('role', 'menuitem')
    b.addEventListener('click', () => react(message, e, !mine.has(e)))
    palette.append(b)
  }
  document.body.append(palette)
  const r = anchor.getBoundingClientRect()
  const w = palette.offsetWidth
  const left = Math.max(8, Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - w - 8))
  palette.style.left = `${left}px`
  palette.style.top = `${r.bottom + window.scrollY + 4}px`
  palette.querySelector('button')?.focus()
}
document.addEventListener('click', (ev) => {
  if (palette && !palette.contains(ev.target)) closePalette()
})
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') closePalette()
})

function fmtSize(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// Largest size an image is shown at in the chat (matches style.css).
const SHOW_W = 360
const SHOW_H = 280

// Images inline, from the thumbnail when there is one (click opens the full
// file); PDFs as a download link. URLs and names come from the Waystation
// server; names are set as text only.
function fileElement(f) {
  const box = el('div', undefined, 'msg-file')
  if (f.kind === 'image') {
    const a = el('a')
    a.href = f.url
    a.target = '_blank'
    a.rel = 'noopener'
    const img = el('img')
    img.src = f.thumbUrl ?? f.url
    img.alt = f.name
    img.loading = 'lazy'
    img.decoding = 'async'
    if (f.width && f.height) {
      // Hold the space before the image arrives, so the list does not jump.
      const scale = Math.min(1, SHOW_W / f.width, SHOW_H / f.height)
      img.style.width = `${Math.max(1, Math.round(f.width * scale))}px`
      img.style.aspectRatio = `${f.width} / ${f.height}`
    }
    a.append(img)
    box.append(a)
  } else {
    const a = el('a', `PDF: ${f.name}`, 'pdf')
    a.href = f.url
    a.download = f.name
    box.append(a)
  }
  const caption = f.kind === 'image' ? `${f.name} · ${fmtSize(f.size)}` : fmtSize(f.size)
  box.append(el('div', caption, 'small file-caption'))
  return box
}

// File elements already on the page, by message and file details. Files are
// served uncached, so reusing the element avoids downloading an image again
// on every refresh.
const fileNodes = new Map()
function cachedFileElement(m, used) {
  const f = m.file
  const key = JSON.stringify([m.uri, f.url, f.thumbUrl, f.kind, f.name, f.size, f.width, f.height])
  used.add(key)
  let node = fileNodes.get(key)
  if (!node) {
    node = fileElement(f)
    fileNodes.set(key, node)
  }
  return node
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
function fileKind(file) {
  const ext = file.name.toLowerCase().split('.').pop()
  if (file.type === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (IMAGE_TYPES.includes(file.type) || ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return 'image'
  return null
}

// Preview of the chosen image before sending, from a local object URL.
let previewUrl = null
function showPreview(file) {
  hidePreview()
  previewUrl = URL.createObjectURL(file)
  $('file-preview-img').src = previewUrl
  $('file-preview').hidden = false
}
function hidePreview() {
  $('file-preview').hidden = true
  $('file-preview-img').removeAttribute('src')
  if (previewUrl) URL.revokeObjectURL(previewUrl)
  previewUrl = null
}

function clearFile() {
  $('post-file').value = ''
  $('file-name').hidden = true
  $('file-clear').hidden = true
  hidePreview()
  updateComposer()
}

$('post-file').addEventListener('change', () => {
  const file = $('post-file').files[0]
  if (!file) return clearFile()
  if (!me?.canUpload) {
    clearFile()
    return note('Sign out and sign in again to allow attaching files.')
  }
  const kind = fileKind(file)
  if (!kind) {
    clearFile()
    return note('Only PNG, JPEG, GIF, WebP and PDF files can be attached.')
  }
  const max = kind === 'pdf' ? me.maxPdfBytes : me.maxImageBytes
  if (file.size > max) {
    clearFile()
    return note(`That file is ${fmtSize(file.size)}. ${kind === 'pdf' ? 'PDFs' : 'Images'} are limited to ${fmtSize(max)}.`)
  }
  note()
  $('file-name').textContent = `${file.name} (${fmtSize(file.size)})`
  $('file-name').hidden = false
  $('file-clear').hidden = false
  if (kind === 'image') showPreview(file)
  else hidePreview()
  updateComposer()
})

$('file-clear').addEventListener('click', clearFile)

// Drag and drop: a file dropped on the open chat goes into the Attach
// field and is handled as if chosen there (checks, preview, thumbnail).
const hasFiles = (ev) => [...(ev.dataTransfer?.types ?? [])].includes('Files')
let dragDepth = 0 // enter/leave fire for every child crossed
function endDrag() {
  dragDepth = 0
  $('chat').classList.remove('dropping')
}
$('chat').addEventListener('dragenter', (ev) => {
  if (!hasFiles(ev)) return
  ev.preventDefault()
  dragDepth++
  $('chat').classList.add('dropping')
})
$('chat').addEventListener('dragover', (ev) => {
  if (!hasFiles(ev)) return
  ev.preventDefault()
  ev.dataTransfer.dropEffect = 'copy'
})
$('chat').addEventListener('dragleave', (ev) => {
  if (!hasFiles(ev)) return
  if (--dragDepth <= 0) endDrag()
})
$('chat').addEventListener('drop', (ev) => {
  if (!hasFiles(ev)) return
  ev.preventDefault()
  endDrag()
  const files = ev.dataTransfer.files
  if (!files.length) return
  const dt = new DataTransfer()
  dt.items.add(files[0])
  $('post-file').files = dt.files
  $('post-file').dispatchEvent(new Event('change'))
  if (files.length > 1 && $('post-file').files.length) note('One file per message: the first one is attached.')
})
// A file dropped anywhere else would make the browser open it in place of Waystation.
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (ev) => {
    if (hasFiles(ev) && !$('chat').contains(ev.target)) {
      ev.preventDefault()
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none'
    }
  })
}

// Thumbnails: made here, before upload, for PNG, JPEG and WebP. GIFs are
// left alone (a redrawn GIF loses its animation), as are images already
// small enough to show as they are.
const THUMB_EDGE = 720
const THUMB_MAX_BYTES = 256 * 1024

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

// { thumb: Blob|null, width, height } for an image file, or null if the
// browser cannot read it (the full image is then sent alone).
async function makeThumb(file) {
  if (fileKind(file) !== 'image' || file.type === 'image/gif' || /\.gif$/i.test(file.name)) return null
  let bmp
  try {
    bmp = await createImageBitmap(file) // applies EXIF orientation
  } catch {
    return null
  }
  try {
    const width = bmp.width
    const height = bmp.height
    const scale = Math.min(1, THUMB_EDGE / Math.max(width, height))
    if (scale === 1 && file.size <= THUMB_MAX_BYTES) return { thumb: null, width, height }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    // WebP keeps transparency. Browsers that cannot write WebP get JPEG,
    // drawn on white so transparent areas do not turn black.
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    let thumb = await canvasBlob(canvas, 'image/webp', 0.8)
    if (!thumb || thumb.type !== 'image/webp') {
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
      thumb = await canvasBlob(canvas, 'image/jpeg', 0.8)
    }
    if (!thumb || thumb.size > THUMB_MAX_BYTES) thumb = null
    return { thumb, width, height }
  } finally {
    bmp.close()
  }
}

async function upload(uri, text, file, replyTo) {
  const form = new FormData()
  form.append('uri', uri)
  form.append('text', text)
  if (replyTo) form.append('replyTo', replyTo)
  form.append('file', file, file.name)
  const extra = await makeThumb(file)
  if (extra?.thumb) form.append('thumb', extra.thumb, extra.thumb.type === 'image/webp' ? 'thumb.webp' : 'thumb.jpg')
  if (extra) {
    form.append('width', String(extra.width))
    form.append('height', String(extra.height))
  }
  const res = await fetch('/api/space/upload', {
    method: 'POST', body: form, credentials: 'same-origin', headers: { 'x-csrf-token': me.csrf },
  })
  let data = {}
  try { data = await res.json() } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401) showSignedOut()
    if (res.status === 413 && !data.message) throw new Error('That file is too large.')
    throw new Error(data.message || data.error || `HTTP ${res.status}`)
  }
  return data
}

// The count shows from 80% of the limit. The box grows with its text up to
// the CSS max-height, then scrolls. Send is off while there is nothing to
// send and while a message is going out.
let sending = false
$('post-text').addEventListener('input', updateComposer)
function updateComposer() {
  const box = $('post-text')
  const n = [...box.value].length
  const max = me?.maxMessageLength ?? 1000
  $('count').textContent = `${n}/${max}`
  $('count').hidden = n < max * 0.8
  $('count').classList.toggle('warn', n > max)
  box.style.height = 'auto'
  box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`
  const empty = !box.value.trim() && !$('post-file').files.length
  const send = $('send')
  const sendLabel = sending ? 'Sending…' : 'Send'
  send.disabled = sending || empty
  send.title = sendLabel
  send.setAttribute('aria-label', sendLabel)
}

$('post-text').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault()
    $('post-form').requestSubmit()
  }
})

$('post-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  if (!current || sending) return
  const space = current
  const replyTo = space.reply?.uri
  const text = $('post-text').value.trim()
  const file = $('post-file').files[0]
  if (!text && !file) return
  sending = true
  updateComposer()
  note()
  try {
    if (file) {
      $('post-note').textContent = `Sending ${file.name}…`
      await upload(space.uri, text, file, replyTo)
      if (current !== space) return
      clearFile()
      note()
    } else {
      await api('/api/space/message', { method: 'POST', body: { uri: space.uri, text, replyTo } })
      if (current !== space) return
    }
    space.reply = null
    $('reply-draft').hidden = true
    $('post-text').value = ''
    await poll()
  } catch (err) {
    note(err.message)
  } finally {
    sending = false
    updateComposer()
  }
})

// ---------- members (owner) ----------

$('members-toggle').addEventListener('click', async () => {
  const box = $('members')
  box.hidden = !box.hidden
  if (!box.hidden) await loadMembers()
})

$('rename-space').addEventListener('click', async () => {
  const space = current
  if (!space) return
  const name = prompt('New space name', space.name)
  if (name == null || !name.trim()) return
  try {
    const renamed = await api('/api/space', { method: 'PATCH', body: { uri: space.uri, name } })
    if (current === space) {
      space.name = renamed.name
      $('chat-name').textContent = renamed.name
    }
    await loadSpaces()
  } catch (err) { flash(err.message) }
})

async function loadMembers() {
  const space = current
  if (!space) return
  try {
    const data = await api(`/api/space/members?${new URLSearchParams({ uri: space.uri })}`)
    if (current !== space) return
    const list = $('member-list')
    const memberAction = (member, action, label, question) => {
      const button = el('button', label, 'link')
      button.type = 'button'
      button.addEventListener('click', async () => {
        if (question && !confirm(question)) return
        try {
          await api('/api/space/members', { method: 'POST', body: { uri: space.uri, action, did: member.did } })
          if (current === space) await loadMembers()
        } catch (err) { flash(err.message) }
      })
      return button
    }
    list.replaceChildren(...data.members.map((m) => {
      const li = el('li', m.handle)
      li.append(' ', memberAction(m, 'remove', 'Remove', `Remove ${m.handle} from this space?`))
      if (data.openJoin) li.append(' ', memberAction(m, 'block', 'Remove and block', `Remove ${m.handle} and block them from rejoining?`))
      return li
    }))
    if (!data.members.length) list.append(el('li', 'No members yet.', 'small'))
    $('space-blocks').hidden = !data.blocked?.length
    $('block-list').replaceChildren(...(data.blocked ?? []).map((m) => {
      const li = el('li', m.handle)
      li.append(' ', memberAction(m, 'unblock', 'Unblock'))
      return li
    }))
    if (data.invite) {
      $('invite-link').value = data.invite
    } else {
      const link = new URL('/', window.location.href)
      link.searchParams.set('invite', space.uri)
      if (space.name) link.searchParams.set('name', space.name)
      $('invite-link').value = link.toString()
    }
  } catch (err) { flash(err.message) }
}

$('add-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  flash()
  try {
    await api('/api/space/members', {
      method: 'POST', body: { uri: current.uri, action: 'add', handle: $('add-handle').value.trim() },
    })
    $('add-handle').value = ''
    await loadMembers()
  } catch (err) { flash(err.message) }
})

$('copy-invite').addEventListener('click', async () => {
  if (!$('invite-link').value) return
  try {
    await navigator.clipboard.writeText($('invite-link').value)
    flash('Invite link copied.')
  } catch {
    $('invite-link').select()
  }
})

$('delete-space').addEventListener('click', async () => {
  const space = current
  if (!space?.isOwner || !confirm(`Permanently delete “${$('chat-name').textContent}”? Members will lose access.`)) return
  const button = $('delete-space')
  button.disabled = true
  try {
    await api('/api/space', { method: 'DELETE', body: { uri: space.uri } })
    if (current?.uri === space.uri) closeSpace()
    flash('Space deleted.')
    await loadSpaces()
  } catch (err) {
    flash(err.message)
  } finally {
    button.disabled = false
  }
})

$('leave-space').addEventListener('click', async () => {
  const space = current
  if (!space || !confirm(`Leave “${$('chat-name').textContent}”?`)) return
  const button = $('leave-space')
  button.disabled = true
  try {
    await api('/api/spaces/leave', { method: 'POST', body: { uri: space.uri } })
    if (current?.uri === space.uri) closeSpace()
    flash('You left the space.')
    await loadSpaces()
  } catch (err) {
    flash(err.message)
  } finally {
    button.disabled = false
  }
})

// ---------- start ----------

async function start() {
  const params = new URLSearchParams(window.location.search)
  const error = params.get('error')
  const invite = params.get('invite')
  const inviteName = params.get('name')
  if (invite) {
    try { sessionStorage.setItem('waystation_invite', JSON.stringify({ invite, name: inviteName })) } catch { /* ignore */ }
  }
  if (error || invite) history.replaceState(null, '', '/')
  if (error) flash(error)

  try {
    me = await api('/api/me')
  } catch (err) {
    flash(err.message)
    me = { signedIn: false }
  }
  if (!me.signedIn) {
    if (invite) flash('Sign in to open the space you were invited to.')
    showSignedOut()
    return
  }
  await showSignedIn()
  let pending = null
  try {
    pending = JSON.parse(sessionStorage.getItem('waystation_invite') ?? 'null')
    sessionStorage.removeItem('waystation_invite')
  } catch { /* ignore */ }
  if (pending?.invite) await openInvite(pending.invite, pending.name)
}

start()
