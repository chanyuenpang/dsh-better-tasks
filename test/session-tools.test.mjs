import assert from 'node:assert/strict'
import test from 'node:test'
import { createSessionTools, SESSION_TOOLS_DEFAULT_LIMITS } from '../src/session-tools.mjs'

const baseQuery = () => ({
  async readTitleSnapshot() { throw new Error('title unavailable') },
  async readTitleSnapshots(ids) { return ids.map(id => ({ sessionId: id, status: 'rejected', reason: new Error('no title') })) },
})
const baseRegistry = () => ({ async archiveSession() {} })

function makeTools({ controller = {}, query = baseQuery(), registry = baseRegistry(), persistence, limits } = {}) {
  let sequence = 0
  return createSessionTools({
    sessionController: controller,
    sessionQuery: query,
    workspaceRegistry: registry,
    sessionPersistence: persistence,
    newRequestId: () => `request-${++sequence}`,
    limits,
  })
}

const byName = (tools, name) => {
  const tool = tools.find(definition => definition.name === name)
  assert.ok(tool, `tool ${name} must exist`)
  return tool
}

const entry = event => ({ type: 'event', event })

test('seven uniquely named tools with parameters, output schema, and execute', () => {
  const tools = makeTools({ controller: {} })
  assert.equal(tools.length, 7)
  for (const definition of tools) {
    assert.equal(typeof definition.name, 'string')
    assert.equal(typeof definition.description, 'string')
    assert.equal(definition.parameters.type, 'object')
    assert.equal(typeof definition.output.schema, 'object')
    assert.equal(typeof definition.output.render, 'function')
    assert.equal(typeof definition.execute, 'function')
  }
  assert.equal(new Set(tools.map(definition => definition.name)).size, 7)
  assert.ok(tools.some(definition => definition.name === 'sessions_unarchive'))
})

test('factory requires the core services', () => {
  assert.throws(() => createSessionTools({ sessionController: {}, sessionQuery: {}, workspaceRegistry: undefined }), /workspaceRegistry/)
})

test('session_create maps the request and returns the created identity', async () => {
  const requests = []
  const controller = { async create(request) { requests.push(request); return { sessionId: 'session-1', agentPreset: 'focus' } } }
  const create = byName(makeTools({ controller }), 'session_create')
  const value = await create.execute({ cwd: 'G:\\work', agentPreset: 'focus' }, {})
  assert.deepEqual(requests, [{ cwd: 'G:\\work', agentPreset: 'focus' }])
  assert.deepEqual(value, { sessionId: 'session-1', agentPreset: 'focus', cwd: 'G:\\work' })
  const content = create.output.render({}, value)
  assert.equal(content[0].type, 'text')
  assert.match(content[0].text, /session-1/)
  assert.match(content[0].text, /focus/)
})

test('session_create validates its arguments', async () => {
  const create = byName(makeTools({ controller: { async create() { return { sessionId: 'x' } } } }), 'session_create')
  await assert.rejects(create.execute(null, {}), /arguments must be an object/)
  await assert.rejects(create.execute({ cwd: 42 }, {}), /cwd/)
  await assert.rejects(create.execute({ workspaceId: '' }, {}), /workspaceId/)
})

test('sessions_archive archives each id and aggregates per-id failures', async () => {
  const archived = []
  const registry = {
    async archiveSession(sessionId, options) {
      if (sessionId === 'running-one') {
        const error = new Error('session has running work')
        error.name = 'WorkspaceActiveSessionError'
        throw error
      }
      archived.push([sessionId, options])
    },
  }
  const archive = byName(makeTools({ registry }), 'sessions_archive')
  const value = await archive.execute({ sessionIds: ['a', 'running-one'], stopActivity: true }, {})
  assert.deepEqual(archived, [['a', { stopActivity: true }]])
  assert.deepEqual(value, {
    requested: 2,
    archived: 1,
    failed: 1,
    results: [
      { sessionId: 'a', status: 'archived' },
      { sessionId: 'running-one', status: 'failed', error: 'session has running work' },
    ],
  })
  const content = archive.output.render({}, value)
  assert.match(content[0].text, /1\/2/)
  assert.match(content[0].text, /running-one: session has running work/)
})

