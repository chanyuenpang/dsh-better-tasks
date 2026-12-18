// Host-side DSH tools that let other agents manage this profile's sessions:
// create, batch archive, status, paged read, prompt delivery, and wait.
// All services are injected; the module does no startup work of its own.

import { randomUUID } from 'node:crypto'

export const SESSION_TOOLS_DEFAULT_LIMITS = Object.freeze({
  readDefaultMessages: 20,
  readMaxMessages: 50,
  messageTextCodePoints: 1500,
  pageTextCodePoints: 12000,
  statusListLimit: 100,
  queuePreviewCodePoints: 200,
  promptMaxChars: 200000,
  waitDefaultTimeoutMs: 120000,
  waitMaxTimeoutMs: 600000,
  waitToolTimeoutMs: 660000,
  slowToolTimeoutMs: 300000,
})

const messageOf = error => String(error?.message ?? error).slice(0, 1000)
const textBlocks = text => [{ type: 'text', text }]

function compactUtc(ms) {
  const date = new Date(ms)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}Z`
}

function clip(value, limit) {
  const text = String(value ?? '')
  const points = [...text]
  if (points.length <= limit) return { text, truncated: false, totalCodePoints: points.length }
  return { text: points.slice(0, limit).join(''), truncated: true, totalCodePoints: points.length }
}

function argumentsObject(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Error('tool arguments must be an object')
  return args
}

function requiredString(args, key) {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${key} must be a non-empty string`)
  return value
}

function optionalString(args, key) {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${key} must be a non-empty string when provided`)
  return value
}

function optionalBoolean(args, key) {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean when provided`)
  return value
}