test('sessions_archive defaults stopActivity to false and validates sessionIds', async () => {
  const archived = []
  const archive = byName(makeTools({ registry: { async archiveSession(sessionId, options) { archived.push([sessionId, options]) } } }), 'sessions_archive')
  await archive.execute({ sessionIds: ['a'] }, {})
  assert.deepEqual(archived, [['a', { stopActivity: false }]])
  await assert.rejects(archive.execute({ sessionIds: [] }, {}), /non-empty array/)
  await assert.rejects(archive.execute({ sessionIds: ['a', 'a'] }, {}), /unique/)
  await assert.rejects(archive.execute({ sessionIds: ['a', 7] }, {}), /non-empty strings/)
  await assert.rejects(archive.execute({ sessionIds: 'a' }, {}), /non-empty array/)
})

test('session_status lists sessions with titles and marks list truncation', async () => {
  const controller = {
    async list() {
      return {
        items: [
          { sessionId: 's1', running: true, blank: false, updatedAt: 10, cwd: 'G:\\a' },
          { sessionId: 's2', running: false, blank: true, updatedAt: 20 },
          { sessionId: 's3', running: false, blank: false, updatedAt: 30, agentAvailable: false },
        ],
      }
    },
  }
  const query = {
    async readTitleSnapshots(ids) {
      return ids.map(id => id === 's1'
        ? { sessionId: id, status: 'fulfilled', value: { session: {}, title: { title: 'First task' } } }
        : { sessionId: id, status: 'rejected', reason: new Error('no title') })
    },
  }
  const registry = { async archiveSession() {}, pinnedSessionIds: ['s1'] }
  const status = byName(makeTools({ controller, query, registry }), 'session_status')
  const value = await status.execute({}, {})
  assert.deepEqual(value, {
    count: 3,
    truncated: false,
    sessions: [
      { sessionId: 's1', running: true, blank: false, pinned: true, updatedAt: 10, title: 'First task', cwd: 'G:\\a' },
      { sessionId: 's2', running: false, blank: true, pinned: false, updatedAt: 20 },
      { sessionId: 's3', running: false, blank: false, pinned: false, updatedAt: 30, agentAvailable: false },
    ],
  })
  const content = status.output.render({}, value)
  assert.match(content[0].text, /3 session\(s\)/)
  assert.match(content[0].text, /s1 \[pinned\] running at=1970-01-01T00:00Z "First task" cwd=G:\\a/)
  assert.match(content[0].text, /s2 blank/)

  const bounded = byName(makeTools({ controller, query, limits: { statusListLimit: 2 } }), 'session_status')
  const clipped = await bounded.execute({}, {})
  assert.equal(clipped.count, 3)
  assert.equal(clipped.truncated, true)
  assert.equal(clipped.sessions.length, 2)

  const unpinned = byName(makeTools({ controller, query }), 'session_status')
  const degraded = await unpinned.execute({}, {})
  assert.ok(degraded.sessions.every(session => session.pinned === false))

  const onlyPinned = await status.execute({ pinned: true }, {})
  assert.deepEqual(onlyPinned, {
    count: 1,
    truncated: false,
    pinnedFilter: true,
    sessions: [{ sessionId: 's1', running: true, blank: false, pinned: true, updatedAt: 10, title: 'First task', cwd: 'G:\\a' }],
  })
  assert.match(status.output.render({}, onlyPinned)[0].text, /1 pinned session\(s\)\./)

  const onlyUnpinned = await status.execute({ pinned: false }, {})
  assert.equal(onlyUnpinned.count, 2)
  assert.equal(onlyUnpinned.pinnedFilter, false)
  assert.deepEqual(onlyUnpinned.sessions.map(session => session.sessionId), ['s2', 's3'])
  assert.match(status.output.render({}, onlyUnpinned)[0].text, /2 unpinned session\(s\)\./)
  await assert.rejects(status.execute({ sessionId: 's1', pinned: false }, {}), /filter the session list/)

  const before = await status.execute({ lastActiveBefore: 25 }, {})
  assert.equal(before.count, 2)
  assert.equal(before.lastActiveBefore, 25)
  assert.deepEqual(before.sessions.map(session => session.sessionId), ['s1', 's2'])
  const combined = await status.execute({ pinned: false, lastActiveBefore: 25 }, {})
  assert.deepEqual(combined.sessions.map(session => session.sessionId), ['s2'])
  assert.match(status.output.render({}, combined)[0].text, /1 unpinned session\(s\) last active before 1970-01-01T00:00Z\./)
  await assert.rejects(status.execute({ sessionId: 's1', lastActiveBefore: 25 }, {}), /filter the session list/)
})