function optionalInteger(args, key, { min, max, label = key }) {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} must be an integer between ${min} and ${max}`)
  return value
}

function requiredSessionIds(args) {
  const value = args.sessionIds
  if (!Array.isArray(value) || value.length === 0) throw new Error('sessionIds must be a non-empty array')
  const ids = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') throw new Error('sessionIds entries must be non-empty strings')
    if (ids.includes(item)) throw new Error('sessionIds entries must be unique')
    ids.push(item)
  }
  return ids
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (typeof block === 'string') {
      if (block.trim() !== '') parts.push(block)
      continue
    }
    if (block === null || typeof block !== 'object' || typeof block.type !== 'string') continue
    if (block.type === 'text') {
      if (typeof block.text === 'string' && block.text !== '') parts.push(block.text)
    } else if (block.type === 'image') {
      parts.push(`[image${typeof block.attachment?.name === 'string' ? ` ${block.attachment.name}` : ''}]`)
    } else if (block.type === 'file') {
      parts.push(`[file ${typeof block.attachment?.name === 'string' ? block.attachment.name : 'attachment'}]`)
    } else if (block.type === 'tool-call') {
      parts.push(`[tool-call ${typeof block.name === 'string' ? block.name : 'unknown'}]`)
    }
  }
  return parts.join('\n')
}

function describeWireEvent(event) {
  const data = event?.data
  switch (event?.type) {
    case 'user/message':
      return { role: 'user', text: contentText(data?.content) }
    case 'developer/message':
      return { role: 'developer', text: contentText(data?.message?.content) }
    case 'assistant/message':
      return { role: 'assistant', text: contentText(data?.message?.content), interrupted: data?.interrupted === true }
    case 'tool/call':
      return { role: 'tool-call', text: `${typeof data?.name === 'string' ? data.name : 'unknown'} ${typeof data?.arguments === 'string' ? data.arguments : ''}`.trim() }
    case 'tool/result':
      return { role: 'tool-result', text: contentText(data?.message?.content) }
    default:
      return null
  }
}

// One bounded projection shared by session_read pages and session_wait output.
// Every entry keeps its seq/type stub; message text is clipped per message and
// dropped (marked) once the page budget is spent, so structure survives limits.
function projectEventEntries(entries, limits) {
  const records = []
  let remaining = limits.pageTextCodePoints
  let textTruncated = false
  for (const entry of entries ?? []) {
    const event = entry?.event ?? entry
    if (event === null || typeof event !== 'object' || !Number.isSafeInteger(event.seq)) continue
    const item = { seq: event.seq, type: String(event.type ?? 'unknown') }
    if (typeof event.time === 'number') item.time = event.time
    const described = describeWireEvent(event)
    if (described) {
      item.role = described.role
      if (described.interrupted) item.interrupted = true
      if (described.text !== '') {
        if (remaining > 0) {
          const clipped = clip(described.text, limits.messageTextCodePoints)
          item.text = clipped.text
          if (clipped.truncated) item.truncated = true
          remaining -= Math.min(clipped.totalCodePoints, limits.messageTextCodePoints)
        } else {
          textTruncated = true
          item.textOmitted = true
        }
      }
    }
    records.push(item)
  }
  return { records, textTruncated }
}

function projectQueue(queue, limits) {
  if (!Array.isArray(queue)) return { count: 0, items: [] }
  return {
    count: queue.length,
    items: queue.map(item => ({
      ...(typeof item?.id === 'string' ? { id: item.id } : {}),
      ...(typeof item?.placement === 'string' ? { placement: item.placement } : {}),
      preview: clip(contentText(item?.content), limits.queuePreviewCodePoints).text,
    })),
  }
}

function titleOfTitleResult(result) {
  if (result?.status !== 'fulfilled') return undefined
  const title = result.value?.title?.title
  return typeof title === 'string' && title !== '' ? title : undefined
}

function titleFromObservation(observation) {
  const title = observation?.title?.title
  return typeof title === 'string' && title !== '' ? title : undefined
}

// Pin membership lives on the workspace registry, not the session log; read a
// live snapshot per call and degrade to "nothing pinned" when absent.
function pinnedOf(workspaceRegistry) {
  const ids = workspaceRegistry?.pinnedSessionIds
  return new Set(Array.isArray(ids) ? ids : [])
}

// Archive membership is registry-global too; an absent getter degrades to
// "nothing archived", which keeps the default list behavior unchanged.
function archivedOf(workspaceRegistry) {
  const ids = workspaceRegistry?.archivedSessionIds
  return new Set(Array.isArray(ids) ? ids : [])
}

function summaryItem(summary, title, pinned) {
  const item = {
    sessionId: summary.sessionId,
    running: summary.running === true,
    blank: summary.blank === true,
    pinned: pinned === true,
    ...(typeof summary.updatedAt === 'number' ? { updatedAt: summary.updatedAt } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(typeof summary.cwd === 'string' ? { cwd: summary.cwd } : {}),
    ...(typeof summary.parentSessionId === 'string' ? { parentSessionId: summary.parentSessionId } : {}),
    ...(typeof summary.agentAvailable === 'boolean' ? { agentAvailable: summary.agentAvailable } : {}),
  }
  return item
}

function headerInfo(header) {
  return {
    ...(typeof header?.cwd === 'string' ? { cwd: header.cwd } : {}),
    ...(typeof header?.createdAt === 'number' ? { createdAt: header.createdAt } : {}),
    ...(typeof header?.parentSession === 'string' ? { parentSessionId: header.parentSession } : {}),
    ...(typeof header?.agentPreset === 'string' ? { agentPreset: header.agentPreset } : {}),
  }
}

function statInfo(stat) {
  return {
    ...(typeof stat?.location?.path === 'string' ? { storagePath: stat.location.path } : {}),
    ...(typeof stat?.location?.kind === 'string' ? { storageKind: stat.location.kind } : {}),
    ...(Number.isSafeInteger(stat?.eventCount) ? { eventCount: stat.eventCount } : {}),
    ...(Number.isSafeInteger(stat?.sizeBytes) ? { sizeBytes: stat.sizeBytes } : {}),
    ...(typeof stat?.formatStatus === 'string' ? { formatStatus: stat.formatStatus } : {}),
  }
}

function recordLine(record) {
  const label = record.role ?? record.type
  let text = `#${record.seq} ${label}`
  if (record.text !== undefined) text += `: ${record.text}${record.truncated === true ? ' …[truncated]' : ''}`
  else if (record.textOmitted === true) text += ': [text omitted]'
  if (record.interrupted === true) text += ' [interrupted]'
  return text
}

const integer = (minimum, maximum, description) => ({ type: 'integer', ...(minimum === undefined ? {} : { minimum }), ...(maximum === undefined ? {} : { maximum }), ...(description === undefined ? {} : { description }) })

/**
 * Build the six session-management ToolDefinitions. `sessionController`,
 * `sessionQuery`, and `workspaceRegistry` are required; `sessionPersistence`
 * is optional and only enriches session_read with the storage path and size.
 */
export function createSessionTools({ sessionController, sessionQuery, workspaceRegistry, sessionPersistence, newRequestId = randomUUID, limits: limitOverrides }) {
  if (sessionController === undefined || sessionController === null) throw new Error('createSessionTools requires sessionController')
  if (sessionQuery === undefined || sessionQuery === null) throw new Error('createSessionTools requires sessionQuery')
  if (workspaceRegistry === undefined || workspaceRegistry === null) throw new Error('createSessionTools requires workspaceRegistry')
  const limits = { ...SESSION_TOOLS_DEFAULT_LIMITS, ...limitOverrides }

  const sessionCreate = {
    name: 'session_create',
    description: 'Create one new DSH session (a task). Returns the new sessionId. Optional workspace placement, working directory, and agent preset. Deliver its first prompt with session_prompt.',
    parameters: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Fully qualified working directory for the session. Omit for the default workspace location.' },
        workspaceId: { type: 'string', description: 'Id of an existing workspace to place the session in. Omit to resolve from cwd or the default workspace.' },
        agentPreset: { type: 'string', description: 'Agent preset id for the session. Omit for the profile default.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Id of the created session.' },
          agentPreset: { type: 'string', description: 'Preset the session uses, when configured.' },
          cwd: { type: 'string', description: 'Echoed working directory, when requested.' },
        },
        required: ['sessionId'],
      },
      render: (_args, value) => textBlocks(`Created session ${value.sessionId}${value.agentPreset ? ` with preset ${value.agentPreset}` : ''}. Send its first prompt with session_prompt.`),
    },
    async execute(args) {
      const input = argumentsObject(args)
      const request = {}
      const cwd = optionalString(input, 'cwd')
      const workspaceId = optionalString(input, 'workspaceId')
      const agentPreset = optionalString(input, 'agentPreset')
      if (cwd !== undefined) request.cwd = cwd
      if (workspaceId !== undefined) request.workspaceId = workspaceId
      if (agentPreset !== undefined) request.agentPreset = agentPreset
      const value = await sessionController.create(request)
      if (typeof value?.sessionId !== 'string' || value.sessionId === '') throw new Error('session creation returned no session id')
      return {
        sessionId: value.sessionId,
        ...(typeof value.agentPreset === 'string' ? { agentPreset: value.agentPreset } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
      }
    },
    isConcurrencySafe: () => false,
  }

  const sessionsArchive = {
    name: 'sessions_archive',
    description: 'Archive sessions by id so they leave workspace grouping surfaces. Each id reports its own outcome; archiving an already-archived id succeeds without changes. Without stopActivity, an id with running work fails; set stopActivity true to stop that work first.',
    parameters: {
      type: 'object',
      properties: {
        sessionIds: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true, description: 'Ids of the sessions to archive.' },
        stopActivity: { type: 'boolean', description: 'Stop each session\u2019s running work before archiving instead of failing that id. Default false.' },
      },
      required: ['sessionIds'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          requested: { type: 'integer' },
          archived: { type: 'integer' },
          failed: { type: 'integer' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sessionId: { type: 'string' },
                status: { type: 'string', enum: ['archived', 'failed'] },
                error: { type: 'string', description: 'Failure reason, present only for failed ids.' },
              },
              required: ['sessionId', 'status'],
            },
          },
        },
        required: ['requested', 'archived', 'failed', 'results'],
      },
      render: (_args, value) => {
        const lines = [`Archived ${value.archived}/${value.requested} session(s).`]
        for (const result of value.results ?? []) {
          if (result.status === 'failed') lines.push(`failed ${result.sessionId}: ${result.error}`)
        }
        return textBlocks(lines.join('\n'))
      },
    },
    async execute(args) {
      const input = argumentsObject(args)
      const sessionIds = requiredSessionIds(input)
      const stopActivity = optionalBoolean(input, 'stopActivity') === true
      const results = []
      for (const sessionId of sessionIds) {
        try {
          await workspaceRegistry.archiveSession(sessionId, { stopActivity })
          results.push({ sessionId, status: 'archived' })
        } catch (error) {
          results.push({ sessionId, status: 'failed', error: messageOf(error) })
        }
      }
      const failed = results.filter(result => result.status === 'failed').length
      return { requested: sessionIds.length, archived: results.length - failed, failed, results }
    },
    timeoutMs: limits.slowToolTimeoutMs,
    isConcurrencySafe: () => false,
  }

  const sessionStatus = {
    name: 'session_status',
    description: 'Read session status. Without sessionId, lists unarchived sessions ordered by recent activity with id, title, pinned, running, blank, last-activity time, and working directory; pinned filters by pinned state, archived: true lists archived sessions instead (for restore), and lastActiveBefore keeps only sessions whose last activity is strictly before that epoch-millisecond instant (all filters run over the full list before the output cap). With sessionId, returns that session\u2019s pinned and archived state and live state: running, pending input kinds, queue depth, and queued message previews.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'One session to report in detail. Omit to list all sessions.' },
        pinned: { type: 'boolean', description: 'List only sessions whose pinned state equals this value. Omit to list all sessions. Not valid together with sessionId.' },
        archived: { type: 'boolean', description: 'true lists only archived sessions (for restore workflows); false or omitted lists only unarchived sessions. Not valid together with sessionId.' },
        lastActiveBefore: { type: 'integer', description: 'Epoch milliseconds. List only sessions whose last activity is strictly earlier. Runs over the full list before the output cap, so old sessions beyond the newest 100 remain reachable. Omit to list all. Not valid together with sessionId.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        description: 'Either a session list or one session\u2019s detailed state.',
        properties: {
          count: { type: 'integer' },
          truncated: { type: 'boolean' },
          pinnedFilter: { type: 'boolean', description: 'Echoed when the list was filtered by pinned state.' },
          archivedFilter: { type: 'boolean', description: 'Echoed when the list was explicitly filtered by archived state.' },
          lastActiveBefore: { type: 'integer', description: 'Echoed when the list was filtered by last-activity time.' },
          sessions: { type: 'array', items: { type: 'object' } },
          sessionId: { type: 'string' },
          title: { type: 'string' },
          pinned: { type: 'boolean', description: 'Whether the session is pinned ahead of unpinned sessions.' },
          archived: { type: 'boolean', description: 'Whether the session is hidden from workspace grouping surfaces.' },
          running: { type: 'boolean' },
          active: { type: 'boolean' },
          cursor: { type: 'integer' },
          pendingInput: { type: 'array', items: { type: 'string' } },
          queue: { type: 'object' },
        },
      },
      render: (_args, value) => {
        if (Array.isArray(value?.sessions)) {
          const scope = `${value.pinnedFilter === true ? 'pinned ' : value.pinnedFilter === false ? 'unpinned ' : ''}${value.archivedFilter === true ? 'archived ' : ''}session(s)${value.lastActiveBefore !== undefined ? ` last active before ${compactUtc(value.lastActiveBefore)}` : ''}`
          const lines = [`${value.count} ${scope}${value.truncated === true ? `; showing the first ${value.sessions.length}` : ''}.`]
          for (const session of value.sessions) {
            const state = session.running ? 'running' : session.blank ? 'blank' : 'idle'
            lines.push(`${session.sessionId}${session.pinned === true ? ' [pinned]' : ''} ${state}${session.updatedAt !== undefined ? ` at=${compactUtc(session.updatedAt)}` : ''}${session.title !== undefined ? ` ${JSON.stringify(session.title)}` : ''}${session.cwd !== undefined ? ` cwd=${session.cwd}` : ''}`)
          }
          return textBlocks(lines.join('\n'))
        }
        const queue = value.queue ?? { count: 0, items: [] }
        const lines = [
          `${value.sessionId}${value.title !== undefined ? ` ${JSON.stringify(value.title)}` : ''}${value.pinned === true ? ' [pinned]' : ''}${value.archived === true ? ' [archived]' : ''}: ${value.running ? 'running' : 'not running'}${value.active ? ' (agent active)' : ''}`,
          `cursor ${value.cursor ?? 'n/a'}; pending input: ${(value.pendingInput ?? []).join(', ') || 'none'}; queued: ${queue.count}`,
        ]
        for (const item of queue.items) lines.push(`queued ${item.placement ?? ''} ${item.preview}`)
        return textBlocks(lines.join('\n'))
      },
    },
    async execute(args, exec) {
      const input = argumentsObject(args)
      const sessionId = optionalString(input, 'sessionId')
      const pinnedFilter = optionalBoolean(input, 'pinned')
      const archivedInput = optionalBoolean(input, 'archived')
      const archivedFilter = archivedInput ?? false
      const lastActiveBefore = optionalInteger(input, 'lastActiveBefore', { min: 0, label: 'lastActiveBefore (epoch milliseconds)' })
      const signal = exec?.signal
      if (sessionId !== undefined) {
        if (pinnedFilter !== undefined || archivedInput !== undefined || lastActiveBefore !== undefined) throw new Error('pinned, archived and lastActiveBefore filter the session list; remove them when sessionId selects one session')
        const state = await sessionController.state({ sessionId }, signal)
        const pinned = pinnedOf(workspaceRegistry)
        const archived = archivedOf(workspaceRegistry)
        let title
        try {
          title = titleFromObservation(await sessionQuery.readTitleSnapshot(sessionId, signal))
        } catch { /* the title is advisory; state is the answer */ }
        return {
          sessionId,
          ...(title !== undefined ? { title } : {}),
          pinned: pinned.has(sessionId),
          archived: archived.has(sessionId),
          running: state?.running === true,
          active: state?.active === true,
          ...(Number.isSafeInteger(state?.cursor) ? { cursor: state.cursor } : {}),
          pendingInput: Array.isArray(state?.pendingInput) ? state.pendingInput : [],
          queue: projectQueue(state?.queue, limits),
        }
      }
      const list = await sessionController.list({}, signal)
      const pinned = pinnedOf(workspaceRegistry)
      const archived = archivedOf(workspaceRegistry)
      const items = (Array.isArray(list?.items) ? list.items : [])
        .filter(summary => archived.has(summary.sessionId) === archivedFilter)
        .filter(summary => pinnedFilter === undefined || pinned.has(summary.sessionId) === pinnedFilter)
        .filter(summary => lastActiveBefore === undefined || (typeof summary.updatedAt === 'number' && summary.updatedAt < lastActiveBefore))
      const truncated = items.length > limits.statusListLimit
      const shown = items.slice(0, limits.statusListLimit)
      let titleResults = []
      try {
        titleResults = await sessionQuery.readTitleSnapshots(shown.map(summary => summary.sessionId), signal)
      } catch { /* titles are advisory; the list is the answer */ }
      return {
        count: items.length,
        truncated,
        ...(pinnedFilter !== undefined ? { pinnedFilter } : {}),
        ...(archivedInput !== undefined ? { archivedFilter } : {}),
        ...(lastActiveBefore !== undefined ? { lastActiveBefore } : {}),
        sessions: shown.map((summary, index) => summaryItem(summary, titleOfTitleResult(titleResults[index]), pinned.has(summary.sessionId))),
      }
    },
  }

  const sessionRead = {
    name: 'session_read',
    description: 'Read one session: identity (title, working directory, storage path, event count) plus one message-aligned history page in chronological order. Reach older pages with beforeSeq set to the returned nextBeforeSeq. Message text is bounded and every truncation is marked.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Session to read.' },
        maxMessages: integer(1, limits.readMaxMessages, `Message budget for the page. Default ${limits.readDefaultMessages}, at most ${limits.readMaxMessages}.`),
        beforeSeq: integer(0, undefined, 'Read the page strictly before this sequence number (backward cursor from a previous page). Omit for the latest page.'),
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          title: { type: 'string' },
          cwd: { type: 'string' },
          createdAt: { type: 'integer' },
          parentSessionId: { type: 'string' },
          agentPreset: { type: 'string' },
          storagePath: { type: 'string', description: 'On-disk location of the session log, when known.' },
          storageKind: { type: 'string' },
          eventCount: { type: 'integer' },
          sizeBytes: { type: 'integer' },
          formatStatus: { type: 'string' },
          page: {
            type: 'object',
            properties: {
              records: { type: 'array', items: { type: 'object' } },
              hasMore: { type: 'boolean' },
              nextBeforeSeq: { type: 'integer', description: 'Oldest sequence number in this page; pass it as beforeSeq to read the next older page. Absent when the page is empty.' },
              textTruncated: { type: 'boolean' },
            },
            required: ['records', 'hasMore'],
          },
        },
        required: ['sessionId', 'page'],
      },
      render: (_args, value) => {
        const lines = [`session ${value.sessionId}${value.title !== undefined ? ` ${JSON.stringify(value.title)}` : ''}`]
        if (value.cwd !== undefined) lines.push(`cwd: ${value.cwd}`)
        if (value.storagePath !== undefined) lines.push(`log: ${value.storagePath}`)
        if (value.eventCount !== undefined) lines.push(`events: ${value.eventCount}`)
        for (const record of value.page?.records ?? []) lines.push(recordLine(record))
        const page = value.page ?? {}
        if (page.textTruncated === true) lines.push('[later messages on this page have text omitted; lower maxMessages]')
        if (page.hasMore === true) lines.push(`older content remains; read it with beforeSeq ${page.nextBeforeSeq}`)
        return textBlocks(lines.join('\n'))
      },
    },
    async execute(args, exec) {
      const input = argumentsObject(args)
      const sessionId = requiredString(input, 'sessionId')
      const signal = exec?.signal
      const maxMessages = optionalInteger(input, 'maxMessages', { min: 1, max: limits.readMaxMessages }) ?? limits.readDefaultMessages
      const beforeSeq = optionalInteger(input, 'beforeSeq', { min: 0 })
      let stat
      if (sessionPersistence !== undefined && sessionPersistence !== null) {
        stat = await sessionPersistence.stat(sessionId, { signal })
        if (stat === undefined) throw new Error(`session not found: ${sessionId}`)
      }
      const page = await sessionController.events({
        address: { kind: 'session', sessionId },
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
        maxMessages,
      }, signal)
      const entries = Array.isArray(page?.records) ? page.records : []
      const projected = projectEventEntries(entries, limits)
      let title
      let header = stat?.header
      try {
        const observation = await sessionQuery.readTitleSnapshot(sessionId, signal)
        header = observation?.session ?? header
        title = titleFromObservation(observation)
      } catch { /* the title is advisory; the page is the answer */ }
      const nextBeforeSeq = entries.length > 0 && Number.isSafeInteger(page?.cursor) ? page.cursor : null
      return {
        sessionId,
        ...(title !== undefined ? { title } : {}),
        ...(header !== undefined ? headerInfo(header) : {}),
        ...(stat !== undefined ? statInfo(stat) : {}),
        page: {
          records: projected.records,
          hasMore: page?.hasMore === true,
          nextBeforeSeq,
          textTruncated: projected.textTruncated,
        },
      }
    },
    timeoutMs: limits.slowToolTimeoutMs,
  }

  const sessionPrompt = {
    name: 'session_prompt',
    description: 'Deliver one user prompt to a session; the session resumes if needed. queue mode (default) waits for the current turn to end; steer mode interrupts it. The result only acknowledges delivery: collect the reply with session_wait.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Session that receives the prompt.' },
        text: { type: 'string', description: 'Prompt text delivered as one user message.' },
        mode: { type: 'string', enum: ['queue', 'steer'], description: 'queue waits for the current turn; steer interrupts it. Default queue.' },
        timeZone: { type: 'string', description: 'IANA time zone label attached to the delivery. Optional.' },
      },
      required: ['sessionId', 'text'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          accepted: { type: 'boolean' },
          sessionId: { type: 'string' },
          mode: { type: 'string', enum: ['queue', 'steer'] },
        },
        required: ['accepted', 'sessionId', 'mode'],
      },
      render: (_args, value) => textBlocks(`Prompt accepted by session ${value.sessionId} (mode: ${value.mode}).`),
    },
    async execute(args, exec) {
      const input = argumentsObject(args)
      const sessionId = requiredString(input, 'sessionId')
      const text = requiredString(input, 'text')
      if (text.length > limits.promptMaxChars) throw new Error(`text exceeds ${limits.promptMaxChars} characters`)
      const mode = optionalString(input, 'mode')
      if (mode !== undefined && mode !== 'queue' && mode !== 'steer') throw new Error('mode must be "queue" or "steer"')
      const timeZone = optionalString(input, 'timeZone')
      await sessionController.prompt({
        requestId: newRequestId(),
        sessionId,
        mode: mode ?? 'queue',
        content: [{ type: 'text', text }],
        ...(timeZone !== undefined ? { clientTimeZone: timeZone } : {}),
      }, exec?.signal)
      return { accepted: true, sessionId, mode: mode ?? 'queue' }
    },
    timeoutMs: limits.slowToolTimeoutMs,
    isConcurrencySafe: () => false,
  }

  const sessionWait = {
    name: 'session_wait',
    description: 'Wait for one session to settle: until it is idle, requires input, or the wait times out. Returns the stop reason, live state, and bounded new message output since afterSeq.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Session to wait for.' },
        timeoutMs: integer(1000, limits.waitMaxTimeoutMs, `Maximum wait in milliseconds. Default ${limits.waitDefaultTimeoutMs}, at most ${limits.waitMaxTimeoutMs}.`),
        afterSeq: integer(0, undefined, 'Only include output events after this sequence number. Omit to let the session decide the window.'),
        maxMessages: integer(1, limits.readMaxMessages, `Maximum messages in the returned output window. Default ${limits.readDefaultMessages}, at most ${limits.readMaxMessages}.`),
      },
      required: ['sessionId'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          reason: { type: 'string', enum: ['idle', 'input-required', 'timeout'] },
          state: {
            type: 'object',
            properties: {
              running: { type: 'boolean' },
              active: { type: 'boolean' },
              cursor: { type: 'integer' },
              pendingInput: { type: 'array', items: { type: 'string' } },
              queueCount: { type: 'integer' },
            },
          },
          output: {
            type: 'object',
            properties: {
              records: { type: 'array', items: { type: 'object' } },
              truncated: { type: 'boolean' },
              textTruncated: { type: 'boolean' },
            },
            required: ['records'],
          },
        },
        required: ['sessionId', 'reason', 'state', 'output'],
      },
      render: (_args, value) => {
        const lines = [
          `session ${value.sessionId}: ${value.reason === 'input-required' ? 'waiting for input' : value.reason}; ${value.state?.running ? 'running' : 'not running'}; cursor ${value.state?.cursor ?? 'n/a'}`,
        ]
        if ((value.state?.pendingInput ?? []).length > 0) lines.push(`pending input: ${value.state.pendingInput.join(', ')}`)
        for (const record of value.output?.records ?? []) lines.push(recordLine(record))
        const output = value.output ?? {}
        if (output.textTruncated === true) lines.push('[later messages have text omitted; narrow afterSeq or maxMessages]')
        if (output.truncated === true) lines.push('[output window truncated]')
        return textBlocks(lines.join('\n'))
      },
    },
    async execute(args, exec) {
      const input = argumentsObject(args)
      const sessionId = requiredString(input, 'sessionId')
      const timeoutMs = optionalInteger(input, 'timeoutMs', { min: 1000, max: limits.waitMaxTimeoutMs }) ?? limits.waitDefaultTimeoutMs
      const afterSeq = optionalInteger(input, 'afterSeq', { min: 0 })
      const maxMessages = optionalInteger(input, 'maxMessages', { min: 1, max: limits.readMaxMessages }) ?? limits.readDefaultMessages
      const value = await sessionController.wait({
        sessionId,
        timeoutMs,
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        maxMessages,
      }, exec?.signal)
      const output = value?.output ?? {}
      const projected = projectEventEntries(output.records, limits)
      const state = value?.state ?? {}
      return {
        sessionId,
        reason: typeof value?.reason === 'string' ? value.reason : 'idle',
        state: {
          running: state.running === true,
          active: state.active === true,
          ...(Number.isSafeInteger(state.cursor) ? { cursor: state.cursor } : {}),
          pendingInput: Array.isArray(state.pendingInput) ? state.pendingInput : [],
          queueCount: projectQueue(state.queue, limits).count,
        },
        output: {
          records: projected.records,
          truncated: output.truncated === true,
          textTruncated: projected.textTruncated,
        },
      }
    },
    timeoutMs: limits.waitToolTimeoutMs,
  }

  const sessionsUnarchive = {
    name: 'sessions_unarchive',
    description: 'Restore archived sessions to workspace grouping surfaces by id. Idempotent: an id that is not archived succeeds without changes, and an id whose session is gone still resolves.',
    parameters: {
      type: 'object',
      properties: {
        sessionIds: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true, description: 'Ids of the sessions to unarchive.' },
      },
      required: ['sessionIds'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          requested: { type: 'integer' },
          unarchived: { type: 'integer' },
          failed: { type: 'integer' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                sessionId: { type: 'string' },
                status: { type: 'string', enum: ['unarchived', 'failed'] },
                error: { type: 'string', description: 'Failure reason, present only for failed ids.' },
              },
              required: ['sessionId', 'status'],
            },
          },
        },
        required: ['requested', 'unarchived', 'failed', 'results'],
      },
      render: (_args, value) => {
        const lines = [`Restored ${value.unarchived}/${value.requested} session(s).`]
        for (const result of value.results ?? []) {
          if (result.status === 'failed') lines.push(`failed ${result.sessionId}: ${result.error}`)
        }
        return textBlocks(lines.join('\n'))
      },
    },
    async execute(args) {
      const input = argumentsObject(args)
      const sessionIds = requiredSessionIds(input)
      const results = []
      for (const sessionId of sessionIds) {
        try {
          await workspaceRegistry.unarchiveSession(sessionId)
          results.push({ sessionId, status: 'unarchived' })
        } catch (error) {
          results.push({ sessionId, status: 'failed', error: messageOf(error) })
        }
      }
      const failed = results.filter(result => result.status === 'failed').length
      return { requested: sessionIds.length, unarchived: results.length - failed, failed, results }
    },
    timeoutMs: limits.slowToolTimeoutMs,
    isConcurrencySafe: () => false,
  }

  return [sessionCreate, sessionsArchive, sessionStatus, sessionRead, sessionPrompt, sessionWait, sessionsUnarchive]
}