test('session_status hides archived sessions by default and lists them on request', async () => {
  const controller = {
    async list() {
      return {
        items: [
          { sessionId: 's1', running: false, blank: false, updatedAt: 30 },
          { sessionId: 's2', running: false, blank: true, updatedAt: 20 },
          { sessionId: 's3', running: false, blank: false, updatedAt: 10 },
        ],
      }
    },
    async state() { return { cursor: 1, running: false, active: false, queue: null, pendingInput: [] } },
  }
  const registry = { async archiveSession() {}, pinnedSessionIds: [], archivedSessionIds: ['s2'] }
  const status = byName(makeTools({ controller, registry }), 'session_status')

  const unarchived = await status.execute({}, {})
  assert.deepEqual(unarchived, {
    count: 2,
    truncated: false,
    sessions: [
      { sessionId: 's1', running: false, blank: false, pinned: false, updatedAt: 30 },
      { sessionId: 's3', running: false, blank: false, pinned: false, updatedAt: 10 },
    ],
  })
  assert.match(status.output.render({}, unarchived)[0].text, /2 session\(s\)\./)

  const archivedOnly = await status.execute({ archived: true }, {})
  assert.deepEqual(archivedOnly, {
    count: 1,
    truncated: false,
    archivedFilter: true,
    sessions: [{ sessionId: 's2', running: false, blank: true, pinned: false, updatedAt: 20 }],
  })
  assert.match(status.output.render({}, archivedOnly)[0].text, /1 archived session\(s\)\./)

  const explicit = await status.execute({ archived: false }, {})
  assert.equal(explicit.count, 2)
  assert.equal(explicit.archivedFilter, false)

  const detail = await status.execute({ sessionId: 's2' }, {})
  assert.equal(detail.archived, true)
  assert.match(status.output.render({}, detail)[0].text, /s2 \[archived\]: not running/)
  await assert.rejects(status.execute({ sessionId: 's2', archived: true }, {}), /filter the session list/)
})

test('session_status reports one session in detail with bounded queue previews', async () => {
  const states = []
  const controller = {
    async state(request, signal) { states.push([request, signal]); return {
      cursor: 7,
      active: true,
      running: true,
      pendingInput: ['question'],
      queue: [{ id: 'm1', placement: 'queued', content: [{ type: 'text', text: 'hello '.repeat(100) }] }],
    } },
  }
  const query = {
    async readTitleSnapshot(sessionId, signal) { return { session: { cwd: 'G:\\a' }, title: { title: 'Working' }, signal } },
  }
  const status = byName(makeTools({ controller, query, limits: { queuePreviewCodePoints: 10 } }), 'session_status')
  const value = await status.execute({ sessionId: 's1' }, { signal: 'the-signal' })
  assert.deepEqual(states, [[{ sessionId: 's1' }, 'the-signal']])
  assert.deepEqual(value, {
    sessionId: 's1',
    title: 'Working',
    pinned: false,
    archived: false,
    running: true,
    active: true,
    cursor: 7,
    pendingInput: ['question'],
    queue: { count: 1, items: [{ id: 'm1', placement: 'queued', preview: 'hello hell' }] },
  })
  const content = status.output.render({}, value)
  assert.match(content[0].text, /s1 "Working": running \(agent active\)/)
  assert.match(content[0].text, /pending input: question; queued: 1/)
})

test('session_status degrades when the title read fails', async () => {
  const controller = { async state() { return { cursor: 1, running: false, active: false, queue: null, pendingInput: [] } } }
  const status = byName(makeTools({ controller }), 'session_status')
  const value = await status.execute({ sessionId: 's1' }, {})
  assert.equal(value.title, undefined)
  assert.equal(value.pinned, false)
  assert.deepEqual(value.pendingInput, [])
  assert.deepEqual(value.queue, { count: 0, items: [] })
})

test('session_read returns info, a bounded page, and the backward cursor', async () => {
  const requests = []
  const controller = {
    async events(request, signal) {
      requests.push([request, signal])
      return {
        records: [
          entry({ type: 'user/message', seq: 5, time: 1, data: { role: 'user', content: [{ type: 'text', text: 'please do the thing' }] } }),
          entry({ type: 'assistant/message', seq: 6, time: 2, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(40) }] }, stream: [] } }),
          entry({ type: 'turn/end', seq: 7, time: 3, data: { turn: 1, reason: { kind: 'completed' } } }),
        ],
        hasMore: true,
        cursor: 5,
      }
    },
  }
  const persistence = {
    async stat(sessionId, options) {
      return { header: { id: sessionId, cwd: 'G:\\a', createdAt: 50 }, eventCount: 8, sizeBytes: 99, location: { kind: 'file', path: 'C:\\sessions\\s1.log' } }
    },
  }
  const read = byName(makeTools({ controller, persistence, limits: { messageTextCodePoints: 5, pageTextCodePoints: 40 } }), 'session_read')
  const value = await read.execute({ sessionId: 's1', beforeSeq: 8, maxMessages: 2 }, { signal: 'the-signal' })
  assert.deepEqual(requests, [[{ address: { kind: 'session', sessionId: 's1' }, beforeSeq: 8, maxMessages: 2 }, 'the-signal']])
  assert.deepEqual(value, {
    sessionId: 's1',
    cwd: 'G:\\a',
    createdAt: 50,
    storagePath: 'C:\\sessions\\s1.log',
    storageKind: 'file',
    eventCount: 8,
    sizeBytes: 99,
    page: {
      records: [
        { seq: 5, type: 'user/message', time: 1, role: 'user', text: 'pleas', truncated: true },
        { seq: 6, type: 'assistant/message', time: 2, role: 'assistant', text: 'xxxxx', truncated: true },
        { seq: 7, type: 'turn/end', time: 3 },
      ],
      hasMore: true,
      nextBeforeSeq: 5,
      textTruncated: false,
    },
  })
  const content = read.output.render({}, value)
  assert.match(content[0].text, /log: C:\\sessions\\s1\.log/)
  assert.match(content[0].text, /#5 user: pleas …\[truncated\]/)
  assert.match(content[0].text, /#7 turn\/end/)
  assert.match(content[0].text, /older content remains; read it with beforeSeq 5/)
})

test('session_read drops message text once the page budget is spent', async () => {
  const controller = {
    async events() {
      return {
        records: [
          entry({ type: 'user/message', seq: 1, time: 1, data: { role: 'user', content: [{ type: 'text', text: 'aaaa' }] } }),
          entry({ type: 'user/message', seq: 2, time: 2, data: { role: 'user', content: [{ type: 'text', text: 'xy' }] } }),
          entry({ type: 'user/message', seq: 3, time: 3, data: { role: 'user', content: [{ type: 'text', text: 'zzzzz' }] } }),
        ],
        hasMore: false,
        cursor: 1,
      }
    },
  }
  const read = byName(makeTools({ controller, limits: { messageTextCodePoints: 4, pageTextCodePoints: 6 } }), 'session_read')
  const value = await read.execute({ sessionId: 's1' }, {})
  assert.deepEqual(value.page.records, [
    { seq: 1, type: 'user/message', time: 1, role: 'user', text: 'aaaa' },
    { seq: 2, type: 'user/message', time: 2, role: 'user', text: 'xy' },
    { seq: 3, type: 'user/message', time: 3, role: 'user', textOmitted: true },
  ])
  assert.equal(value.page.textTruncated, true)
  const content = read.output.render({}, value)
  assert.match(content[0].text, /#3 user: \[text omitted\]/)
  assert.match(content[0].text, /lower maxMessages/)
})

test('session_read reports unknown sessions through the persistence stat', async () => {
  const controller = { async events() { return { records: [], hasMore: false, cursor: -1 } } }
  const read = byName(makeTools({ controller, persistence: { async stat() { return undefined } } }), 'session_read')
  await assert.rejects(read.execute({ sessionId: 'gone' }, {}), /session not found: gone/)
})

test('session_read prefers the live title header and survives persistence absence', async () => {
  const controller = { async events() { return { records: [], hasMore: false } } }
  const query = { async readTitleSnapshot() { return { session: { cwd: 'G:\\live', createdAt: 9 }, title: { title: 'Live' } } } }
  const read = byName(makeTools({ controller, query }), 'session_read')
  const value = await read.execute({ sessionId: 's1' }, {})
  assert.deepEqual(value, {
    sessionId: 's1',
    title: 'Live',
    cwd: 'G:\\live',
    createdAt: 9,
    page: { records: [], hasMore: false, nextBeforeSeq: null, textTruncated: false },
  })
})

test('session_prompt delivers text with a unique request id and default mode', async () => {
  const prompts = []
  const controller = { async prompt(request, signal) { prompts.push([request, signal]); return { accepted: true } } }
  const prompt = byName(makeTools({ controller }), 'session_prompt')
  const value = await prompt.execute({ sessionId: 's1', text: 'go' }, { signal: 'the-signal' })
  assert.deepEqual(value, { accepted: true, sessionId: 's1', mode: 'queue' })
  assert.deepEqual(prompts[0], [{ requestId: 'request-1', sessionId: 's1', mode: 'queue', content: [{ type: 'text', text: 'go' }] }, 'the-signal'])
  await prompt.execute({ sessionId: 's1', text: 'stop', mode: 'steer', timeZone: 'Asia/Shanghai' }, {})
  assert.deepEqual(prompts[1], [{
    requestId: 'request-2',
    sessionId: 's1',
    mode: 'steer',
    content: [{ type: 'text', text: 'stop' }],
    clientTimeZone: 'Asia/Shanghai',
  }, undefined])
  assert.notEqual(prompts[0][0].requestId, prompts[1][0].requestId)
  const content = prompt.output.render({}, value)
  assert.match(content[0].text, /accepted by session s1 \(mode: queue\)/)
})

test('session_prompt validates its arguments', async () => {
  const controller = { async prompt() { return { accepted: true } } }
  const prompt = byName(makeTools({ controller }), 'session_prompt')
  await assert.rejects(prompt.execute({ sessionId: 's1' }, {}), /text/)
  await assert.rejects(prompt.execute({ sessionId: 's1', text: '   ' }, {}), /text/)
  await assert.rejects(prompt.execute({ sessionId: 's1', text: 'ok', mode: 'interrupt' }, {}), /mode/)
  await assert.rejects(prompt.execute({ sessionId: '', text: 'ok' }, {}), /sessionId/)
  const strict = byName(makeTools({ controller, limits: { promptMaxChars: 4 } }), 'session_prompt')
  await assert.rejects(strict.execute({ sessionId: 's1', text: '12345' }, {}), /exceeds 4 characters/)
})

test('session_wait maps reason, state, and bounded output', async () => {
  const waits = []
  const controller = {
    async wait(request, signal) {
      waits.push([request, signal])
      return {
        reason: 'input-required',
        state: { cursor: 9, running: true, active: true, pendingInput: ['approval'], queue: null },
        output: {
          records: [entry({ type: 'assistant/message', seq: 8, time: 4, data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'need your approval' }] }, stream: [] } })],
          truncated: true,
        },
      }
    },
  }
  const wait = byName(makeTools({ controller }), 'session_wait')
  const value = await wait.execute({ sessionId: 's1' }, { signal: 'the-signal' })
  assert.deepEqual(waits[0], [{ sessionId: 's1', timeoutMs: SESSION_TOOLS_DEFAULT_LIMITS.waitDefaultTimeoutMs, maxMessages: SESSION_TOOLS_DEFAULT_LIMITS.readDefaultMessages }, 'the-signal'])
  assert.deepEqual(value, {
    sessionId: 's1',
    reason: 'input-required',
    state: { running: true, active: true, cursor: 9, pendingInput: ['approval'], queueCount: 0 },
    output: {
      records: [{ seq: 8, type: 'assistant/message', time: 4, role: 'assistant', text: 'need your approval' }],
      truncated: true,
      textTruncated: false,
    },
  })
  const content = wait.output.render({}, value)
  assert.match(content[0].text, /s1: waiting for input; running; cursor 9/)
  assert.match(content[0].text, /#8 assistant: need your approval/)
  assert.match(content[0].text, /\[output window truncated\]/)

  await wait.execute({ sessionId: 's1', timeoutMs: 5000, afterSeq: 8, maxMessages: 3 }, {})
  assert.deepEqual(waits[1], [{ sessionId: 's1', timeoutMs: 5000, afterSeq: 8, maxMessages: 3 }, undefined])
  await assert.rejects(wait.execute({ sessionId: 's1', timeoutMs: 100 }, {}), /timeoutMs/)
  await assert.rejects(wait.execute({ sessionId: 's1', timeoutMs: 999999999 }, {}), /timeoutMs/)
})

test('session_wait maps interrupted assistant messages and queue depth', async () => {
  const controller = {
    async wait() {
      return {
        reason: 'idle',
        state: { cursor: 3, running: false, active: false, pendingInput: [], queue: [{ id: 'm2', placement: 'steering', content: [{ type: 'text', text: 'queued up' }] }] },
        output: {
          records: [entry({ type: 'assistant/message', seq: 3, time: 5, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] }, stream: [], interrupted: true } })],
          truncated: false,
        },
      }
    },
  }
  const wait = byName(makeTools({ controller }), 'session_wait')
  const value = await wait.execute({ sessionId: 's1' }, {})
  assert.equal(value.state.queueCount, 1)
  assert.equal(value.output.records[0].interrupted, true)
  const content = wait.output.render({}, value)
  assert.match(content[0].text, /#3 assistant: partial \[interrupted\]/)
})

test('sessions_unarchive restores each id and aggregates per-id failures', async () => {
  const restored = []
  const registry = {
    async unarchiveSession(sessionId) {
      if (sessionId === 'stuck') throw new Error('lock held')
      restored.push(sessionId)
    },
  }
  const unarchive = byName(makeTools({ registry }), 'sessions_unarchive')
  const value = await unarchive.execute({ sessionIds: ['a', 'stuck'] }, {})
  assert.deepEqual(restored, ['a'])
  assert.deepEqual(value, {
    requested: 2,
    unarchived: 1,
    failed: 1,
    results: [
      { sessionId: 'a', status: 'unarchived' },
      { sessionId: 'stuck', status: 'failed', error: 'lock held' },
    ],
  })
  const content = unarchive.output.render({}, value)
  assert.match(content[0].text, /Restored 1\/2 session\(s\)\./)
  assert.match(content[0].text, /stuck: lock held/)
  await assert.rejects(unarchive.execute({ sessionIds: [] }, {}), /non-empty array/)
  await assert.rejects(unarchive.execute({ sessionIds: ['a', 'a'] }, {}), /unique/)
})
