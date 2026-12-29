window.__ModuleLoader__.load({
  id: "@veewo/dsh-better-tasks",
  factory: requireModule => {
    const EMPTY_QUEUE = Object.freeze({ schemaVersion: 1, revision: 0, sessionIds: Object.freeze([]), updatedAt: '' })

    function validQueue(value) {
      return value !== null && typeof value === 'object' && value.schemaVersion === 1 &&
        Number.isSafeInteger(value.revision) && value.revision >= 0 && Array.isArray(value.sessionIds) &&
        value.sessionIds.every(id => typeof id === 'string' && id !== '') &&
        new Set(value.sessionIds).size === value.sessionIds.length && typeof value.updatedAt === 'string'
    }
    function ownedQueue(value) {
      if (!validQueue(value)) throw new Error('better-tasks: Host returned an invalid task order')
      return Object.freeze({ ...value, sessionIds: Object.freeze([...value.sessionIds]) })
    }
    function createClientSource(initial) {
      let snapshot = initial
      const listeners = new Set()
      return { getSnapshot: () => snapshot, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
        set(next) { snapshot = next; for (const fn of [...listeners]) fn() } }
    }

    /** Rank is metadata only: stale rank can never resurrect a native-unpinned Session. */
    function projectNativeTaskQueue(rank, native) {
      const archived = new Set(native?.archivedSessionIds ?? [])
      const pins = [...new Set(native?.pinnedSessionIds ?? [])].filter(id => !archived.has(id))
      const members = new Set(pins), ranked = new Set(rank.sessionIds)
      return Object.freeze({ ...rank, sessionIds: Object.freeze([
        ...pins.filter(id => !ranked.has(id)), ...rank.sessionIds.filter(id => members.has(id)),
      ]) })
    }
    async function pinRequest(method, body, signal) {
      const response = await fetch('/api/better-tasks/pins', { method, signal,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) })
      let payload
      try { payload = await response.json() } catch { payload = {} }
      return { response, payload }
    }

    /** Observe official membership; own only rank refresh, pending feedback and errors. */
    function createTaskPinsClient({ request = pinRequest, schedule = setTimeout, cancel = clearTimeout } = {}) {
      const source = createClientSource(Object.freeze({ phase: 'loading', queue: EMPTY_QUEUE,
        pendingSessionIds: Object.freeze([]), error: null, writable: false, migration: null }))
      const pending = new Map(), pinFlights = new Map()
      // Explicit creation intent only; never infer task birth from dates or history.
      // This affects display order, not official Pin membership or committed rank.
      const created = new Set(), creationFlights = new Map()
      let creationTail = Promise.resolve()
      const lifetime = new AbortController()
      let rank = EMPTY_QUEUE, native, binding, disconnect, tail = Promise.resolve()
      let started = false, disposed = false, generation = 0, loaded = false, writable = false, hasStableRank = false
      let orderError = null, warnings = [], migration = null
      let refreshPromise = null, refreshAgain = false, timer, polls = 0
      const nativeReady = () => native?.phase === 'ready'
      const publish = () => {
        if (disposed) return
        const nativeError = native?.error?.message ?? (native?.state === 'error' ? 'Native Pin service is unavailable' : null)
        const queue = projectNativeTaskQueue(rank, native)
        const front = [...created].reverse().filter(id => queue.sessionIds.includes(id))
        const displayed = front.length === 0 ? queue : Object.freeze({ ...queue,
          sessionIds: Object.freeze([...front, ...queue.sessionIds.filter(id => !created.has(id))]),
        })
        source.set(Object.freeze({ phase: nativeReady() ? 'ready' : 'loading',
          queue: displayed, pendingSessionIds: Object.freeze([...pending.keys()]),
          // Project current availability/restore state, not historical action failures.
          error: orderError ?? nativeError ?? (warnings.length ? warnings.join('; ') : null),
          writable: nativeReady() && loaded && writable, migration: migration?.status ?? null }))
      }
      const countPending = (id, delta) => {
        const count = (pending.get(id) ?? 0) + delta
        if (count > 0) pending.set(id, count); else pending.delete(id)
        publish()
      }
      const enqueue = work => {
        const next = tail.then(() => { if (disposed) throw new Error('Task pins are disposed'); return work() })
        tail = next.catch(() => {})
        return next
      }
      const stopTimer = () => { if (timer !== undefined) { cancel(timer); timer = undefined } }
      const armMigrationRefresh = () => {
        stopTimer()
        const restoring = ['pending', 'initializing', 'running'].includes(migration?.status)
        const saving = loaded && !writable && ['done', 'partial'].includes(migration?.status)
        if (!started || disposed || !(restoring || saving)) { polls = 0; return }
        if (polls >= 60) return // Native follow/focus still refresh; never poll indefinitely after a stuck migration.
        polls++
        timer = schedule(() => { timer = undefined; void refresh().catch(() => {}) }, 1000)
      }
      const adopt = payload => {
        const incoming = ownedQueue(payload.queue)
        const initializing = payload.migration?.status === 'initializing'
        if (!initializing || !hasStableRank) rank = incoming
        if (!initializing) hasStableRank = true
        loaded = true; writable = payload.writable !== false
        warnings = Array.isArray(payload.warnings) ? payload.warnings.filter(x => typeof x === 'string') : []
        migration = payload.migration ?? null
        orderError = null
        publish(); armMigrationRefresh()
        return source.getSnapshot().queue
      }
      const readOrder = async () => {
        const token = generation
        try {
          const { response, payload } = await request('GET', undefined, lifetime.signal)
          if (disposed || token !== generation) return source.getSnapshot().queue
          if (!response.ok) throw new Error(payload.message ?? `Task order read failed (${response.status})`)
          return adopt(payload)
        } catch (error) {
          if (!disposed && token === generation) { orderError = String(error?.message ?? error); writable = false; publish() }
          throw error
        }
      }
      const refresh = () => {
        if (disposed) return Promise.reject(new Error('Task pins are disposed'))
        if (binding === undefined) return Promise.resolve(source.getSnapshot().queue)
        if (refreshPromise !== null) { refreshAgain = true; return refreshPromise }
        refreshPromise = enqueue(readOrder).finally(() => {
          refreshPromise = null
          if (refreshAgain && !disposed && started && binding !== undefined) { refreshAgain = false; void refresh().catch(() => {}) }
        })
        return refreshPromise
      }
      const connectNative = (next) => {
        disconnect?.()
        if (disposed) return () => {}
        if (next?.source?.getSnapshot === undefined || typeof next?.source?.subscribe !== 'function' ||
          typeof next.pinSession !== 'function' || typeof next.unpinSession !== 'function') {
          orderError = 'Native Pin service is unavailable'; publish(); return () => {}
        }
        binding = next; generation++
        let signature, closed = false
        const observe = () => {
          if (closed || disposed) return
          const snapshot = next.source.getSnapshot()
          native = { ...snapshot, pinnedSessionIds: [...(snapshot.pinnedSessionIds ?? [])], archivedSessionIds: [...(snapshot.archivedSessionIds ?? [])] }
          const value = JSON.stringify([native.pinnedSessionIds, native.archivedSessionIds, native.phase, native.state])
          const changed = signature !== value
          signature = value; publish()
          if (changed && nativeReady() && started) void refresh().catch(() => {})
        }
        const off = next.source.subscribe(observe)
        disconnect = () => {
          if (closed) return
          closed = true; off(); stopTimer(); generation++
          if (binding === next) { binding = undefined; native = undefined; loaded = false; writable = false; publish() }
        }
        observe()
        return disconnect
      }
      const setPinned = (sessionId, pinned) => {
        if (disposed || binding === undefined) return Promise.reject(new Error('Native Pin service is unavailable'))
        const prior = pinFlights.get(sessionId)
        if (prior?.pinned === pinned) return prior.promise
        if (!pending.has(sessionId) && nativeReady() && source.getSnapshot().queue.sessionIds.includes(sessionId) === pinned) {
          return Promise.resolve(source.getSnapshot().queue)
        }
        const target = binding
        countPending(sessionId, 1)
        const promise = Promise.resolve().then(() => (pinned ? target.pinSession : target.unpinSession)(sessionId)).then(() => {
          // Native model/follow owns the result. Never force the requested boolean or
          // retry the Pin just because the separate rank service is unavailable.
          publish(); if (started) void refresh().catch(() => {})
          return source.getSnapshot().queue
        }).finally(() => {
          if (pinFlights.get(sessionId)?.promise === promise) pinFlights.delete(sessionId)
          countPending(sessionId, -1)
        })
        pinFlights.set(sessionId, { pinned, promise })
        return promise
      }
      const moveBefore = (sessionId, beforeSessionId, { front = false } = {}) => {
        countPending(sessionId, 1)
        return enqueue(async () => {
          if (!loaded || !writable) await readOrder()
          if (!writable) throw new Error('Task order is not ready or has not been saved; official Pin remains usable')
          for (let attempt = 0; attempt < 2; attempt++) {
            const queue = projectNativeTaskQueue(rank, native)
            // Creation means absolute first, so rebase its anchor after a CAS conflict.
            // Manual drag keeps its explicit anchor and does not acquire this policy.
            const before = front ? queue.sessionIds.find(id => id !== sessionId) : beforeSessionId
            if (!queue.sessionIds.includes(sessionId) || before != null && !queue.sessionIds.includes(before)) throw new Error('Task is no longer pinned')
            const { response, payload } = await request('POST', {
              action: 'move', sessionId, beforeSessionId: before ?? null, expectedRevision: rank.revision,
            }, lifetime.signal)
            if (disposed) throw new Error('Task pins are disposed')
            if (response.ok) return adopt(payload)
            const hasCurrentOrder = validQueue(payload.queue)
            if (hasCurrentOrder) adopt(payload)
            if (response.status === 409 && hasCurrentOrder) { if (!writable) break; continue }
            throw new Error(payload.message ?? `Task order write failed (${response.status})`)
          }
          throw new Error('Task order changed again; retry the move')
        }).finally(() => countPending(sessionId, -1))
      }
      const pinCreated = sessionId => {
        const prior = creationFlights.get(sessionId)
        if (prior !== undefined) return prior
        created.add(sessionId)
        // Pin still goes through the native action. The display overlay only applies
        // after official membership confirms the id, including an already-pinned blank.
        const pin = setPinned(sessionId, true)
        countPending(sessionId, 1)
        void pin.catch(() => {}) // A later creation may be waiting behind an earlier one.
        const work = creationTail.then(async () => {
          await pin
          if (disposed) throw new Error('Task pins are disposed')
          if (!hasStableRank) await refresh()
          const ids = projectNativeTaskQueue(rank, native).sessionIds
          if (!ids.includes(sessionId)) throw new Error('Task is no longer pinned')
          if (ids[0] !== sessionId) await moveBefore(sessionId, undefined, { front: true })
          return source.getSnapshot().queue
        }).finally(() => {
          created.delete(sessionId); creationFlights.delete(sessionId)
          countPending(sessionId, -1)
        })
        // Persist in creation-intent order even when native acknowledgements arrive
        // out of order. A later task stays visibly first throughout earlier commits.
        creationTail = work.catch(() => {})
        creationFlights.set(sessionId, work)
        return work
      }
      return {
        source, connectNative, refresh, setPinned, pinCreated, moveBefore,
        start() {
          started = true
          const onFocus = () => { polls = 0; void refresh().catch(() => {}) }
          if (typeof window !== 'undefined') window.addEventListener('focus', onFocus)
          if (binding !== undefined && nativeReady()) void refresh().catch(() => {})
          return () => {
            disposed = true; started = false; stopTimer(); disconnect?.(); lifetime.abort()
            if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus)
          }
        },
      }
    }

    const TASK_SETTINGS_NAMESPACE = 'better-tasks-ui'
    // 0.2 dsh-settings.describe emits ns=entry.options.id and write resolves that
    // same options.id (lib/index.js:443,502 in 0.2.0-rc.2). Inspect's qualified
    // loader id (include:better-tasks-ui) is NOT the settings namespace.
    const TASK_SETTINGS_ENTRY_ID = TASK_SETTINGS_NAMESPACE
    const TASK_DETAIL_FONT_MIN = 11
    const TASK_DETAIL_FONT_MAX = 16
    const TASK_COLUMN_LAYOUTS = Object.freeze(['auto', 'single', 'double'])
    const TASK_TITLE_EMPHASES = Object.freeze(['project', 'task'])
    /** Sidebar body the browser shows: the native session list or the task swimlane. */
    const TASK_SIDEBAR_VIEWS = Object.freeze(['native', 'tasks'])
    const DEFAULT_TASK_PREFERENCES = Object.freeze({
      detailFontSize: 13,
      defaultTodoExpanded: false,
      defaultGoalExpanded: false,
      defaultFinalExpanded: true,
      defaultInputExpanded: false,
      columnLayout: 'auto',
      titleEmphasis: 'task',
      sidebarView: 'native',
    })

    const FIELDS = new Set(Object.keys(DEFAULT_TASK_PREFERENCES))

    function decodeTaskPreferences(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
      const detailFontSize = value.detailFontSize
      const columnLayout = value.columnLayout
      const titleEmphasis = value.titleEmphasis === undefined ? DEFAULT_TASK_PREFERENCES.titleEmphasis : value.titleEmphasis
      if (!TASK_TITLE_EMPHASES.includes(titleEmphasis)) return undefined
      // Absent reads as the default, like titleEmphasis: rows written before this
      // preference existed must keep decoding.
      const sidebarView = value.sidebarView === undefined ? DEFAULT_TASK_PREFERENCES.sidebarView : value.sidebarView
      if (!TASK_SIDEBAR_VIEWS.includes(sidebarView)) return undefined
      if (!Number.isInteger(detailFontSize) || detailFontSize < TASK_DETAIL_FONT_MIN || detailFontSize > TASK_DETAIL_FONT_MAX) return undefined
      if (!TASK_COLUMN_LAYOUTS.includes(columnLayout)) return undefined
      for (const field of ['defaultTodoExpanded', 'defaultGoalExpanded', 'defaultFinalExpanded', 'defaultInputExpanded']) {
        if (typeof value[field] !== 'boolean') return undefined
      }
      return Object.freeze({
        detailFontSize,
        defaultTodoExpanded: value.defaultTodoExpanded,
        defaultGoalExpanded: value.defaultGoalExpanded,
        defaultFinalExpanded: value.defaultFinalExpanded,
        defaultInputExpanded: value.defaultInputExpanded,
        columnLayout,
        titleEmphasis,
        sidebarView,
      })
    }

    function fallbackSnapshot() {
      return Object.freeze({
        status: 'unavailable',
        value: DEFAULT_TASK_PREFERENCES,
        revision: undefined,
        writable: false,
        mode: 'memory',
      })
    }

    function createTaskPreferencesStore() {
      let snapshot = fallbackSnapshot()
      let scope
      let unsubscribe
      const listeners = new Set()

      const publish = (next) => {
        if (snapshot.status === next.status && snapshot.value === next.value && snapshot.revision === next.revision && snapshot.writable === next.writable && snapshot.mode === next.mode) return
        snapshot = Object.freeze(next)
        for (const listener of listeners) listener()
      }

      const sync = () => {
        if (scope === undefined) return publish(fallbackSnapshot())
        const source = scope.getSnapshot()
        const decoded = decodeTaskPreferences(source.value)
        publish({
          status: source.status,
          value: decoded ?? DEFAULT_TASK_PREFERENCES,
          revision: source.revision,
          // ConfigFormController may report the document's writable=true even when
          // this entry is absent. Never write defaults into an unserved namespace.
          writable: source.status === 'ready' && decoded !== undefined && source.writable === true,
          mode: source.mode,
        })
      }

      const disconnect = () => {
        unsubscribe?.()
        unsubscribe = undefined
        scope = undefined
        sync()
      }

      return Object.freeze({
        source: Object.freeze({
          getSnapshot: () => snapshot,
          subscribe(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
        }),
        connect(nextScope) {
          disconnect()
          scope = nextScope
          sync()
          unsubscribe = nextScope.subscribe(sync)
          return () => {
            if (scope !== nextScope) return
            disconnect()
          }
        },
        set(field, value) {
          if (!FIELDS.has(field)) return Promise.reject(new TypeError(`unknown Better Tasks setting: ${String(field)}`))
          if (scope === undefined || !snapshot.writable) return Promise.reject(new Error('Better Tasks settings are not writable'))
          const optimistic = decodeTaskPreferences({ ...snapshot.value, [field]: value })
          if (optimistic === undefined) return Promise.reject(new TypeError(`invalid Better Tasks setting: ${field}`))
          const writeScope = scope
          publish({ ...snapshot, value: optimistic })
          const rejected = (error) => {
            if (scope === writeScope) sync()
            throw error
          }
          let result
          try {
            result = writeScope.set(field, value)
          } catch (error) {
            return Promise.reject(error).catch(rejected)
          }
          return Promise.resolve(result).then((accepted) => {
            // 0.2 resolves false after a rejected mutation and recovery read; it does
            // not reject. Legacy settings scopes may resolve void on success.
            if (accepted === false) throw new Error('Better Tasks settings write was rejected by Host')
            return accepted
          }).catch(rejected)
        },
      })
    }

    const SIDEBAR_CHILD_SLOTS = Object.freeze([
      'sidebar.brand.mark',
      'sidebar.brand.name',
      'sidebar.toggle.badge',
      'sidebar.panellist',
      'sidebar.panellist.actions',
      'sidebar.workspaces',
      'sidebar.settings',
      'sidebar.footer.action',
      'sidebar.session.action',
    ])

    function createSidebarChildDeclarations({ iconsInFactory = false } = {}) {
      return Object.fromEntries(SIDEBAR_CHILD_SLOTS.filter(name => !iconsInFactory || name !== 'sidebar.panellist').map((name) => [name, {
        kind: name === 'sidebar.session.action' ? 'hoc'
          : name === 'sidebar.panellist' || name === 'sidebar.panellist.actions' || name === 'sidebar.footer.action' ? 'list' : 'single',
        scope: 'root',
        ...(name === 'sidebar.workspaces' && iconsInFactory ? {
          inject: { hooks: { sectionScroller: (_standard, { useSectionScroller }) => useSectionScroller } },
        } : {}),
      }]))
    }

    const ACTIVITY_RANGE_DAYS = Object.freeze({
      all: null,
      '1d': 1,
      '3d': 3,
      '7d': 7,
      '14d': 14,
    })

    const DAY_MS = 24 * 60 * 60 * 1000

    function compareStableRecency(left, right) {
      if (left.updatedAt !== right.updatedAt) return right.updatedAt - left.updatedAt
      const leftId = String(left.id)
      const rightId = String(right.id)
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
    }

    function beforeIdForTaskDrop(orderedIds, overId, half) {
      if (half !== 'before' && half !== 'after') throw new Error(`unsupported drop half: ${half}`)
      const index = orderedIds.indexOf(overId)
      if (index === -1) throw new Error(`unknown drop target: ${overId}`)
      return half === 'before' ? overId : orderedIds[index + 1] ?? null
    }

    function indexWorkspacesBySession(workspaces) {
      const index = new Map()
      for (const workspace of workspaces) {
        for (const sessionId of workspace.sessionIds) {
          if (!index.has(sessionId)) index.set(sessionId, workspace)
        }
      }
      return index
    }

    async function loadProjectAppearances(fetchImpl, url = '/api/project-appearance') {
      try {
        const response = await fetchImpl(url, { cache: 'no-store' })
        if (!response.ok) throw new Error(`appearance request failed: ${response.status}`)
        const payload = await response.json()
        if (!Array.isArray(payload.items) || !Array.isArray(payload.icons)) {
          throw new Error('appearance response is missing items or icons')
        }
        return Object.freeze({
          status: 'ready',
          items: payload.items,
          icons: payload.icons,
          colorKeys: Array.isArray(payload.colorKeys) ? payload.colorKeys : [],
        })
      } catch (error) {
        return Object.freeze({
          status: 'unavailable',
          items: [],
          icons: [],
          colorKeys: [],
          error: String(error?.message ?? error),
        })
      }
    }

    function summarizeGoal(value) {
      if (value === undefined) return Object.freeze({ availability: 'unknown' })
      if (value === null || value.goal.phase === 'complete') return Object.freeze({ availability: 'none' })
      const reason = value.goal.blockedReason
      return Object.freeze({
        availability: 'ready',
        id: value.goal.id,
        phase: value.goal.phase,
        objective: value.goal.objective,
        roundsStarted: value.roundsStarted,
        maxGoalRounds: value.goal.maxGoalRounds,
        blockedReason: reason === undefined ? undefined : Object.freeze({ code: reason.code, message: reason.message }),
      })
    }

    function summarizeTodos(value) {
      if (value === undefined) return Object.freeze({ availability: 'unknown' })
      if (value === null) return Object.freeze({ availability: 'none' })
      const counts = { pending: 0, inProgress: 0, completed: 0, total: value.length }
      const items = value.map((todo) => {
        if (todo.status === 'pending') counts.pending += 1
        else if (todo.status === 'in_progress') counts.inProgress += 1
        else if (todo.status === 'completed') counts.completed += 1
        return Object.freeze({ content: todo.content, status: todo.status })
      })
      return Object.freeze({ availability: 'ready', ...counts, items: Object.freeze(items) })
    }

    /** Warning is presentation only: keep idle actions available for stopped tasks. */
    function taskExecutionWarning(summary, pendingInteraction, catalogReady = true) {
      if (pendingInteraction != null || summary.running || !catalogReady) return null
      const execution = summary.projectionValues?.betterTasksExecution
      if (execution == null) return null // No capability / not yet hydrated is not failure.
      if (execution.phase === 'running') return { kind: 'interrupted', detail: '' }
      if (execution.phase !== 'ended') return null
      const kind = execution.outcome
      if (!['error', 'aborted', 'interrupted', 'max-tokens'].includes(kind)) return null
      return { kind, detail: typeof execution.detail === 'string' ? execution.detail : '' }
    }

    function summarizeSession(summary, pendingInteraction) {
      if (pendingInteraction !== undefined) {
        return Object.freeze({ status: 'block', interaction: pendingInteraction.kind })
      }
      if (summary.running) return Object.freeze({ status: 'running' })
      return Object.freeze({ status: 'idle' })
    }

    /**
     * Fold native live status through native subagent catalog edges, not fork ancestry.
     * Status events win over older list rows, including explicit false. Walk upward
     * once so grandchildren count even while their direct parent is idle. No retain,
     * polling, execution ownership, or inference from a persisted open turn.
     */
    function runningSessionTreeIds(list, sessionStatuses = new Map()) {
      const rows = list.byId
      const projections = list.projectionsBySession ?? {}
      const parents = new Map()
      const ids = new Set([...Object.keys(rows), ...Object.keys(projections), ...sessionStatuses.keys()])
      for (const id of ids) {
        const catalog = projections[id]?.values?.subagentCatalog ?? rows[id]?.projectionValues?.subagentCatalog
        if (!Array.isArray(catalog)) continue
        for (const child of catalog) {
          ids.add(child.id)
          if (!parents.has(child.id)) parents.set(child.id, new Set())
          parents.get(child.id).add(id)
        }
      }
      const running = new Set([...ids].filter((id) => (sessionStatuses.get(id)?.running ?? rows[id]?.running) === true))
      const queue = [...running]
      for (let index = 0; index < queue.length; index += 1) {
        for (const parent of parents.get(queue[index]) ?? []) {
          if (running.has(parent)) continue // Also bounds malformed cyclic catalogs.
          running.add(parent)
          queue.push(parent)
        }
      }
      return running
    }

    function projectTask(summary, currentId, pendingInteraction) {
      const projections = summary.projectionValues
      return Object.freeze({
        id: summary.id,
        title: summary.displayTitle ?? summary.title ?? String(summary.id),
        cwd: summary.cwd,
        updatedAt: summary.updatedAt,
        current: summary.id === currentId,
        goal: summarizeGoal(projections?.goal),
        todos: summarizeTodos(projections?.todos),
        session: summarizeSession(summary, pendingInteraction),
      })
    }

    /** Match the native 0.2 browser's main-view selection, not Agent running state. */
    function currentTaskSessionId(list, panelActive = false) {
      if (panelActive) return undefined
      const rows = Object.values(list.byId)
      // 0.2's catalog removed list.current; retention is updated as the view switches.
      // Never fall back to an obsolete current id once the new contract is present.
      if (rows.some((row) => Object.hasOwn(row, 'retainedBy'))) {
        return rows.find((row) => (row.retainedBy?.mainView ?? 0) > 0)?.id
      }
      return list.current // Retained 0.1.5 compatibility only.
    }

    /** Derive task cards in the exact Host-owned pin order. */
    function derivePinnedTasks({ list, pinnedSessionIds, pendingInteractions = new Map(), panelActive = false, sessionStatuses = new Map() }) {
      if (!Array.isArray(pinnedSessionIds)) throw new Error('pinnedSessionIds must be an array')
      const seen = new Set()
      const tasks = []
      const currentId = currentTaskSessionId(list, panelActive)
      const runningIds = runningSessionTreeIds(list, sessionStatuses)
      for (const id of pinnedSessionIds) {
        if (seen.has(id)) continue
        seen.add(id)
        const summary = list.byId[id]
        if (summary === undefined || summary.blank || summary.origin === 'subagent') continue
        tasks.push(projectTask({ ...summary, running: runningIds.has(id) }, currentId, pendingInteractions.get(id)))
      }
      return tasks
    }

    /**
     * Legacy bounded recent projection retained for compatibility tests and rollback.
     * The task UI no longer uses it as membership or ordering authority.
     */
    function deriveRecentTasks({
      list,
      archivedSessionIds = [],
      pendingInteractions = new Map(),
      activityRange = 'all',
      now = Date.now(),
      limit = 10,
    }) {
      if (!Object.hasOwn(ACTIVITY_RANGE_DAYS, activityRange)) {
        throw new Error(`unsupported activity range: ${activityRange}`)
      }
      if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('limit must be a non-negative safe integer')

      const archived = new Set(archivedSessionIds)
      const days = ACTIVITY_RANGE_DAYS[activityRange]
      const cutoff = days === null ? Number.NEGATIVE_INFINITY : now - days * DAY_MS
      const visible = []

      for (const id of list.ids) {
        const summary = list.byId[id]
        if (summary === undefined) continue
        if (summary.blank || summary.origin === 'subagent' || archived.has(summary.id)) continue
        if (summary.updatedAt < cutoff) continue
        visible.push(summary)
      }

      visible.sort(compareStableRecency)
      return visible.slice(0, limit).map((summary) => projectTask(summary, list.current, pendingInteractions.get(summary.id)))
    }

    // Keep mutations on DSH's native Session, Conversation and Goal transports.
    async function continueIdleTask({ binding, text, goals, submit, getStatus, signal }) {
      if (typeof text !== 'string' || text.trim() === '') throw new Error('Prompt cannot be empty')
      const session = binding?.session
      if (session === undefined) throw new Error('Session is unavailable')
      signal?.throwIfAborted()
      const snapshot = session.getSnapshot()
      if (snapshot.removed || snapshot.openState !== undefined && snapshot.openState !== 'open') throw new Error('Session is unavailable')
      let pending
      let running = snapshot.running
      if (getStatus !== undefined) {
        const statusSource = getStatus(session.sessionId)
        const statuses = typeof statusSource?.getSnapshot === 'function' ? statusSource.getSnapshot() : statusSource
        const status = typeof statuses?.get === 'function' ? statuses.get(session.sessionId) : statuses
        if (status === undefined || status === null || typeof status !== 'object') throw new Error('Session status is unavailable')
        running ||= status?.running === true
        pending = status?.pendingInteraction
      } else {
        // Legacy callers only. Desktop surface callers always supply the live status map.
        pending = snapshot.pendingInteraction
      }
      if (running || pending != null) throw new Error('Session is no longer idle')
      const result = submit === undefined
        ? await session.prompt([{ type: 'text', text }], 'steer', signal)
        : await submit({ session, text, signal })
      const accepted = submit === undefined ? result?.ok === true : result?.kind === 'success'
      if (!accepted) throw new Error(result?.error?.message ?? result?.text ?? 'Prompt submission failed')

      // Admission has succeeded. Goal inspection/resume failures are warnings only;
      // neither cancellation nor a CAS conflict can resend or roll back this prompt.
      try {
        let goal
        if (typeof goals?.get === 'function') {
          const current = await goals.get(session.sessionId)
          if (!current?.ok) throw new Error(current?.error?.message ?? 'Goal lookup failed')
          goal = current.value
        } else {
          // Keep the pre-0.2 direct-call contract; the surface manager supplies get().
          goal = session.projections?.faceOf('goal')?.getSnapshot()?.goal
        }
        if (goal == null || goal.phase === 'complete' || goal.phase === 'active' && goal.activation === 'armed') return { warning: null }
        if (Number.isFinite(goal.maxGoalRounds) && Number.isFinite(goal.roundsStarted) && goal.roundsStarted >= goal.maxGoalRounds) {
          return { warning: 'Goal was not resumed: its automatic continuation round budget is exhausted' }
        }
        if (typeof goals?.resume !== 'function') throw new Error('Goal service is unavailable')
        const resumed = await goals.resume(session.sessionId, { id: goal.id, revision: goal.revision })
        if (!resumed?.ok) throw new Error(resumed?.error?.message ?? 'Goal resume failed')
        return { warning: null }
      } catch (error) {
        return { warning: String(error?.message ?? error) }
      }
    }

    async function renameTaskSession({ binding, title, sessions, sessionId, signal }) {
      if (typeof title !== 'string' || title.trim() === '') throw new Error('Title cannot be empty')
      const trimmed = title.trim()
      const rename = async (current, requireOpen = false) => {
        signal?.throwIfAborted()
        if (current?.session === undefined) throw new Error('Session is unavailable')
        const snapshot = current.session.getSnapshot()
        if (snapshot.removed || requireOpen && snapshot.openState !== 'open') throw new Error('Session is unavailable')
        const result = await current.session.rename(trimmed)
        if (!result?.ok) throw new Error(result?.error?.message ?? 'Rename failed')
      }
      if (sessions !== undefined) {
        if (typeof sessionId !== 'string' || sessionId === '') throw new Error('Session is unavailable')
        const operation = async (reference) => {
          const current = await reference.ready
          if (sessions.binding(sessionId) !== current) throw new Error('Session generation changed')
          return rename(current, true)
        }
        if (typeof sessions.using === 'function') {
          return sessions.using(sessionId, { source: 'controllerOperation', signal }, operation)
        }
        if (typeof sessions.retain !== 'function') throw new Error('Session retention is unavailable')
        const reference = sessions.retain(sessionId, { source: 'controllerOperation', signal })
        try { return await operation(reference) } finally { reference.release() }
      }
      return rename(binding)
    }

    // The official skill source inserts '/name ' as a plain user-text gesture.
    // Keep this contract separate from the command menu and from the textarea UI.
    const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

    function insertSkillGesture(draft, name, start, end = start) {
      if (typeof draft !== 'string' || typeof name !== 'string' || !SKILL_NAME.test(name)) {
        throw new TypeError('invalid skill gesture')
      }
      const from = Math.max(0, Math.min(draft.length, Number.isInteger(start) ? start : draft.length))
      const to = Math.max(from, Math.min(draft.length, Number.isInteger(end) ? end : from))
      const before = draft.slice(0, from)
      const after = draft.slice(to)
      const separator = before !== '' && !/\s$/.test(before) ? ' ' : ''
      const gesture = `/${name} `
      return { text: `${before}${separator}${gesture}${after}`, caret: before.length + separator.length + gesture.length }
    }

    async function listTaskSkills(catalog, sessionId, signal) {
      if (typeof sessionId !== 'string' || sessionId === '' || typeof catalog?.list !== 'function') {
        throw new TypeError('skill catalog unavailable for session')
      }
      const result = await catalog.list({ sessionId }, signal)
      if (!result?.ok) throw new Error(result?.error?.message ?? 'skills/list failed')
      if (!Array.isArray(result.value?.skills)) throw new TypeError('invalid skills/list response')
      return result.value.skills.filter((skill) => skill && SKILL_NAME.test(skill.name))
    }

    const taskInputAbortReason = (signal) => signal?.reason ?? new Error('Input surface creation aborted')

    // A waiting caller can leave promptly without cancelling a predecessor's admitted
    // operation. The predecessor/factory keeps its own completion cleanup attached.
    function taskInputWaitWithSignal(promise, signal) {
      if (signal?.aborted) return Promise.reject(taskInputAbortReason(signal))
      if (signal === undefined) return promise
      return new Promise((resolve, reject) => {
        const onAbort = () => { cleanup(); reject(taskInputAbortReason(signal)) }
        const cleanup = () => signal.removeEventListener('abort', onAbort)
        signal.addEventListener('abort', onAbort, { once: true })
        Promise.resolve(promise).then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
      })
    }

    /** One task-owned native surface per Session, never the main composer's binding. */
    function createTaskInputManager({ getConversation, getSessions, getStatus, getGoals, isPinned }) {
      const entries = new Map()
      const drafts = new Map()
      const lifetime = new AbortController()
      let disposed = false
      const pinned = id => isPinned === undefined || isPinned(id)
      const freshGoals = {
        get: id => {
          const goals = getGoals?.()
          if (typeof goals?.get !== 'function') throw new Error('Goal service is unavailable')
          return goals.get(id)
        },
        resume: (id, ref) => {
          const goals = getGoals?.()
          if (typeof goals?.resume !== 'function') throw new Error('Goal service is unavailable')
          return goals.resume(id, ref)
        },
      }

      function close(entry) {
        if (entry.closing) return
        entry.closing = true
        // This signal closes UI/creation. The native surface retains any admitted
        // operation; its attempt signal is deliberately not replaced by this one.
        entry.controller.abort(new Error('Task input surface closed'))
        entry.handle?.dispose()
      }

      async function create(sessionId, { signal, onWarning } = {}) {
        if (typeof sessionId !== 'string' || sessionId === '') throw new Error('Session is unavailable')
        const waitingSignal = signal === undefined ? lifetime.signal : AbortSignal.any([signal, lifetime.signal])
        waitingSignal.throwIfAborted()
        if (disposed) throw new Error('Task input manager is disposed')
        while (entries.has(sessionId)) {
          const previous = entries.get(sessionId)
          if (!previous.closing) throw new Error('Task input surface is already active')
          await taskInputWaitWithSignal(previous.finished, waitingSignal)
          waitingSignal.throwIfAborted()
        }
        if (!pinned(sessionId)) { drafts.delete(sessionId); throw new Error('Task is no longer pinned') }
        const conversation = getConversation?.()
        if (typeof conversation?.input?.createSurface !== 'function') throw new Error('Native task input surface is unavailable')
        const controller = new AbortController()
        let resolveFinished
        const entry = { controller, closing: false, handle: undefined, stop: undefined, done: false,
          finished: new Promise(resolve => { resolveFinished = resolve }) }
        entries.set(sessionId, entry)
        const onAbort = () => close(entry)
        waitingSignal.addEventListener('abort', onAbort, { once: true })
        const save = () => {
          if (entries.get(sessionId) !== entry) return
          if (disposed || !pinned(sessionId)) { drafts.delete(sessionId); return }
          const text = entry.handle?.state.getSnapshot().draft
          if (typeof text === 'string') drafts.set(sessionId, text)
        }
        const finish = () => {
          if (entry.done) return
          entry.done = true
          // Preserve late native failure-restoration before removing the subscriber.
          try { save() } finally {
            try { entry.stop?.() } finally {
              waitingSignal.removeEventListener('abort', onAbort)
              if (entries.get(sessionId) === entry) entries.delete(sessionId)
              resolveFinished()
            }
          }
        }
        const creation = Promise.resolve().then(() => {
          controller.signal.throwIfAborted()
          return conversation.input.createSurface({
            sessionId, signal: controller.signal,
            ...(drafts.has(sessionId) ? { initialDraft: drafts.get(sessionId) } : {}),
            defaultSink: async ({ binding, text, signal: attemptSignal }) => {
              const sessions = getSessions?.()
              if (binding?.session?.sessionId !== sessionId || sessions?.binding(sessionId) !== binding) {
                throw new Error('Session generation changed')
              }
              const sender = getConversation?.()
              if (typeof sender?.sendSession !== 'function') throw new Error('Native Session sender is unavailable')
              const { warning } = await continueIdleTask({
                binding, text, goals: freshGoals, getStatus, signal: attemptSignal,
                submit: ({ session, text: message, signal: sendSignal }) => sender.sendSession(session, message, [], 'steer', sendSignal),
              })
              if (warning !== null) {
                // The prompt was accepted. Use only the sidebar warning channel,
                // which outlives the input view and owns dismissal/expiry.
                try { onWarning?.(warning) } catch { /* caller notification cannot fail admission */ }
              }
              return { kind: 'success' }
            },
          })
        }).then(handle => {
          entry.handle = handle
          try {
            entry.stop = handle.state.subscribe(save)
            save()
          } catch (error) {
            close(entry)
            Promise.resolve(handle.closed).then(finish, finish).catch(() => {})
            throw error
          }
          Promise.resolve(handle.closed).then(finish, finish).catch(() => {})
          if (entry.closing || waitingSignal.aborted || disposed) {
            handle.dispose()
            throw taskInputAbortReason(waitingSignal.aborted ? waitingSignal : controller.signal)
          }
          return { ...handle, dispose: () => close(entry) }
        }, error => {
          finish()
          throw error
        })
        // Race only the caller's creation wait. A late factory success is still
        // disposed above and its final restored draft collected after closed.
        return taskInputWaitWithSignal(creation, waitingSignal)
      }

      return {
        create,
        rename(sessionId, title) {
          if (disposed) return Promise.reject(new Error('Task input manager is disposed'))
          const sessions = getSessions?.()
          if (sessions === undefined) return Promise.reject(new Error('Session retention is unavailable'))
          return renameTaskSession({ sessions, sessionId, title })
        },
        dispose() {
          if (disposed) return
          disposed = true
          lifetime.abort(new Error('Task input manager is disposed'))
          for (const entry of entries.values()) close(entry)
          drafts.clear()
        },
      }
    }

    /** Transient drag transport only. Native session-reference owns citation content. */
    const SESSION_REFERENCE_MIME = 'application/x-dsh-session-reference+json'
    const MAX_PAYLOAD_BYTES = 8192

    /** File drags always remain owned by native attachment intake. */
    function isSessionReferenceDrag(transfer) {
      const types = Array.from(transfer?.types ?? [])
      return !types.includes('Files') && types.includes(SESSION_REFERENCE_MIME)
    }

    /** Read only at drop: browsers protect custom data during dragover. */
    function readSessionReferenceDrag(transfer) {
      if (!isSessionReferenceDrag(transfer)) return null
      try {
        const raw = transfer.getData(SESSION_REFERENCE_MIME)
        if (!raw || raw.length > MAX_PAYLOAD_BYTES || new TextEncoder().encode(raw).length > MAX_PAYLOAD_BYTES) return null
        const value = JSON.parse(raw)
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null
        if (Object.keys(value).length !== 2 || value.version !== 1) return null
        const id = value.sessionId
        if (typeof id !== 'string' || id === '' || id.trim() !== id || /[\u0000-\u001f\u007f]/u.test(id)) return null
        return { version: 1, sessionId: id }
      } catch { return null }
    }

    /** Publish no title/body and grant no authority; the target resolves native metadata. */
    function writeSessionReferenceDrag(transfer, sessionId, canMove = false) {
      if (!transfer || typeof sessionId !== 'string' || sessionId === '') return false
      const raw = JSON.stringify({ version: 1, sessionId })
      if (new TextEncoder().encode(raw).length > MAX_PAYLOAD_BYTES) return false
      transfer.setData(SESSION_REFERENCE_MIME, raw)
      transfer.setData('text/plain', sessionId)
      transfer.effectAllowed = canMove ? 'copyMove' : 'copy'
      return true
    }

    /** A move must belong to this owner's active source, never a foreign copy/drop. */
    function matchesSessionReferenceMove(transfer, activeId, permitted = true) {
      return permitted && typeof activeId === 'string' && readSessionReferenceDrag(transfer)?.sessionId === activeId
    }


    const name = 'dsh-better-tasks'
    // The shared question surface is optional: older/native question packages keep
    // their composer behavior without delaying sidebar, Session, or Workspace startup.
    const inject = ['slots', 'layout', 'locale']

    const NS = 'better-tasks-sidebar'
    const STYLE_ID = 'dsh-better-tasks/sidebar'
    const TASK_GRID_TWO_COLUMN_THRESHOLD = 528
    const FINAL_CACHE_KEY = 'dsh-better-tasks.final-message-cache.v1'
    /**
     * Build revision, injected by scripts/build-client.mjs as the sha256 of this
     * plugin's client-side sources. Every render-probe payload carries it: the
     * browser's localStorage is an append log, so records from earlier builds stay
     * forever and only payloads whose revision matches the delivered build count.
     */
    const BUILD_REVISION = '3a3b85fb5993e96a27a3273db5cbcf34af1ccd7cb524b5e9d3277b4787ad5549'
    /** Render probe: on by default, so a delivered build can prove the column rendered. */
    const RENDER_PROBE = true
    /** Per-render payload; rewritten on every invocation. */
    const RENDER_PROBE_KEY = 'dbt-render-probe'
    /** One-shot environment facts for the same build. */
    const RENDER_ENV_KEY = 'dbt-render-env'
    /** Cumulative call-mix ledger; survives the per-frame payload being overwritten. */
    const RENDER_LEDGER_KEY = 'dbt-render-ledger'
    /** The inner component's own throw, captured in the same fiber before it escapes. */
    const RENDER_ERROR_KEY = 'dbt-render-error'
    /** The view this plugin kept in localStorage before D1 moved it to the Config. */
    const LEGACY_VIEW_KEY = 'dsh-better-tasks.view'
    /** Set once the legacy localStorage view has been folded into the preference. */
    const VIEW_MIGRATED_KEY = 'dsh-better-tasks.view-migrated'

    let renderProbeCount = 0
    let renderBareCount = 0
    let renderReactCount = 0
    let firstBareStack = null

    /** Diagnostics must never break a render. */
    function writeStorage(key, value) {
      try { localStorage.setItem(key, value) } catch {}
    }

    /**
     * Capture the call site of a bare invocation.
     *
     * Taken while this frame is still the top of the stack, so the frames above it are
     * the caller's. This is the only way to name the path that invokes the registered
     * component outside React.
     * @returns the first 25 frames, truncated to 1500 characters.
     */
    function captureCallStack() {
      try {
        return String(new Error().stack ?? '').split('\n').slice(0, 25).join('\n').slice(0, 1500)
      } catch {
        return ''
      }
    }

    /**
     * Write one render-probe payload. Called at the very top of the guarded root,
     * BEFORE any dry-run short circuit: a guard that returns first would hide the
     * bare call this probe exists to observe, and the A/B question would stay
     * unanswered forever while looking like "did not crash".
     * @param input - the frame's observations.
     */
    function writeRenderProbe(input) {
      renderProbeCount += 1
      if (input.zeroArg) renderBareCount += 1
      if (input.hookOk && !input.zeroArg) renderReactCount += 1
      if (input.zeroArg && firstBareStack === null) firstBareStack = input.stack ?? ''
      const via = input.zeroArg && !input.hookOk ? 'bare' : (input.hookOk ? 'react' : 'unknown')
      writeStorage(RENDER_PROBE_KEY, JSON.stringify({
        revision: BUILD_REVISION,
        rendered: renderProbeCount,
        zeroArg: input.zeroArg,
        isElement: input.isElement,
        propKeys: input.propKeys,
        durationMs: input.durationMs,
        // The A/B criterion itself: a hook is legal here only on a React render
        // stack, so a failed probe means this call site is not React rendering.
        hookOk: input.hookOk,
        via,
        zeroArgCount: renderBareCount,
        // Only on a bare call, and only from the true call site.
        ...(input.zeroArg ? { stack: input.stack ?? '' } : {}),
      }))
      // One overwritten key cannot show a MIX of callers: the last frame wins, so
      // "all six were bare" and "five bare then one React render" look identical.
      // The ledger keeps the totals, making `react: 0` a provable fact.
      writeRenderLedger()
    }

    /**
     * Rewrite the cumulative ledger. Shared by the per-frame probe and the inner
     * component's throw capture, so the error count is visible in the same record.
     */
    function writeRenderLedger() {
      writeStorage(RENDER_LEDGER_KEY, JSON.stringify({
        revision: BUILD_REVISION,
        total: renderProbeCount,
        react: renderReactCount,
        bare: renderBareCount,
        zeroArgCount: renderBareCount,
        firstBareStack,
      }))
    }
    const dictionaries = {
      zh: {
        'brand.fallback': 'DSH',
        'session.new': '新会话',
        'session.new.label': '新建会话',
        'toggle.open': '打开侧边栏',
        'toggle.collapse': '收起侧边栏',
        'panels.label': '全局面板',
        'panels.more': '更多',
        'panels.unpin': '取消固定 {name}',
        'view.native': '会话',
        'view.tasks': '任务',
        'tasks.goal': 'Goal',
        'tasks.todo': 'Todo',
        'tasks.todoCompleted': '已完成',
        'tasks.todoInProgress': '进行中',
        'tasks.todoPending': '待处理',
        'tasks.empty': '还没有置顶会话',
        'tasks.orderRestoring': '正在恢复任务顺序…',
        'tasks.pinMigration': '正在合并已有置顶任务…',
        'tasks.expandGoal': '展开 Goal',
        'tasks.collapseGoal': '收起 Goal',
        'tasks.expandTodo': '展开 Todo',
        'tasks.collapseTodo': '收起 Todo',
        'tasks.final': 'Final',
        'tasks.expandFinal': '展开 Final message',
        'tasks.collapseFinal': '收起 Final message',
        'tasks.finalLoading': '正在读取 Final message…',
        'tasks.finalNone': '没有 Final message',
        'tasks.finalError': 'Final message 读取失败',
        'tasks.finalRetry': '重试',
        'tasks.finalTruncated': '内容已截断',
        'tasks.copyCode': '复制代码',
        'tasks.copiedCode': '已复制',
        'tasks.footnotes': '脚注',
        'tasks.unpin': '从任务中移除',
        'tasks.continue': '继续任务',
        'tasks.continueDefault': '继续',
        'tasks.inputLoading': '正在打开输入框…',
        'tasks.inputSearch': '搜索技能或指令…',
        'tasks.inputEmpty': '未找到匹配的技能或指令',
        'tasks.inputCatalogError': '部分项目加载失败，请收起后重试',
        'tasks.retryInput': '重试',
        'tasks.expandInput': '展开续行输入栏',
        'tasks.collapseInput': '收起续行输入栏',
        'tasks.goalResumeWarning': '消息已发送，但 Goal 恢复失败',
        'tasks.dismissWarning': '关闭提醒',
        'tasks.send': '发送',
        'tasks.add': '添加',
        'tasks.skillSearch': '搜索技能',
        'tasks.skillLoading': '正在加载…',
        'tasks.skillEmpty': '没有匹配的技能',
        'tasks.skillUnavailable': '技能列表暂不可用',
        'tasks.rename': '重命名会话',
        'tasks.renameAction': '重命名',
        'tasks.actionUnavailable': '当前会话状态已变化，请重试',
        'tasks.runningAria': '运行中',
        'tasks.blockAria': '等待交互',
      'tasks.answer': '去回答',
      'tasks.questionLoading': '正在加载问题选项…',
      'tasks.answerHint': '打开该会话的问题面板',
      'tasks.answerFailed': '没能打开问题面板，请打开会话作答',
        'tasks.idleAria': '空闲',
        'tasks.connectionWarning': '连接尚未恢复，任务状态可能不是最新的。',
        'tasks.execution.error': '执行失败',
        'tasks.execution.aborted': '执行已停止',
        'tasks.execution.interrupted': '执行已中断',
        'tasks.execution.max-tokens': '执行已中断 · 达到输出上限',
        'tasks.appearanceUnavailable': '项目外观暂不可用',
        'tasks.unknown': '未知',
        'tasks.none': '无',
        'tasks.editAppearance': '设置项目图标和颜色',
        'tasks.appearanceTitle': '项目外观',
        'tasks.iconSearch': '搜索图标',
        'tasks.cancel': '取消',
        'tasks.save': '保存',
        'settings.nav': '任务视图',
        'settings.title': '任务视图',
        'settings.description': '自定义任务卡投影的显示方式。修改会立即生效。',
        'settings.fontSize': '详情正文字号',
        'settings.fontSizeHint': '影响 Todo、Goal、Final 的展开正文及任务卡问题区。',
        'settings.titleEmphasis': '任务卡名称强调',
        'settings.titleEmphasis.project': '强调项目名',
        'settings.titleEmphasis.task': '强调任务名',
        'settings.titleEmphasisHint': '仅调整项目名与任务名的字号、字重和主次色。',
        'settings.defaultExpansion': '默认展开',
        'settings.todoExpanded': 'Todo',
        'settings.goalExpanded': 'Goal',
        'settings.finalExpanded': 'Final',
        'settings.inputExpanded': '快速消息栏',
        'settings.expansionHint': '默认值适用于未手动调整的内容。Goal 换目标、Todo 换目标或清单内容、Final 和快速消息栏进入新空闲周期时恢复默认；仅进度变化不重置 Todo。当前正在浏览的任务进入新空闲周期时不自动展开 Final；手动展开仍有效。快速消息栏仅在空闲卡片的 Final 展开时显示。',
        'settings.columns': '任务列布局',
        'settings.columns.auto': '自动',
        'settings.columns.single': '单列',
        'settings.columns.double': '双列',
        'settings.columnsHint': '自动模式在侧边栏宽度大于 528px 时使用双列。',
        'settings.loading': '正在读取设置…',
        'settings.unavailable': '设置暂不可用，当前使用默认值。',
        'settings.readOnly': '当前连接只读。',
        'settings.writeFailed': '保存失败，已恢复 Host 设置。',
        'time.now': '刚刚',
        'time.minutes': '{n}分钟',
        'time.hours': '{n}小时',
        'time.days': '{n}天',
        'time.months': '{n}个月',
        'time.years': '{n}年',
      },
      en: {
        'brand.fallback': 'DSH',
        'session.new': 'New Session',
        'session.new.label': 'New session',
        'toggle.open': 'Open sidebar',
        'toggle.collapse': 'Collapse sidebar',
        'panels.label': 'Global panels',
        'panels.more': 'More',
        'panels.unpin': 'Unpin {name}',
        'view.native': 'Sessions',
        'view.tasks': 'Tasks',
        'tasks.goal': 'Goal',
        'tasks.todo': 'Todo',
        'tasks.todoCompleted': 'Completed',
        'tasks.todoInProgress': 'In progress',
        'tasks.todoPending': 'Pending',
        'tasks.empty': 'No pinned sessions yet',
        'tasks.orderRestoring': 'Restoring task order…',
        'tasks.pinMigration': 'Importing existing pinned tasks…',
        'tasks.expandGoal': 'Expand Goal',
        'tasks.collapseGoal': 'Collapse Goal',
        'tasks.expandTodo': 'Expand Todo',
        'tasks.collapseTodo': 'Collapse Todo',
        'tasks.final': 'Final',
        'tasks.expandFinal': 'Expand final message',
        'tasks.collapseFinal': 'Collapse final message',
        'tasks.finalLoading': 'Loading final message…',
        'tasks.finalNone': 'No final message',
        'tasks.finalError': 'Failed to load final message',
        'tasks.finalRetry': 'Retry',
        'tasks.finalTruncated': 'Content truncated',
        'tasks.copyCode': 'Copy code',
        'tasks.copiedCode': 'Copied',
        'tasks.footnotes': 'Footnotes',
        'tasks.unpin': 'Unpin task',
        'tasks.continue': 'Continue task',
        'tasks.continueDefault': 'Continue',
        'tasks.inputLoading': 'Opening input…',
        'tasks.inputSearch': 'Search skills or commands…',
        'tasks.inputEmpty': 'No matching skills or commands',
        'tasks.inputCatalogError': 'Some items could not load. Close and reopen to retry.',
        'tasks.retryInput': 'Retry',
        'tasks.expandInput': 'Expand follow-up input',
        'tasks.collapseInput': 'Collapse follow-up input',
        'tasks.goalResumeWarning': 'Message sent, but Goal resume failed',
        'tasks.dismissWarning': 'Dismiss notice',
        'tasks.send': 'Send',
        'tasks.add': 'Add',
        'tasks.skillSearch': 'Search skills',
        'tasks.skillLoading': 'Loading…',
        'tasks.skillEmpty': 'No matching skills',
        'tasks.skillUnavailable': 'Skills are unavailable',
        'tasks.rename': 'Rename session',
        'tasks.renameAction': 'Rename',
        'tasks.actionUnavailable': 'Session state changed; please try again',
        'tasks.runningAria': 'Running',
        'tasks.blockAria': 'Waiting for interaction',
      'tasks.answer': 'Go answer',
      'tasks.questionLoading': 'Loading question options…',
      'tasks.answerHint': 'Open this Session’s question panel',
      'tasks.answerFailed': 'Could not open the question panel — open the Session to answer',
        'tasks.idleAria': 'Idle',
        'tasks.connectionWarning': 'Waiting for connection. Task status may be out of date.',
        'tasks.execution.error': 'Execution failed',
        'tasks.execution.aborted': 'Execution stopped',
        'tasks.execution.interrupted': 'Execution interrupted',
        'tasks.execution.max-tokens': 'Execution stopped · token limit reached',
        'tasks.appearanceUnavailable': 'Project appearance is unavailable',
        'tasks.unknown': 'Unknown',
        'tasks.none': 'None',
        'tasks.editAppearance': 'Set project icon and color',
        'tasks.appearanceTitle': 'Project appearance',
        'tasks.iconSearch': 'Search icons',
        'tasks.cancel': 'Cancel',
        'tasks.save': 'Save',
        'settings.nav': 'Task View',
        'settings.title': 'Task View',
        'settings.description': 'Customize how task-card projections are displayed. Changes apply immediately.',
        'settings.fontSize': 'Detail text size',
        'settings.fontSizeHint': 'Affects expanded Todo, Goal, and Final text, plus task-card questions.',
        'settings.titleEmphasis': 'Task card name emphasis',
        'settings.titleEmphasis.project': 'Emphasize project',
        'settings.titleEmphasis.task': 'Emphasize task',
        'settings.titleEmphasisHint': 'Changes only the project and task name size, weight, and color.',
        'settings.defaultExpansion': 'Default expansion',
        'settings.todoExpanded': 'Todo',
        'settings.goalExpanded': 'Goal',
        'settings.finalExpanded': 'Final',
        'settings.inputExpanded': 'Quick message bar',
        'settings.expansionHint': 'Defaults apply where no manual choice exists. Goal resets for a new goal; Todo for a new goal or list contents; Final and the quick message bar for a new idle cycle. Progress-only changes keep Todo choices. The currently browsed task does not automatically open Final for a new idle cycle; manual opening still works. The quick message bar appears only on idle cards with Final expanded.',
        'settings.columns': 'Task columns',
        'settings.columns.auto': 'Auto',
        'settings.columns.single': 'Single',
        'settings.columns.double': 'Double',
        'settings.columnsHint': 'Auto uses two columns when the sidebar is wider than 528px.',
        'settings.loading': 'Loading settings…',
        'settings.unavailable': 'Settings are unavailable; defaults are active.',
        'settings.readOnly': 'This connection is read-only.',
        'settings.writeFailed': 'Save failed; Host settings were restored.',
        'time.now': 'now',
        'time.minutes': '{n}min',
        'time.hours': '{n}h',
        'time.days': '{n}d',
        'time.months': '{n}mo',
        'time.years': '{n}y',
      },
    }

    // Single numeric source for sidebar presentation; upstream semantic tokens stay native.
    const SIDEBAR_LAYOUT = Object.freeze({
      newSessionHeight: 38, newSessionFontSize: 14, newSessionLineHeight: 22,
      iconTarget: 34, railTarget: 36, iconSize: 18, unpinTarget: 18,
      navigationGap: 4, maxNavigationRows: 2, tooltipDelayMs: 500,
    })

    const css = `
    .dbt-sidebar{--dbt-pad:12px;--dsh-sidebar-inline-padding:8px;--dsh-sidebar-row-padding:12px;--dsh-sidebar-label-gap:6px;--dsh-sidebar-paint-inset:3px;--dbt-nav-target:${SIDEBAR_LAYOUT.iconTarget}px;--dbt-rail-target:${SIDEBAR_LAYOUT.railTarget}px;--dbt-nav-gap:${SIDEBAR_LAYOUT.navigationGap}px;--dbt-nav-rows:${SIDEBAR_LAYOUT.maxNavigationRows};--dbt-new-height:${SIDEBAR_LAYOUT.newSessionHeight}px;--dbt-new-font:${SIDEBAR_LAYOUT.newSessionFontSize}px;--dbt-new-line-height:${SIDEBAR_LAYOUT.newSessionLineHeight}px;--dbt-unpin-target:${SIDEBAR_LAYOUT.unpinTarget}px;box-sizing:border-box;width:100%;height:100%;min-height:0;display:flex;flex-direction:column;gap:8px;padding:10px var(--dbt-pad);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);overflow:hidden}
    .dbt-sidebar[data-wide="false"]{--dbt-pad:8px;align-items:center;padding-inline:8px}
    .dbt-brand-row{width:100%;height:32px;display:flex;align-items:center;gap:6px;flex:none}
    .dbt-brand,.dbt-icon-button,.dbt-new-session,.dbt-panel-row{border:0;font:inherit;color:inherit;cursor:pointer}
    .dbt-brand{min-width:0;display:flex;align-items:center;gap:8px;flex:1;background:transparent;padding:0 4px;text-align:left}
    .dbt-brand-mark,.dbt-panel-glyph,.dbt-rail-mark{display:inline-flex;align-items:center;justify-content:center;flex:none}
    .dbt-brand-name,.dbt-panel-label,.dbt-new-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .dbt-brand-name{font-weight:650}
    .dbt-icon-button{corner-shape:round;width:28px;height:28px;color:var(--dsw-alias-label-secondary);border:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;padding:0;background:transparent;flex:none}
    .dbt-icon-button:hover,.dbt-panel-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .dbt-sidebar[data-wide="false"] .dbt-brand-row{height:36px}
    .dbt-sidebar[data-wide="false"] .dbt-icon-button{width:36px;height:36px;color:var(--dsw-alias-label-primary)}
    .dbt-sidebar[data-wide="false"] .dbt-toggle .dbt-panel-icon{display:none}
    .dbt-sidebar[data-wide="false"] .dbt-toggle:hover .dbt-panel-icon{display:inline}
    .dbt-sidebar[data-wide="false"] .dbt-toggle:hover .dbt-rail-mark{display:none}
    /* Desktop collapses this column to zero, not to the browser's icon rail.
       Match the native sidebar's Windows caption affordances instead of changing
       the layout owner or forcing a phantom rail width. */
    html[data-windows-titlebar] .dbt-sidebar .dbt-toggle{position:fixed;top:calc((var(--dsh-windows-titlebar-height) - 28px) / 2);left:12px;z-index:30;width:28px;height:28px;-webkit-app-region:no-drag}
    html[data-windows-titlebar] .dbt-sidebar[data-wide="false"] .dbt-brand-row{height:0}
    html[data-windows-titlebar] .dbt-sidebar[data-wide="false"]{padding:0}
    html[data-windows-titlebar] .dbt-sidebar[data-wide="false"] .dbt-toggle .dbt-panel-icon{display:inline}
    html[data-windows-titlebar] .dbt-sidebar .dbt-toggle .dbt-rail-mark{display:none}
    html[data-windows-titlebar] .dbt-sidebar[data-wide="false"] .dbt-new-session{position:fixed;top:calc((var(--dsh-windows-titlebar-height) - 28px) / 2);left:48px;z-index:30;width:28px;height:28px;margin:0;padding:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);-webkit-app-region:no-drag}
    html[data-windows-titlebar] .dbt-sidebar[data-wide="false"] .dbt-new-session:hover{background:var(--dsw-alias-interactive-bg-hover)}
    html[data-windows-titlebar] .dbt-sidebar[data-wide="false"] .dbt-panel-list,html[data-windows-titlebar] .dbt-sidebar[data-wide="false"] .dbt-workspaces,html[data-windows-titlebar] .dbt-sidebar[data-wide="false"] .dbt-foot{display:none}
    html[data-windows-titlebar]:has(.dbt-sidebar[data-wide="false"]){--dsh-windows-menu-start:84px}
    .dbt-shell-leading{display:flex;align-items:center;gap:8px;-webkit-app-region:no-drag}
    /* Native New Session tokens; the rc.3 HOC anchor is display:contents.
       The row owns spacing, so optional actions sit beside (not inside) the button. */
    .dbt-new-session-row{width:calc(100% - 8px);min-width:0;display:flex;align-items:center;gap:6px;flex:none;margin:0 4px}
    .dbt-new-session{container-type:inline-size;position:relative;flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:center;gap:0;width:auto;height:var(--dbt-new-height);padding:8px 12px;margin:0;box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font-size:var(--dbt-new-font);font-weight:500;line-height:var(--dbt-new-line-height);cursor:pointer;overflow:hidden}
    .dbt-new-session:hover{background:var(--dsw-alias-button-floating-hover)}
    .dbt-new-label-mask{flex:1;min-width:0}
    .dbt-new-content{display:flex;width:100cqw;align-items:center;justify-content:center;gap:6px}
    .dbt-new-content>svg{flex:none}
    .dbt-new-label{max-width:200px;overflow:hidden;white-space:nowrap}
    .dbt-new-shortcut{opacity:0;display:inline-flex;flex:none;pointer-events:none;font-weight:400}
    .dbt-new-session:is(:hover,:focus-visible) .dbt-new-shortcut{opacity:1}
    .dbt-new-session:is(:hover,:focus-visible) .dbt-new-label-mask:has(+.dbt-new-shortcut){overflow:hidden;mask-image:linear-gradient(to right,black calc(100% - 16px),transparent)}
    html[data-platform="darwin"] .dbt-new-session{background:var(--dsw-specific-sidebar-glass-fill)}
    html[data-platform="darwin"] .dbt-new-session:hover{background:var(--dsw-specific-sidebar-glass-hover)}
    .dbt-sidebar[data-wide="false"] .dbt-new-session-row{width:36px;flex-direction:column;align-items:center;gap:4px;margin:0}
    .dbt-sidebar[data-wide="false"] .dbt-new-session{flex:none;width:36px;height:36px;justify-content:center;padding:0;margin:0;border-color:transparent;border-radius:var(--dsw-radius-md);background:transparent}
    .dbt-sidebar[data-wide="false"] .dbt-new-session:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .dbt-panel-list{width:100%;display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;gap:var(--dbt-nav-gap);flex:none;max-height:calc(var(--dbt-nav-target)*var(--dbt-nav-rows) + var(--dbt-nav-gap)*(var(--dbt-nav-rows) - 1));overflow-y:auto;overflow-x:hidden;padding-block:3px;scrollbar-width:thin}
    .dbt-panel-row{width:var(--dbt-nav-target);height:var(--dbt-nav-target);flex:none;border:0;border-radius:var(--dsw-radius-md);display:inline-flex;align-items:center;justify-content:center;padding:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
    .dbt-panel-row:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .dbt-panel-row[aria-current="page"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-brand-primary)}
    .dbt-panel-glyph{display:inline-flex;align-items:center;justify-content:center}
    .dbt-panel-entry{position:relative;display:inline-flex;flex:none}
    .dbt-toggle{position:relative}
    .dbt-panel-trailing{position:absolute;inset-inline-end:0;top:0;display:inline-flex;pointer-events:none}
    .dbt-panel-entry:has(.dbt-panel-unpin):is(:hover,:focus-within) .dbt-panel-trailing{opacity:0}
    .dbt-region-panel[data-view="native"]{container-type:size}
    .dbt-panel-unpin{position:absolute;top:-3px;right:-3px;z-index:1;width:var(--dbt-unpin-target);height:var(--dbt-unpin-target);border:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;padding:0;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);cursor:pointer;opacity:0;pointer-events:none}
    .dbt-panel-entry:is(:hover,:focus-within) .dbt-panel-unpin{opacity:1;pointer-events:auto}
    .dbt-panel-unpin:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
    .dbt-panel-more-anchor{display:inline-flex;flex:none}
    .dbt-panel-more-menu{min-width:220px}
    .dbt-sidebar[data-wide="false"] .dbt-panel-list{flex-direction:column;flex-wrap:nowrap;max-height:30%}
    .dbt-sidebar[data-wide="false"] .dbt-panel-row{width:var(--dbt-rail-target);height:var(--dbt-rail-target)}
    .dbt-panel-row:focus-visible,.dbt-panel-unpin:focus-visible,.dbt-new-session:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
    .dbt-workspaces{width:100%;min-height:0;display:flex;flex:1;overflow:hidden}
    .dbt-foot{width:100%;display:flex;flex-direction:column;gap:4px;flex:none}
    .dbt-footer-actions,.dbt-settings{width:100%}
    .dbt-sidebar[data-wide="false"] .dbt-footer-actions,.dbt-sidebar[data-wide="false"] .dbt-settings{display:flex;justify-content:center}
    .dbt-visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
    .dbt-region-shell{width:100%;min-height:0;display:flex;flex:1;flex-direction:column;overflow:hidden}
    .dbt-view-tabs{display:grid;grid-template-columns:1fr 1fr;gap:2px;padding:0 4px;border-bottom:1px solid var(--dsw-alias-border-l1);background:transparent;flex:none}
    .dbt-view-tab{height:30px;margin:0 0 -1px;border:1px solid transparent;border-radius:8px 8px 0 0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px}
    .dbt-view-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
    .dbt-view-tab[aria-selected="true"]{border-color:var(--dsw-alias-border-l1);border-bottom-color:var(--dsw-alias-bg-layer-2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:none}
    .dbt-region-panel{min-width:0;min-height:0;display:flex;flex-direction:column;flex:1;overflow:hidden;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-top:0;border-radius:0 0 10px 10px;padding:6px}
    .dbt-task-view{min-height:0;display:flex;flex:1;flex-direction:column;gap:7px;overflow:hidden}
    .dbt-task-list{min-height:0;flex:1;overflow-y:auto;overflow-x:hidden;display:grid;grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;align-content:start;align-items:start;gap:7px;padding:2px}
    .dbt-task-list[data-columns="2"]{display:flex;align-items:flex-start}
    .dbt-task-column{min-width:0;flex:1;display:flex;flex-direction:column;gap:7px}
    .dbt-task-card{--dbt-task-tone:var(--dsw-alias-label-primary);--dbt-task-bg:var(--dsw-alias-bg-layer-1);--dbt-unpin-color:color-mix(in srgb,var(--dbt-task-bg) 80%,var(--dbt-task-tone));--dbt-task-border:color-mix(in srgb,currentColor 10%,transparent);--dbt-task-border-selected:color-mix(in srgb,var(--dsw-alias-brand-primary) 72%,var(--dsw-alias-label-primary));position:relative;box-sizing:border-box;width:100%;min-width:0;border:1px solid var(--dbt-task-border);border-radius:11px;background:var(--dbt-task-bg);padding:9px;display:flex;flex-direction:column;gap:8px;cursor:pointer;box-shadow:none}
    .dbt-task-card[data-state="idle"]{--dbt-task-border:color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent);--dbt-task-border-selected:color-mix(in srgb,var(--dsw-alias-label-primary) 34%,transparent);--dbt-task-bg:color-mix(in srgb,var(--dsw-alias-label-primary) 3%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-card[data-state="running"]{--dbt-task-tone:var(--dsw-alias-success,#1f9d62);--dbt-task-border:color-mix(in srgb,var(--dsw-alias-success,#1f9d62) 24%,transparent);--dbt-task-border-selected:color-mix(in srgb,var(--dsw-alias-success,#1f9d62) 58%,transparent);--dbt-task-bg:color-mix(in srgb,var(--dsw-alias-success,#1f9d62) 12%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-card[data-state="block"]{--dbt-block-yellow:#d2aa00;--dbt-task-tone:var(--dbt-block-yellow);--dbt-task-border:color-mix(in srgb,var(--dbt-block-yellow) 34%,transparent);--dbt-task-border-selected:color-mix(in srgb,var(--dbt-block-yellow) 72%,var(--dsw-alias-label-primary));--dbt-task-bg:color-mix(in srgb,var(--dbt-block-yellow) 18%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-card[data-current="true"]{border-color:var(--dbt-task-border-selected);box-shadow:none;--dbt-task-bg:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-card[data-current="true"][data-state="running"]{--dbt-task-bg:color-mix(in srgb,var(--dsw-alias-success,#1f9d62) 17%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-card[data-current="true"][data-state="block"]{--dbt-task-bg:color-mix(in srgb,var(--dbt-block-yellow) 23%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-card[data-execution-warning]{--dbt-task-tone:var(--dsw-alias-state-error-primary);--dbt-task-border:color-mix(in srgb,var(--dsw-alias-state-error-primary) 24%,transparent);--dbt-task-border-selected:color-mix(in srgb,var(--dsw-alias-state-error-primary) 58%,transparent);--dbt-task-bg:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-card[data-current="true"][data-execution-warning]{--dbt-task-bg:color-mix(in srgb,var(--dsw-alias-state-error-primary) 17%,var(--dsw-alias-bg-layer-1))}
    .dbt-task-error-icon{flex:none;color:var(--dsw-alias-state-error-primary)}
    .dbt-task-card[data-drop="before"]:before,.dbt-task-card[data-drop="after"]:after{content:"";position:absolute;z-index:2;left:8px;right:8px;height:2px;border-radius:2px;background:var(--dsw-alias-brand-primary);pointer-events:none}
    .dbt-task-card[data-drop="before"]:before{top:1px}.dbt-task-card[data-drop="after"]:after{bottom:1px}
    .dbt-task-list[data-columns="2"] .dbt-task-card[data-drop="before"]:before,.dbt-task-list[data-columns="2"] .dbt-task-card[data-drop="after"]:after{top:8px;bottom:8px;width:2px;height:auto}
    .dbt-task-list[data-columns="2"] .dbt-task-card[data-drop="before"]:before{left:1px;right:auto}.dbt-task-list[data-columns="2"] .dbt-task-card[data-drop="after"]:after{left:auto;right:1px}
    .dbt-task-title-row{display:flex;align-items:center;gap:7px;min-width:0}
    .dbt-task-open{min-width:0;flex:1;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer;padding:0}
    .dbt-task-project{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:680;line-height:19px}
    .dbt-task-session-line{display:flex;align-items:center;gap:5px;min-width:0;margin-top:1px}
    .dbt-task-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-secondary)}
    .dbt-task-rename{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;font-weight:680;text-align:left;cursor:pointer;padding:0}
    .dbt-task-list[data-title-emphasis="task"] .dbt-task-project{font-size:11px;font-weight:400;line-height:16px;color:var(--dsw-alias-label-secondary)}
    .dbt-task-list[data-title-emphasis="task"] .dbt-task-rename{font-size:14px;font-weight:680;line-height:19px;color:var(--dsw-alias-label-primary)}
    .dbt-task-rename:hover{text-decoration:underline;color:var(--dsw-alias-label-primary)}
    .dbt-task-card[data-current="true"] .dbt-task-rename{color:var(--dsw-alias-label-primary);font-weight:400}
    .dbt-task-list[data-title-emphasis="task"] .dbt-task-card[data-current="true"] .dbt-task-rename{color:var(--dsw-alias-label-primary);font-weight:400}
    .dbt-continue-shell,.dbt-continue-form{cursor:text}
    .dbt-continue-form{box-sizing:border-box;display:flex;flex-direction:column;min-width:0;width:100%;border:1px solid var(--dsw-alias-border-l1);border-radius:18px;background:var(--dsw-specific-input-major);box-shadow:var(--dsw-elevation-soft)}
    .dbt-continue-form:focus-within{border-color:var(--dsw-alias-brand-primary)}
    .dbt-continue-form .dbt-action-input{min-width:0;min-height:32px;max-height:120px;resize:none;overflow-y:hidden;padding:7px 11px 5px;font-size:12px;line-height:18px;background:transparent;border:0;border-radius:18px 18px 0 0;outline:none}
    .dbt-continue-actions{box-sizing:border-box;display:flex;justify-content:space-between;align-items:center;min-height:36px;padding:1px 6px 6px}
    .dbt-continue-add{display:grid;place-items:center;flex:none;width:27px;height:27px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
    .dbt-continue-add:hover,.dbt-continue-add[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .dbt-continue-add:disabled{opacity:.4;cursor:default}
    .dbt-continue-add:focus-visible,.dbt-skill-picker button:focus-visible,.dbt-skill-picker input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
    .dbt-skill-picker{margin:0 7px 4px;padding:7px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-soft);cursor:default}
    .dbt-skill-picker input{box-sizing:border-box;width:100%;height:29px;padding:4px 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-specific-input-major);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
    .dbt-skill-results{max-height:180px;overflow-y:auto;margin-top:5px;display:flex;flex-direction:column;gap:2px}
    .dbt-skill-picker button{min-width:0;display:flex;flex-direction:column;gap:1px;width:100%;padding:5px 7px;border:0;border-radius:6px;text-align:left;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
    .dbt-skill-picker button:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .dbt-skill-picker small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;color:var(--dsw-alias-label-tertiary);font-size:11px}
    .dbt-skill-status{padding:6px;color:var(--dsw-alias-label-secondary);font-size:11px}
    .dbt-continue-send{corner-shape:round;flex:none;display:grid;place-items:center;box-sizing:border-box;width:28px;height:28px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-button-info-fill);color:#fff;cursor:pointer;transition:background-color .1s}
    .dbt-continue-send:hover:not(:disabled){background:var(--dsw-alias-button-info-hover)}
    .dbt-continue-send:disabled{opacity:.4;cursor:default}
    .dbt-continue-send:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
    .dbt-continue-error{margin-top:-4px}
    .dbt-task-time{flex:none;font-size:10px;color:var(--dsw-alias-label-tertiary)}
    .dbt-project-icon{width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;flex:none;border:0;border-radius:8px;background:var(--dsw-alias-bg-layer-2);cursor:pointer}
    .dbt-project-icon:disabled{cursor:default;opacity:.72}
    .dbt-task-unpin{width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;flex:none;padding:0;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--dbt-unpin-color);cursor:pointer;opacity:0;pointer-events:none;transition:border-color .12s ease}
    .dbt-task-unpin svg{width:14px;height:14px;flex:none}
    .dbt-task-card:hover .dbt-task-unpin,.dbt-task-card:focus-within .dbt-task-unpin,.dbt-task-unpin:focus-visible{opacity:1;pointer-events:auto}
    .dbt-task-unpin:hover{border-color:color-mix(in srgb,var(--dbt-unpin-color) 40%,transparent)}
    .dbt-task-unpin:disabled{cursor:default;opacity:.45}
    .dbt-task-projection-bar{display:flex;align-items:center;gap:5px}
    .dbt-projection-toggle{height:27px;min-width:34px;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:0;border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);cursor:pointer}
    .dbt-projection-toggle:hover,.dbt-projection-toggle[aria-expanded="true"]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
    .dbt-projection-toggle:disabled{cursor:default;opacity:.38;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2)}
    .dbt-todo-count{font-size:10px;font-variant-numeric:tabular-nums}
    .dbt-projection-details{display:flex;flex-direction:column;gap:6px;padding-top:1px}
    .dbt-projection-detail{display:grid;grid-template-columns:18px minmax(0,1fr);gap:6px;align-items:start;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 86%,transparent);padding:7px;font-size:var(--dbt-projection-font-size,13px);line-height:1.5}
    .dbt-projection-detail.dbt-final-detail{display:block;background:var(--dsw-alias-bg-layer-1);padding:10px;transition:background-color .34s ease}
    .dbt-projection-detail.dbt-final-detail[data-feedback="pending"]{background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,var(--dsw-alias-bg-layer-1));transition-duration:.22s}
    @media (prefers-reduced-motion:reduce){.dbt-projection-detail.dbt-final-detail{transition:none}}
    .dbt-final-input-toggle{box-sizing:border-box;width:calc(100% + 6px);margin:-3px;padding:8px;border:1px solid transparent;border-radius:8px;cursor:pointer;outline:none}
    .dbt-final-input-toggle:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
    .dbt-projection-detail[data-tone="blocked"]{color:var(--dsw-alias-error,#d14343)}
    .dbt-projection-copy{min-width:0;overflow-wrap:anywhere}
    .dbt-final-copy{min-width:0;overflow-wrap:anywhere}
    /* Rebind the consumed Markdown shorthands locally: BODY-derived theme tokens do
       not recompute merely because a descendant changes the content-size input. */
    .dbt-final-copy,.dbt-question-surface{--dbt-text-size:var(--dbt-projection-font-size,13px);--dbt-secondary-size:min(calc(var(--dbt-text-size) - 1px),max(13px,calc(var(--dbt-text-size) - 2px)));--dsw-font-markdown-base:400 var(--dbt-text-size)/calc(var(--dbt-text-size) + 10px) var(--dsw-font-family);--dsw-font-markdown-base-strong:600 var(--dbt-text-size)/calc(var(--dbt-text-size) + 10px) var(--dsw-font-family);--dsw-font-markdown-h1:700 calc(var(--dbt-text-size) + 7px)/calc(var(--dbt-text-size) + 16px) var(--dsw-font-family);--dsw-font-markdown-h2:700 calc(var(--dbt-text-size) + 5px)/calc(var(--dbt-text-size) + 14px) var(--dsw-font-family);--dsw-font-markdown-h3:700 calc(var(--dbt-text-size) + 4px)/calc(var(--dbt-text-size) + 12px) var(--dsw-font-family);--dsw-font-markdown-h4:600 var(--dbt-text-size)/calc(var(--dbt-text-size) + 10px) var(--dsw-font-family);--dsw-font-markdown-table:400 var(--dbt-secondary-size)/calc(var(--dbt-secondary-size) + 9px) var(--dsw-font-family);--dsw-font-markdown-table-head:500 var(--dbt-secondary-size)/calc(var(--dbt-secondary-size) + 9px) var(--dsw-font-family);--dsw-font-markdown-code:400 calc(var(--dbt-text-size) * 11 / 14)/calc(var(--dbt-text-size) * 19 / 14) var(--ds-font-family-code);--dsw-font-markdown-code-block:400 calc(var(--dbt-text-size) * 11 / 14)/calc(var(--dbt-text-size) * 19 / 14) var(--ds-font-family-code)}
    .dbt-final-copy .md-code-block,.dbt-question-surface .md-code-block{--dsl-code-block-banner-font:400 calc(var(--dbt-text-size) * 11 / 14)/calc(var(--dbt-text-size) * 18 / 14) var(--ds-font-family-code)}
    .dbt-final-copy [data-code-block-banner] > :first-child,.dbt-question-surface [data-code-block-banner] > :first-child{font-size:inherit;line-height:inherit}
    .dbt-final-copy pre,.dbt-final-copy table{max-width:100%;overflow-x:auto}
    .dbt-final-copy img{max-width:100%;height:auto}
    .dbt-final-meta{margin-top:5px;color:var(--dsw-alias-label-tertiary);font-size:10px}
    .dbt-final-retry{margin-top:5px;border:0;border-radius:6px;padding:3px 7px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);cursor:pointer}
    .dbt-question-surface{min-width:0;max-width:100%;overflow:hidden;font-size:var(--dbt-projection-font-size,13px);line-height:1.5}
    .dbt-question-notice{padding:6px 8px;color:var(--dsw-alias-warning,#a26900);font:inherit}
    .dbt-question-surface *{min-width:0}
    .dbt-task-answer{align-self:flex-start;margin:2px 0 0;padding:3px 10px;border-radius:6px;cursor:pointer;font:inherit;font-size:var(--dbt-projection-font-size,13px);line-height:1.5;color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dbt-block-yellow,#d2aa00) 18%,transparent);border:1px solid color-mix(in srgb,var(--dbt-block-yellow,#d2aa00) 45%,transparent)}
    .dbt-task-answer:hover{background:color-mix(in srgb,var(--dbt-block-yellow,#d2aa00) 28%,transparent)}
    .dbt-task-answer:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
    .dbt-todo-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px}
    .dbt-todo-item{display:grid;grid-template-columns:16px minmax(0,1fr);gap:5px;align-items:start}
    .dbt-todo-glyph{display:grid;place-items:center;flex:none;width:16px;height:16px}
    .dbt-task-empty,.dbt-task-warning{padding:10px;border-radius:9px;font-size:11px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2)}
    .dbt-task-warning{padding:6px 8px;color:var(--dsw-alias-warning,#a26900)}
    .dbt-action-warning{display:flex;align-items:flex-start;gap:8px}
    .dbt-action-warning-text{flex:1;min-width:0;overflow-wrap:anywhere}
    .dbt-action-warning-close{flex:none;display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;color:inherit;background:transparent;font:inherit;font-size:16px;cursor:pointer}
    .dbt-action-warning-close:hover,.dbt-action-warning-close:focus-visible{background:color-mix(in srgb,currentColor 12%,transparent)}
    .dbt-dialog-backdrop{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;background:color-mix(in srgb,#000 38%,transparent);padding:20px}
    .dbt-dialog{width:min(680px,92vw);max-height:min(720px,90vh);overflow:auto;border-radius:14px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 18px 60px rgba(0,0,0,.28);padding:18px;display:flex;flex-direction:column;gap:12px}
    .dbt-dialog h2{font-size:16px;margin:0}
    .dbt-dialog input{height:34px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:inherit;padding:0 10px}
    .dbt-action-input{box-sizing:border-box;width:100%;min-height:92px;resize:vertical;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:9px 10px;font:inherit}
    .dbt-action-input.dbt-rename-input{min-height:44px;height:44px;border:.5px solid var(--dsw-alias-border-l4);border-radius:22px;background:transparent;padding:7px 14px;font-size:14px;font-weight:400;line-height:22px;resize:none}
    .dbt-icon-grid{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px;max-height:360px;overflow:auto}
    .dbt-icon-choice{aspect-ratio:1;border:1px solid color-mix(in srgb,currentColor 15%,transparent);border-radius:7px;background:transparent;color:inherit;cursor:pointer;display:grid;place-items:center}
    .dbt-icon-choice[data-selected="true"]{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent)}
    .dbt-color-row{display:flex;flex-wrap:wrap;gap:7px}
    .dbt-color-choice{width:25px;height:25px;border-radius:50%;border:2px solid transparent;cursor:pointer}
    .dbt-color-choice[data-selected="true"]{outline:2px solid currentColor;outline-offset:2px}
    .dbt-dialog-actions{display:flex;justify-content:flex-end;gap:8px}
    .dbt-dialog-actions button{height:32px;border:0;border-radius:8px;padding:0 12px;cursor:pointer}
    .dbt-dialog-save{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-static-white,#fff)}
    .dbt-settings-section{width:min(680px,100%);display:flex;flex-direction:column;gap:18px;color:var(--dsw-alias-label-primary)}
    .dbt-settings-heading{display:flex;flex-direction:column;gap:5px}.dbt-settings-heading h2{margin:0;font-size:18px;line-height:1.3}.dbt-settings-heading p,.dbt-settings-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
    .dbt-settings-group{display:flex;flex-direction:column;gap:10px}.dbt-settings-group-title{font-size:14px;font-weight:650}
    .dbt-settings-card{display:flex;flex-direction:column;gap:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:14px}
    .dbt-settings-font-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center}.dbt-settings-font-options{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px}.dbt-settings-font-option{height:32px;border:0;border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);cursor:pointer;font-variant-numeric:tabular-nums}.dbt-settings-font-option[aria-pressed="true"]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-brand-primary);font-weight:650}.dbt-settings-font-option:disabled{cursor:default;opacity:.5}.dbt-settings-font-value{min-width:44px;text-align:right;font-variant-numeric:tabular-nums;font-weight:650}
    .dbt-settings-switch-row{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:30px}.dbt-settings-switch{position:relative;width:38px;height:22px;flex:none;border:0;border-radius:999px;background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-interactive-bg-hover));cursor:pointer;padding:0}.dbt-settings-switch:after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-static-white,#fff);box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .14s ease}.dbt-settings-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary)}.dbt-settings-switch[aria-checked="true"]:after{transform:translateX(16px)}.dbt-settings-switch:disabled{cursor:default;opacity:.5}
    .dbt-settings-segments{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:3px;border-radius:9px;background:var(--dsw-alias-bg-layer-2)}.dbt-settings-segments[data-options="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}.dbt-settings-segment{height:32px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}.dbt-settings-segment[aria-pressed="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 1px 3px rgba(0,0,0,.12)}.dbt-settings-segment:disabled{cursor:default;opacity:.5}
    .dbt-settings-status{border-radius:8px;padding:8px 10px;font-size:12px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
    @media (prefers-reduced-motion:no-preference){.dbt-sidebar,.dbt-panel-row,.dbt-icon-button,.dbt-task-card{transition:background-color .15s ease,color .15s ease,border-color .15s ease}}
    `

    function createSnapshotStore(initial) {
      let snapshot = initial
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set(next) {
          snapshot = next
          for (const listener of listeners) listener()
        },
      }
    }

    // One grace period per outage, even across retries and sidebar tab changes.
    function watchTaskConnection(connection, publish) {
      let timer, visible = false
      const sync = () => {
        const state = connection.getSnapshot()
        if (state === 'connecting' || state === 'disconnected') {
          if (!visible) timer ??= setTimeout(() => {
            timer = undefined
            visible = true
            publish(true)
          }, 3000)
        } else {
          clearTimeout(timer)
          timer = undefined
          if (visible) {
            visible = false
            publish(false)
          }
        }
      }
      const unsubscribe = connection.subscribe(sync)
      sync()
      return () => { unsubscribe(); clearTimeout(timer) }
    }

    // The lifetime belongs to the reporting surface, not to a sidebar tab or render.
    function createActionNoticeStore({ schedule = setTimeout, cancel = clearTimeout } = {}) {
      const source = createSnapshotStore(null)
      let timer, active = true
      const dismiss = (notice = source.getSnapshot()) => {
        if (notice === null || source.getSnapshot() !== notice) return
        cancel(timer)
        source.set(null)
      }
      return {
        source, dismiss,
        show(value, level = 'error') {
          if (!active) return
          const text = String(value?.message ?? value)
          if (text.trim() === '') return
          const notice = Object.freeze({ text, level })
          if (source.getSnapshot() !== null) cancel(timer)
          timer = schedule(() => dismiss(notice), 8000)
          source.set(notice)
        },
        attach() {
          active = true
          return () => { active = false; dismiss() }
        },
      }
    }

    // Same transient owner/lifetime as native ui-sidebar: panel launchers are not Session Pins.
    function createPanelLauncherPins() {
      const source = createSnapshotStore(Object.freeze([]))
      return {
        source,
        setPinned(id, pinned) {
          if (typeof id !== 'string' || id === '' || typeof pinned !== 'boolean' || id === 'plugins') return
          const unpinned = source.getSnapshot()
          if (pinned !== unpinned.includes(id)) return
          source.set(Object.freeze(pinned ? unpinned.filter(value => value !== id) : [...unpinned, id]))
        },
      }
    }

    function SidebarPanelIcon({ id, size, active, renderSlot }) {
      return renderSlot('sidebar.panellist', { size, active }, { only: id })
    }

    function SidebarPanelTrailing({ id, wide, active, renderSlot }) {
      return renderSlot('sidebar.panellist.trailing', { wide, active }, { only: id })
    }

    function resolveLabel(label, fallback) {
      if (typeof label === 'function') return String(label())
      return typeof label === 'string' && label !== '' ? label : fallback
    }

    function installStyles() {
      if (typeof document === 'undefined') return () => {}
      const previous = document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`)
      if (previous !== null) return () => {}
      const tag = document.createElement('style')
      tag.dataset.plugin = name
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = css
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    function element(type, props, ...children) {
      return requireModule('react').createElement(type, props, ...children)
    }

    const COLOR_HEX = Object.freeze({
      blue: '#3b82f6', cyan: '#06b6d4', green: '#22c55e', orange: '#f97316',
      pink: '#ec4899', purple: '#8b5cf6', red: '#ef4444', yellow: '#eab308',
      teal: '#14b8a6', indigo: '#6366f1', amber: '#f59e0b', slate: '#64748b', black: '#111827',
    })

    function useStoredPreference(key, fallback, allowed) {
      const React = requireModule('react')
      const [value, setValue] = React.useState(() => {
        try {
          const stored = localStorage.getItem(key)
          return stored !== null && allowed.includes(stored) ? stored : fallback
        } catch {
          return fallback
        }
      })
      React.useEffect(() => {
        writeStorage(key, value)
      }, [key, value])
      return [value, setValue]
    }

    function isProjectionExpanded(value, key, defaultExpanded) {
      return typeof value[key] === 'boolean' ? value[key] : defaultExpanded
    }

    /** Native activity is lastPromptAt; cold cache misses may fall back to createdAt. */
    function isNewFinalIdleCycle(cycles, task) {
      if (!Number.isFinite(task.updatedAt) || task.updatedAt < 0) return false
      const consumed = cycles[task.id]
      // A cold/partial/older snapshot is not evidence of another completed cycle.
      // Never lower the persisted watermark and then reset again on hydration.
      return !Number.isFinite(consumed) || task.updatedAt > consumed
    }

    function expandFinalForIdleCycles(cycles, idleTasks, value) {
      const nextCycles = { ...cycles }
      const nextExpanded = { ...value }
      let cyclesChanged = false
      let expandedChanged = false
      for (const task of idleTasks) {
        if (!isNewFinalIdleCycle(nextCycles, task)) continue
        nextCycles[task.id] = task.updatedAt
        cyclesChanged = true
        // Consume every new cycle, including the currently browsed Session. Its
        // suppression is remembered so navigation/refresh cannot open it later.
        const finalKey = `${task.id}:final`
        if (task.current === true) {
          // Explicit manual expansion wins; suppress only the automatic default.
          if (nextExpanded[finalKey] !== true && nextExpanded[finalKey] !== false) {
            nextExpanded[finalKey] = false
            expandedChanged = true
          }
        } else if (Object.hasOwn(nextExpanded, finalKey)) {
          delete nextExpanded[finalKey]
          expandedChanged = true
        }
        // Input remains subordinate to Final and starts a new disclosure cycle;
        // neither this reset nor suppression touches drafts, Todo, or Goal.
        const inputKey = `${task.id}:input`
        if (Object.hasOwn(nextExpanded, inputKey)) {
          delete nextExpanded[inputKey]
          expandedChanged = true
        }
      }
      return {
        cycles: cyclesChanged ? nextCycles : cycles,
        expanded: expandedChanged ? nextExpanded : value,
      }
    }

    function reconcileGoalExpansionCycles(cycles, goals, endedSessionIds, value) {
      const nextCycles = { ...cycles }
      const nextExpanded = { ...value }
      let cyclesChanged = false
      let expandedChanged = false
      for (const sessionId of endedSessionIds) {
        if (Object.hasOwn(nextCycles, sessionId)) {
          delete nextCycles[sessionId]
          cyclesChanged = true
        }
        const key = `${sessionId}:goal`
        if (Object.hasOwn(nextExpanded, key)) {
          delete nextExpanded[key]
          expandedChanged = true
        }
      }
      for (const goal of goals) {
        if (nextCycles[goal.id] === goal.goalId) continue
        nextCycles[goal.id] = goal.goalId
        cyclesChanged = true
        const key = `${goal.id}:goal`
        if (!Object.hasOwn(nextExpanded, key)) continue
        delete nextExpanded[key]
        expandedChanged = true
      }
      return {
        cycles: cyclesChanged ? nextCycles : cycles,
        expanded: expandedChanged ? nextExpanded : value,
      }
    }

    /** Progress-only changes do not start a new Todo disclosure lifecycle. */
    function todoExpansionCycle(task) {
      if (task.todos.availability === 'unknown' || task.goal.availability === 'unknown') return undefined
      return JSON.stringify([
        task.goal.availability === 'ready' ? task.goal.id : null,
        task.todos.availability === 'ready' ? task.todos.items.map((todo) => todo.content) : null,
      ])
    }

    function reconcileTodoExpansionCycles(cycles, tasks, value) {
      const nextCycles = { ...cycles }
      const nextExpanded = { ...value }
      let cyclesChanged = false
      let expandedChanged = false
      for (const task of tasks) {
        const cycle = todoExpansionCycle(task)
        // A temporarily unloaded projection is not the end of its lifecycle.
        if (cycle === undefined || nextCycles[task.id] === cycle) continue
        nextCycles[task.id] = cycle
        cyclesChanged = true
        const key = `${task.id}:todo`
        if (!Object.hasOwn(nextExpanded, key)) continue
        delete nextExpanded[key]
        expandedChanged = true
      }
      return {
        cycles: cyclesChanged ? nextCycles : cycles,
        expanded: expandedChanged ? nextExpanded : value,
      }
    }

    function parseFinalMessageCache(raw) {
      if (typeof raw !== 'string' || raw === '') return {}
      try {
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
        const states = {}
        for (const [sessionId, entry] of Object.entries(parsed).slice(-100)) {
          if (entry === null || typeof entry !== 'object' || entry.status !== 'ready') continue
          if (!['string', 'number'].includes(typeof entry.updatedAt)) continue
          const value = entry.value
          if (value === null || typeof value !== 'object' || value.sessionId !== sessionId) continue
          if (value.final !== null && (typeof value.final !== 'object' || typeof value.final.text !== 'string' || [...value.final.text].length > 4000)) continue
          states[sessionId] = { status: 'ready', updatedAt: entry.updatedAt, value }
        }
        return states
      } catch {
        return {}
      }
    }

    function serializeFinalMessageCache(states) {
      const ready = Object.entries(states).filter(([, entry]) => entry?.status === 'ready').slice(-100)
      return JSON.stringify(Object.fromEntries(ready))
    }

    function loadFinalMessageCache() {
      try { return parseFinalMessageCache(localStorage.getItem(FINAL_CACHE_KEY) ?? '') } catch { return {} }
    }

    function parseExpansionRecord(raw) {
      try {
        const parsed = JSON.parse(raw ?? '{}')
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
        return Object.fromEntries(Object.entries(parsed).filter(([entryKey, expanded]) => entryKey.length > 0 && typeof expanded === 'boolean').slice(-300))
      } catch {
        return {}
      }
    }

    // Desktop's dsh-app renderer uses its isolated Electron user-data storage.
    // Host Config remains the owner of defaults; this is only per-client disclosure.
    // Accessing the localStorage property itself may throw, so guard the entire read.
    function loadStoredExpansion(key, legacyKey) {
      try {
        if (typeof localStorage === 'undefined') return {}
        const current = localStorage.getItem(key)
        if (current !== null) return parseExpansionRecord(current)
        if (legacyKey === undefined) return {}
        const legacy = parseExpansionRecord(localStorage.getItem(legacyKey))
        return Object.fromEntries(Object.entries(legacy).filter(([entryKey, expanded]) => entryKey.endsWith(':todo') && expanded === true))
      } catch {
        return {}
      }
    }

    function useStoredExpansion(key, legacyKey) {
      const React = requireModule('react')
      const [value, setValue] = React.useState(() => loadStoredExpansion(key, legacyKey))
      React.useEffect(() => {
        writeStorage(key, JSON.stringify(value))
      }, [key, value])
      return [value, setValue]
    }

    function useStoredRecord(key) {
      const React = requireModule('react')
      const [value, setValue] = React.useState(() => {
        try {
          if (typeof localStorage === 'undefined') return {}
          const parsed = JSON.parse(localStorage.getItem(key) ?? '{}')
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
          // Keep at least as many cycle markers as bounded disclosure entries; a
          // missing marker must not reset a surviving manual choice on refresh.
          return Object.fromEntries(Object.entries(parsed).filter(([entryKey, cycle]) => entryKey.length > 0 && ['string', 'number'].includes(typeof cycle)).slice(-300))
        } catch {
          return {}
        }
      })
      React.useEffect(() => {
        writeStorage(key, JSON.stringify(value))
      }, [key, value])
      return [value, setValue]
    }

    function useProjectAppearanceSnapshot() {
      const React = requireModule('react')
      const [state, setState] = React.useState({ status: 'loading', items: [], icons: [], colorKeys: [] })
      const [revision, setRevision] = React.useState(0)
      React.useEffect(() => {
        let alive = true
        loadProjectAppearances((url, options) => fetch(url, options)).then((next) => {
          if (alive) setState(next)
        })
        return () => { alive = false }
      }, [revision])
      React.useEffect(() => {
        if (typeof window === 'undefined') return
        const reload = () => setRevision((value) => value + 1)
        window.addEventListener('project-appearance-changed', reload)
        return () => window.removeEventListener('project-appearance-changed', reload)
      }, [])
      return state
    }

    function renderCatalogIcon(icon, size = 18) {
      if (icon === undefined) return element(requireModule('@deepseek-ai/dsh-client-ui-primitives/client').IconFolderCloseRegular, { size })
      return element('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      }, ...icon.nodes.map(([tag, props], index) => element(tag, { ...props, key: `${tag}-${index}` })))
    }

    /** Resolve verified 0.2 Regular exports lazily; never draw approximate replacement glyphs. */
    function nativeIcon(exportName, defaultSize = 14) {
      return function NativeIcon({ size = defaultSize, ...rest }) {
        const Icon = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')[exportName]
        return element(Icon, { size, ...rest })
      }
    }

    const IconPanelLeftOutlineRegular = nativeIcon('IconPanelLeftOutlineRegular', 16)
    const IconChecklistOutlineRegular = nativeIcon('IconChecklistOutlineRegular')
    const IconChevronDownOutlineRegular = nativeIcon('IconChevronDownOutlineRegular')
    const IconChevronRightOutlineRegular = nativeIcon('IconChevronRightOutlineRegular')
    const IconGoalOutlineRegular = nativeIcon('IconGoalOutlineRegular')
    const IconSparkleRegular = nativeIcon('IconSparkleRegular')

    function renderOfficialPinIcon(size = 14) {
      const { IconPinFillRegular } = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')
      return element(IconPinFillRegular, { size })
    }

    function AppearanceDialog({ workspace, appearance, appearanceState, onClose, t }) {
      const React = requireModule('react')
      const [query, setQuery] = React.useState('')
      const [iconKey, setIconKey] = React.useState(appearance?.iconKey ?? 'folder')
      const [colorKey, setColorKey] = React.useState(appearance?.colorKey ?? 'blue')
      const [busy, setBusy] = React.useState(false)
      const notices = useActionNoticeStore()
      const colors = appearanceState.colorKeys.length > 0 ? appearanceState.colorKeys : Object.keys(COLOR_HEX)
      const needle = query.trim().toLowerCase()
      const icons = appearanceState.icons.filter((icon) => needle === '' || String(icon.label ?? icon.key).toLowerCase().includes(needle)).slice(0, 160)

      const save = async () => {
        setBusy(true)
        notices.dismiss()
        try {
          const response = await fetch('/api/project-appearance', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ workspaceId: workspace.workspaceId, iconKey, colorKey }),
          })
          if (!response.ok) throw new Error(`save failed: ${response.status}`)
          if (typeof window !== 'undefined') window.dispatchEvent(new Event('project-appearance-changed'))
          onClose()
        } catch (cause) {
          notices.show(cause)
          setBusy(false)
        }
      }

      return element('div', { className: 'dbt-dialog-backdrop', role: 'presentation', onMouseDown: (event) => { if (event.target === event.currentTarget) onClose() } },
        element('section', { className: 'dbt-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('tasks.appearanceTitle') },
          element('h2', null, `${t('tasks.appearanceTitle')} · ${workspace.title}`),
          element('input', {
            value: query,
            placeholder: t('tasks.iconSearch'),
            'aria-label': t('tasks.iconSearch'),
            onChange: (event) => setQuery(event.target.value),
          }),
          element('div', { className: 'dbt-icon-grid' }, ...icons.map((icon) => element('button', {
            key: icon.key,
            type: 'button',
            className: 'dbt-icon-choice',
            'data-selected': String(icon.key === iconKey),
            title: icon.label ?? icon.key,
            'aria-label': icon.label ?? icon.key,
            onClick: () => setIconKey(icon.key),
          }, renderCatalogIcon(icon, 21)))),
          element('div', { className: 'dbt-color-row', 'aria-label': 'Colors' }, ...colors.map((key) => element('button', {
            key,
            type: 'button',
            className: 'dbt-color-choice',
            'data-selected': String(key === colorKey),
            style: { background: COLOR_HEX[key] ?? '#64748b', color: COLOR_HEX[key] ?? '#64748b' },
            title: key,
            'aria-label': key,
            onClick: () => setColorKey(key),
          }))),
          element(ActionNotice, { notices, t }),
          element('div', { className: 'dbt-dialog-actions' },
            element('button', { type: 'button', onClick: onClose, disabled: busy }, t('tasks.cancel')),
            element('button', { type: 'button', className: 'dbt-dialog-save', onClick: save, disabled: busy || icons.length === 0 }, t('tasks.save')))))
    }

    function availabilityLabel(value, t) {
      if (value.availability === 'unknown') return t('tasks.unknown')
      if (value.availability === 'none') return t('tasks.none')
      return ''
    }

    function compactRelativeTime(updatedAt, now, t, relativeTime) {
      const { unit, n } = relativeTime(updatedAt, now)
      return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
    }

    function resolveTaskContinueText(draft, defaultText) {
      return draft.trim() === '' ? defaultText : draft
    }

    function taskContinuePlaceholder(draft, focused, defaultText) {
      return !focused && draft === '' ? defaultText : ''
    }

    function useActionNoticeStore() {
      const React = requireModule('react')
      const [notices] = React.useState(createActionNoticeStore)
      React.useEffect(() => notices.attach(), [notices])
      return notices
    }

    function ActionNotice({ notices, t }) {
      const React = requireModule('react')
      const notice = React.useSyncExternalStore(notices.source.subscribe, notices.source.getSnapshot)
      if (notice === null) return null
      const label = t('tasks.dismissWarning')
      return element('div', { className: 'dbt-task-warning dbt-action-warning' },
        element('div', { className: 'dbt-action-warning-text', role: notice.level === 'error' ? 'alert' : 'status' }, notice.text),
        element('button', { type: 'button', className: 'dbt-action-warning-close', title: label, 'aria-label': label,
          onClick: () => notices.dismiss(notice) }, '×'))
    }

    function TaskContinueInput({ sessionId, active, createTaskInput, t }) {
      const React = requireModule('react')
      const [activated, setActivated] = React.useState(active)
      const [surface, setSurface] = React.useState(null)
      const [error, setError] = React.useState('')
      const [attempt, setAttempt] = React.useState(0)
      // Hidden, never-opened cards must not open/retain every background Session.
      React.useEffect(() => { if (active) setActivated(true) }, [active])
      React.useEffect(() => {
        if (!activated) return undefined
        const controller = new AbortController()
        let owned
        setSurface(null)
        setError('')
        Promise.resolve().then(() => createTaskInput(sessionId, {
          signal: controller.signal,
        })).then((handle) => {
          owned = handle
          if (controller.signal.aborted) handle.dispose()
          else setSurface(handle)
        }).catch((cause) => {
          if (!controller.signal.aborted) setError(String(cause?.message ?? cause))
        })
        return () => { controller.abort(); owned?.dispose() }
      }, [activated, sessionId, createTaskInput, attempt])
      const rejectSessionDrop = (event) => {
        if (!isSessionReferenceDrag(event.dataTransfer)) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'none'
      }
      return element('div', { className: 'dbt-continue-host', 'data-no-card-drag': true, draggable: false,
        onDragOverCapture: rejectSessionDrop,
        onDropCapture: rejectSessionDrop,
        onDragStart: (event) => event.preventDefault(),
        onClick: (event) => {
          if (event.target?.closest?.('button,a,input,textarea,select,[role="dialog"],[role="listbox"],[role="option"],[data-input-popup],[contenteditable="true"]')) return
          if (active) surface?.input.focus()
        },
      }, surface === null ? (error === ''
        ? activated ? element('div', { role: 'status' }, t('tasks.inputLoading')) : null
        : element('div', { className: 'dbt-task-warning', role: 'alert' }, error,
          element('button', { type: 'button', onClick: () => setAttempt(value => value + 1) }, t('tasks.retryInput'))))
        : element(surface.View, {
          className: 'dbt-continue-form', disabled: !active,
          placeholder: t('tasks.continueDefault'), defaultText: t('tasks.continueDefault'), submitLabel: t('tasks.send'),
          inputLabel: t('tasks.continue'), addLabel: t('tasks.add'), searchLabel: t('tasks.inputSearch'),
          emptyLabel: t('tasks.inputEmpty'), errorLabel: t('tasks.inputCatalogError'),
        }))
    }

    function TaskQuestionCard({ target, createTaskQuestion, fontSize, revealQuestion, canRevealQuestion, t }) {
      const React = requireModule('react')
      const [handle, setHandle] = React.useState(null)
      const [error, setError] = React.useState('')
      const [attempt, setAttempt] = React.useState(0)
      React.useEffect(() => {
        const controller = new AbortController()
        let owned
        setHandle(null); setError('')
        Promise.resolve().then(() => createTaskQuestion({
          sessionId: target.sessionId, requestKey: target.requestKey, callId: target.callId, signal: controller.signal,
        })).then(value => {
          owned = value
          if (controller.signal.aborted) value.dispose()
          else setHandle(value)
        }).catch(cause => { if (!controller.signal.aborted) setError(String(cause?.message ?? cause)) })
        return () => { controller.abort(); owned?.dispose() }
      }, [target.sessionId, target.requestKey, target.callId, createTaskQuestion, attempt])
      const fallback = () => typeof target.callId === 'string' && canRevealQuestion()
        ? element('button', { type: 'button', className: 'dbt-task-answer', onClick: event => {
          event.stopPropagation()
          revealQuestion(target.sessionId, target.callId)
        } }, t('tasks.answer')) : null
      if (handle !== null) return element(TaskQuestionView, { handle, fontSize, fallback, t, retry: () => setAttempt(value => value + 1) })
      if (error === '') return element('div', { role: 'status', className: 'dbt-question-notice' }, t('tasks.questionLoading'))
      return element('div', { role: 'alert', className: 'dbt-question-notice' }, error,
        element('button', { type: 'button', className: 'dbt-task-answer', onClick: () => setAttempt(value => value + 1) }, t('tasks.retryInput')), fallback())
    }

    function TaskQuestionView({ handle, fontSize, fallback, t, retry }) {
      const React = requireModule('react')
      const state = React.useSyncExternalStore(listener => handle.state.subscribe(listener), () => handle.state.getSnapshot())
      if (state.phase === 'closed') return null
      if (state.phase === 'unsupported') return fallback()
      if (state.phase === 'error') return element('div', { className: 'dbt-question-notice', role: 'alert' }, state.message ?? t('tasks.answerFailed'),
        element('button', { type: 'button', className: 'dbt-task-answer', onClick: retry }, t('tasks.retryInput')), fallback())
      if (state.phase === 'waiting') return element('div', { className: 'dbt-question-notice', role: 'status' }, t('tasks.questionLoading'), fallback())
      return element(handle.View, { fontSize })
    }

    function TaskActionDialog({ action, onClose, onSubmit, t }) {
      const React = requireModule('react')
      const { Modal, Button } = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')
      const [draft, setDraft] = React.useState(action.title)
      const [busy, setBusy] = React.useState(false)
      const notices = useActionNoticeStore()
      const composing = React.useRef(false)
      const selectRenameInput = React.useCallback((node) => {
        if (node === null) return
        node.focus()
        node.select()
      }, [])
      const close = () => { if (!busy) onClose() }
      const submit = async () => {
        if (busy || draft.trim() === '') return
        setBusy(true)
        notices.dismiss()
        try { await onSubmit(action, draft); onClose() }
        catch (cause) { notices.show(cause); setBusy(false) }
      }
      const inputProps = {
        className: 'dbt-action-input dbt-rename-input',
        value: draft,
        'aria-label': t('tasks.rename'),
        ref: selectRenameInput,
        disabled: busy,
        onChange: (event) => { setDraft(event.target.value); notices.dismiss() },
        onCompositionStart: () => { composing.current = true },
        onCompositionEnd: () => { composing.current = false },
        onKeyDown: (event) => {
          if (event.key === 'Enter' && !event.shiftKey && !composing.current && !event.nativeEvent?.isComposing) {
            event.preventDefault()
            submit()
          }
        },
      }
      return element(Modal, {
        open: true,
        onClose: close,
        closeLabel: t('tasks.cancel'),
        title: t('tasks.rename'),
        footer: element(React.Fragment, null,
          element(Button, { variant: 'outline', disabled: busy, onClick: close }, t('tasks.cancel')),
          element(Button, { variant: 'primary', disabled: busy || draft.trim() === '', onClick: submit }, t('tasks.renameAction'))),
      },
      element('input', inputProps),
      element(ActionNotice, { notices, t }))
    }

    function shouldToggleFinalInput(target) {
      return !target?.closest?.('a')
    }

    function isTaskCardFinalShortcutTarget(target) {
      return !target?.closest?.('[data-no-card-drag],button,a,input,textarea,select,[contenteditable="true"],[role="button"],[role="switch"]')
    }

    /** A card gesture reads only the existing bounded, pinned-only Final endpoint. */
    function createCardFinalExpansionController({ getTask, getCached, isExpanded, readFinal, onReady, expand, collapse }) {
      const pending = new Map()
      let disposed = false
      const eligible = (task) => task?.session.status === 'idle'
      const validPayload = (id, value) => value?.sessionId === id &&
        (value.final === null || typeof value.final?.text === 'string')
      const hasFinal = (value) => typeof value.final?.text === 'string' && value.final.text.trim() !== ''
      const cancel = (id) => {
        const request = pending.get(id)
        if (request === undefined) return
        pending.delete(id)
        request.controller.abort()
      }
      const current = (request) => {
        const task = getTask(request.id)
        return !disposed && !request.controller.signal.aborted && pending.get(request.id) === request &&
          eligible(task) && task.updatedAt === request.updatedAt
      }
      return {
        request(id) {
          const task = getTask(id)
          if (disposed || !eligible(task)) return Promise.resolve(false)
          if (isExpanded(id)) {
            // Closing is immediate, even while a preview is loading or failed.
            // Invalidate an older read so its late response cannot reopen Final.
            cancel(id)
            collapse(id)
            return Promise.resolve(true)
          }
          const prior = pending.get(id)
          if (prior?.updatedAt === task.updatedAt) return prior.promise
          cancel(id)
          const cached = getCached(id)
          if (cached?.status === 'ready' && cached.updatedAt === task.updatedAt && validPayload(id, cached.value)) {
            if (!hasFinal(cached.value)) return Promise.resolve(false)
            expand(id)
            return Promise.resolve(true)
          }
          const request = { id, updatedAt: task.updatedAt, controller: new AbortController() }
          pending.set(id, request)
          request.promise = Promise.resolve().then(() => {
            if (!current(request)) return undefined
            return readFinal(request, request.controller.signal)
          }).then((value) => {
            if (!current(request) || !validPayload(id, value)) return false
            onReady(request, value)
            if (!hasFinal(value)) return false
            // This asynchronous path only opens; it never toggles a newer choice.
            expand(id)
            return true
          }).catch(() => false).finally(() => {
            if (pending.get(id) === request) pending.delete(id)
          })
          return request.promise
        },
        cancel,
        reconcile() {
          for (const [id, request] of pending) if (!current(request)) cancel(id)
        },
        dispose() {
          disposed = true
          for (const id of pending.keys()) cancel(id)
        },
      }
    }

    const FINAL_DOUBLE_CLICK_WAIT_MS = 300

    function createFinalClickController(schedule = (callback, ms) => window.setTimeout(callback, ms), cancelTimer = (timer) => window.clearTimeout(timer), feedback = () => {}) {
      const pending = new Map()
      const cancel = (id) => {
        const timer = pending.get(id)
        if (timer === undefined) return
        cancelTimer(timer)
        pending.delete(id)
        feedback(id, false)
      }
      return {
        click(id, action) {
          const prior = pending.get(id)
          if (prior !== undefined) cancelTimer(prior)
          else feedback(id, true)
          const timer = schedule(() => {
            pending.delete(id)
            feedback(id, false)
            action()
          }, FINAL_DOUBLE_CLICK_WAIT_MS)
          pending.set(id, timer)
        },
        doubleClick(id, action) {
          if (!pending.has(id)) return false
          cancel(id)
          action()
          return true
        },
        cancel,
        dispose() {
          for (const timer of pending.values()) cancelTimer(timer)
          pending.clear()
        },
      }
    }

    function TaskSwimlane({ useSessions, useWorkspaces, useSessionStatus, useTaskConnection, usePanelInfo, useTaskPins, preferences, openSession, moveTaskBefore, unpinTask, revealQuestion, canRevealQuestion, findTaskQuestion, createTaskQuestion, twoColumns, t, submitTaskAction, createTaskInput }) {
      const React = requireModule('react')
      const {
        MarkdownText,
        StateDot,
        relativeTime,
      } = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')
      const list = useSessions((snapshot) => snapshot)
      const panelActive = usePanelInfo((info) => info.activePanelId !== null)
      const workspaces = useWorkspaces((snapshot) => snapshot)
      // 0.2 carries the pending interaction on the Session status snapshot —
      // `Map<sessionId, { running, pendingInteraction, completionUnread }>`, reached
      // through the global standard prop every slot entry receives. The 0.1.5
      // pending-interaction hook was removed in 0.2, and reading it there yielded
      // `undefined` at render time: the TypeError retired this slot entry as an
      // abdicating crash and the whole sidebar column vanished.
      const sessionStatuses = useSessionStatus((snapshot) => snapshot)
      const showConnectionWarning = useTaskConnection((snapshot) => snapshot)
      const taskPins = useTaskPins((snapshot) => snapshot)
      const pendingInteractions = React.useMemo(() => {
        const next = new Map()
        // Metadata discovery is read-only; opening history is owned by an actual card.
        for (const id of taskPins.queue.sessionIds) {
          const target = findTaskQuestion?.(id)
          if (target !== undefined) next.set(id, { ...target, key: target.requestKey })
        }
        for (const [id, status] of sessionStatuses) {
          const pending = status?.pendingInteraction
          if (pending != null) next.set(id, pending)
        }
        return next
      }, [sessionStatuses, list, taskPins.queue.sessionIds, findTaskQuestion])
      const appearanceState = useProjectAppearanceSnapshot()
      const [editingWorkspaceId, setEditingWorkspaceId] = React.useState(null)
      const [taskAction, setTaskAction] = React.useState(null)
      const [storedExpanded, setExpanded] = useStoredExpansion('dsh-better-tasks.projection-expansion.v2', 'dsh-better-tasks.projection-expansion.v1')
      const [finalAutoCycles, setFinalAutoCycles] = useStoredRecord('dsh-better-tasks.final-auto-open-cycle.v1')
      const [goalAutoCycles, setGoalAutoCycles] = useStoredRecord('dsh-better-tasks.goal-auto-open-cycle.v1')
      const [todoAutoCycles, setTodoAutoCycles] = useStoredRecord('dsh-better-tasks.todo-expansion-cycle.v1')
      const [drag, setDrag] = React.useState(null)
      const dragClickGuard = React.useRef(null)
      const dragOriginGuard = React.useRef(null)
      const [pendingFinalIds, setPendingFinalIds] = React.useState(() => new Set())
      const finalClicks = React.useRef(null)
      if (finalClicks.current === null) finalClicks.current = createFinalClickController(undefined, undefined, (id, active) => {
        setPendingFinalIds((current) => {
          if (current.has(id) === active) return current
          const next = new Set(current)
          if (active) next.add(id)
          else next.delete(id)
          return next
        })
      })
      React.useEffect(() => () => finalClicks.current.dispose(), [])

      const tasks = derivePinnedTasks({
        list,
        panelActive,
        pinnedSessionIds: taskPins.queue.sessionIds,
        pendingInteractions,
        sessionStatuses,
      })
      const taskIds = tasks.map((task) => task.id)
      const goalTasks = tasks.filter((task) => task.goal.availability === 'ready' && typeof task.goal.id === 'string').map((task) => ({ id: task.id, goalId: task.goal.id }))
      const endedGoalTaskIds = tasks.filter((task) => task.goal.availability === 'none').map((task) => task.id)
      const goalCycleKey = `${goalTasks.map((task) => `${task.id}:${task.goalId}`).join('|')}::${endedGoalTaskIds.join('|')}`
      React.useEffect(() => {
        setGoalAutoCycles((cycles) => reconcileGoalExpansionCycles(cycles, goalTasks, endedGoalTaskIds, {}).cycles)
        setExpanded((value) => reconcileGoalExpansionCycles(goalAutoCycles, goalTasks, endedGoalTaskIds, value).expanded)
      }, [goalCycleKey])
      const todoCycleKey = JSON.stringify(tasks.map((task) => [task.id, todoExpansionCycle(task)]))
      React.useEffect(() => {
        setTodoAutoCycles((cycles) => reconcileTodoExpansionCycles(cycles, tasks, {}).cycles)
        // Functional updates preserve Goal/Final changes from this same commit.
        setExpanded((value) => reconcileTodoExpansionCycles(todoAutoCycles, tasks, value).expanded)
      }, [todoCycleKey])
      const idleTasks = tasks.filter((task) => task.session.status === 'idle').map((task) => ({ id: task.id, updatedAt: task.updatedAt, current: task.current }))
      const idleCycleKey = JSON.stringify(idleTasks)
      // Resolve BEFORE effects: display, lazy reads and manual gesture checks must
      // agree on current-cycle suppression, without a flash or an eager Final read.
      const expanded = expandFinalForIdleCycles(finalAutoCycles, idleTasks, storedExpanded).expanded
      React.useEffect(() => {
        const unseen = idleTasks.filter((task) => isNewFinalIdleCycle(finalAutoCycles, task))
        if (unseen.length === 0) return
        setFinalAutoCycles((cycles) => expandFinalForIdleCycles(cycles, unseen, {}).cycles)
        setExpanded((value) => expandFinalForIdleCycles(finalAutoCycles, unseen, value).expanded)
      }, [idleCycleKey])
      const [finalStates, setFinalStates] = React.useState(loadFinalMessageCache)
      React.useEffect(() => {
        writeStorage(FINAL_CACHE_KEY, serializeFinalMessageCache(finalStates))
      }, [finalStates])
      const finalRequests = tasks.filter((task) => {
        if (task.session.status !== 'idle' || !isProjectionExpanded(expanded, `${task.id}:final`, preferences.defaultFinalExpanded)) return false
        const cached = finalStates[task.id]
        return cached?.status !== 'ready' || cached.updatedAt !== task.updatedAt
      }).map((task) => ({ id: task.id, updatedAt: task.updatedAt }))
      const finalRequestKey = finalRequests.map((request) => `${request.id}:${request.updatedAt}`).join('|')
      const [finalRetry, setFinalRetry] = React.useState(0)
      React.useEffect(() => {
        if (finalRequests.length === 0) return undefined
        let disposed = false
        const controllers = finalRequests.map((request) => ({ request, controller: new AbortController() }))
        setFinalStates((current) => {
          const next = { ...current }
          for (const { request } of controllers) next[request.id] = { status: 'loading', updatedAt: request.updatedAt }
          return next
        })
        for (const { request, controller } of controllers) {
          fetch(`/api/better-tasks/final-message?sessionId=${encodeURIComponent(request.id)}`, { cache: 'no-store', signal: controller.signal })
            .then(async (response) => {
              const body = await response.json()
              if (!response.ok) throw new Error(body?.message ?? body?.code ?? `HTTP ${response.status}`)
              return body
            })
            .then((value) => {
              if (disposed) return
              setFinalStates((current) => current[request.id]?.updatedAt === request.updatedAt ? { ...current, [request.id]: { status: 'ready', updatedAt: request.updatedAt, value } } : current)
            })
            .catch((error) => {
              if (disposed || error?.name === 'AbortError') return
              setFinalStates((current) => current[request.id]?.updatedAt === request.updatedAt ? { ...current, [request.id]: { status: 'error', updatedAt: request.updatedAt, message: String(error?.message ?? error) } } : current)
            })
        }
        return () => {
          disposed = true
          for (const { controller } of controllers) controller.abort()
        }
      }, [finalRequestKey, finalRetry])
      const finalShortcutState = React.useRef(null)
      finalShortcutState.current = { tasks: new Map(tasks.map((task) => [task.id, task])), finalStates, expanded, preferences, finalAutoCycles }
      const cardFinalRequests = React.useRef(null)
      React.useEffect(() => {
        const changeFinalDisclosure = (id, visible) => {
          const snapshot = finalShortcutState.current
          const task = snapshot.tasks.get(id)
          if (task?.session.status !== 'idle') return
          finalClicks.current.cancel(id)
          const idleTask = { id, updatedAt: task.updatedAt, current: task.current }
          // Commit the same lifecycle and effective state the gesture observed;
          // otherwise a not-yet-persisted background cycle could erase manual close.
          setFinalAutoCycles((cycles) => expandFinalForIdleCycles(cycles, [idleTask], {}).cycles)
          setExpanded((current) => {
            const resolved = expandFinalForIdleCycles(snapshot.finalAutoCycles, [idleTask], current).expanded
            return resolved[`${id}:final`] === visible ? resolved : { ...resolved, [`${id}:final`]: visible }
          })
        }
        const operation = createCardFinalExpansionController({
          getTask: (id) => finalShortcutState.current.tasks.get(id),
          getCached: (id) => finalShortcutState.current.finalStates[id],
          isExpanded: (id) => isProjectionExpanded(finalShortcutState.current.expanded, `${id}:final`, finalShortcutState.current.preferences.defaultFinalExpanded),
          readFinal: async (request, signal) => {
            const response = await fetch(`/api/better-tasks/final-message?sessionId=${encodeURIComponent(request.id)}`, { cache: 'no-store', signal })
            const value = await response.json()
            if (!response.ok) throw new Error(value?.message ?? value?.code ?? `HTTP ${response.status}`)
            return value
          },
          onReady: (request, value) => setFinalStates((current) => {
            const task = finalShortcutState.current.tasks.get(request.id)
            if (task?.session.status !== 'idle' || task.updatedAt !== request.updatedAt) return current
            return { ...current, [request.id]: { status: 'ready', updatedAt: request.updatedAt, value } }
          }),
          expand: (id) => changeFinalDisclosure(id, true),
          collapse: (id) => changeFinalDisclosure(id, false),
        })
        cardFinalRequests.current = operation
        return () => {
          operation.dispose()
          if (cardFinalRequests.current === operation) cardFinalRequests.current = null
        }
      }, [])
      const finalShortcutKey = JSON.stringify(tasks.map((task) => [task.id, task.session.status, task.updatedAt]))
      React.useEffect(() => { cardFinalRequests.current?.reconcile() }, [finalShortcutKey])
      const workspaceBySession = indexWorkspacesBySession(workspaces.items)
      const appearanceByWorkspace = new Map(appearanceState.items.map((item) => [item.workspaceId, item]))
      const iconByKey = new Map(appearanceState.icons.map((icon) => [icon.key, icon]))
      const editingWorkspace = workspaces.items.find((workspace) => workspace.workspaceId === editingWorkspaceId)
      const pendingMoves = new Set(taskPins.pendingSessionIds)
      const now = Date.now()
      const toggleProjection = (sessionId, key, defaultExpanded) => {
        if (key === 'final') cardFinalRequests.current?.cancel(sessionId)
        const disclosureKey = `${sessionId}:${key}`
        setExpanded((current) => {
          const resolved = key === 'final' || key === 'input'
            ? expandFinalForIdleCycles(finalAutoCycles, idleTasks, current).expanded
            : current
          return { ...resolved, [disclosureKey]: !isProjectionExpanded(resolved, disclosureKey, defaultExpanded) }
        })
      }
      const canCommitTaskDrop = (event) => drag !== null && taskIds.includes(drag.sessionId)
        && !pendingMoves.has(drag.sessionId)
        && matchesSessionReferenceMove(event.dataTransfer, drag.sessionId, taskPins.writable === true)
      const commitDrop = (overId, half) => {
        if (drag === null || taskPins.writable !== true || pendingMoves.has(drag.sessionId) || !taskIds.includes(drag.sessionId)) return
        const sessionId = drag.sessionId
        const beforeSessionId = beforeIdForTaskDrop(taskIds, overId, half)
        setDrag(null)
        if (beforeSessionId === sessionId) return
        void moveTaskBefore(sessionId, beforeSessionId).catch(() => {}) // The operation reports through the shared notice store.
      }

      return element('section', {
        className: 'dbt-task-view',
        'aria-label': t('view.tasks'),
        style: { '--dbt-projection-font-size': `${preferences.detailFontSize}px` },
      },
        showConnectionWarning ? element('div', { className: 'dbt-task-warning', role: 'status' }, t('tasks.connectionWarning')) : null,
        appearanceState.status === 'unavailable' ? element('div', { className: 'dbt-task-warning', role: 'status' }, t('tasks.appearanceUnavailable')) : null,
        taskPins.migration === 'initializing' ? element('div', { className: 'dbt-task-warning', role: 'status' }, t('tasks.orderRestoring')) : null,
        taskPins.migration === 'running' ? element('div', { className: 'dbt-task-warning', role: 'status' }, t('tasks.pinMigration')) : null,
        taskPins.error !== null ? element('div', { className: 'dbt-task-warning', role: 'status' }, taskPins.error) : null,
        tasks.length === 0 ? element('div', { className: 'dbt-task-empty' }, t('tasks.empty')) :
          element('div', {
            className: 'dbt-task-list',
            'data-columns': twoColumns ? '2' : '1',
            'data-title-emphasis': preferences.titleEmphasis,
            onDragOver: (event) => {
              if (drag === null || event.target !== event.currentTarget || taskPins.writable !== true || pendingMoves.has(drag.sessionId) || !isSessionReferenceDrag(event.dataTransfer)) return
              event.preventDefault()
              event.stopPropagation()
              event.dataTransfer.dropEffect = 'move'
              const lastId = taskIds.at(-1)
              if (lastId !== undefined && (drag.overId !== lastId || drag.half !== 'after')) setDrag({ ...drag, overId: lastId, half: 'after' })
            },
            onDrop: (event) => {
              if (event.target !== event.currentTarget || !canCommitTaskDrop(event)) return
              event.preventDefault()
              event.stopPropagation()
              const lastId = taskIds.at(-1)
              if (lastId !== undefined) commitDrop(lastId, 'after')
            },
          }, ...((cards) => twoColumns ? [
            element('div', { key: 'column-even', className: 'dbt-task-column', 'data-column': 'even' }, ...cards.filter((_, index) => index % 2 === 0)),
            element('div', { key: 'column-odd', className: 'dbt-task-column', 'data-column': 'odd' }, ...cards.filter((_, index) => index % 2 === 1)),
          ] : cards)(tasks.map((task) => {
            const workspace = workspaceBySession.get(task.id)
            const projectName = workspace?.title ?? task.cwd ?? t('tasks.unknown')
            const appearance = workspace === undefined ? undefined : appearanceByWorkspace.get(workspace.workspaceId)
            const icon = appearance === undefined ? undefined : iconByKey.get(appearance.iconKey)
            const iconColor = COLOR_HEX[appearance?.colorKey] ?? 'var(--dsw-alias-label-secondary)'
            const goalAvailable = task.goal.availability === 'ready'
            const todoAvailable = task.todos.availability === 'ready'
            const todoVisible = !todoAvailable || task.todos.total > 0
            const goalExpanded = goalAvailable && isProjectionExpanded(expanded, `${task.id}:goal`, preferences.defaultGoalExpanded)
            const todoExpanded = todoAvailable && task.todos.total > 0 && isProjectionExpanded(expanded, `${task.id}:todo`, preferences.defaultTodoExpanded)
            const finalExpanded = task.session.status === 'idle' && isProjectionExpanded(expanded, `${task.id}:final`, preferences.defaultFinalExpanded)
            const inputExpanded = finalExpanded && isProjectionExpanded(expanded, `${task.id}:input`, preferences.defaultInputExpanded)
            const finalState = finalStates[task.id]
            const pendingInteraction = pendingInteractions.get(task.id)
            const questionTarget = pendingInteraction?.kind === 'question' || pendingInteraction?.kind === 'plan-review'
              ? { sessionId: task.id, kind: pendingInteraction.kind,
                requestKey: pendingInteraction.key ?? pendingInteraction.requestKey, callId: pendingInteraction.callId }
              : undefined
            const answerCallId = questionTarget?.callId
            const inlineQuestion = questionTarget?.kind === 'question' &&
              (typeof questionTarget.requestKey === 'string' || typeof answerCallId === 'string')
            const answerable = inlineQuestion || typeof answerCallId === 'string' && canRevealQuestion()
            const goalLabel = task.goal.availability === 'ready' ? `${task.goal.phase}: ${task.goal.objective}` : availabilityLabel(task.goal, t)
            const todoLabel = task.todos.availability === 'ready' ? `${task.todos.completed}/${task.todos.total}` : availabilityLabel(task.todos, t)
            const executionWarning = taskExecutionWarning({
              ...list.byId[task.id],
              running: task.session.status === 'running',
            }, pendingInteraction, list.phase === undefined || list.phase === 'ready')
            const warningLabel = executionWarning === null ? '' : t(`tasks.execution.${executionWarning.kind}`)
            const stateLabel = executionWarning === null
              ? (task.session.status === 'block' ? t('tasks.blockAria') : task.session.status === 'running' ? t('tasks.runningAria') : t('tasks.idleAria'))
              : [warningLabel, executionWarning.detail].filter(Boolean).join('\n')
            const dropHalf = drag?.overId === task.id ? drag.half : undefined
            const detailRows = []
            if (goalExpanded) detailRows.push(element('div', {
              key: 'goal',
              className: 'dbt-projection-detail',
              'data-tone': task.goal.phase ?? task.goal.availability,
              title: goalLabel,
              'aria-label': `${t('tasks.goal')}: ${goalLabel}`,
            },
            element(IconGoalOutlineRegular, { size: 14 }),
            element('div', { className: 'dbt-projection-copy' }, task.goal.availability === 'ready' ?
              element(React.Fragment, null,
                element('div', null, task.goal.objective),
                task.goal.blockedReason === undefined ? null : element('div', { title: task.goal.blockedReason.code }, task.goal.blockedReason.message)) :
              availabilityLabel(task.goal, t))))
            if (todoExpanded) detailRows.push(element('div', {
              key: 'todo',
              className: 'dbt-projection-detail',
              title: todoLabel,
              'aria-label': `${t('tasks.todo')}: ${todoLabel}`,
            },
            element(IconChecklistOutlineRegular, { size: 14 }),
            element('div', { className: 'dbt-projection-copy' }, task.todos.availability === 'ready' ?
              element('ul', { className: 'dbt-todo-list' }, ...task.todos.items.map((todo, index) => element('li', {
                key: `${index}:${todo.content}`,
                className: 'dbt-todo-item',
                title: todo.status,
              },
              element('span', { className: 'dbt-todo-glyph', role: 'img', 'aria-label': t(todo.status === 'completed' ? 'tasks.todoCompleted' : todo.status === 'in_progress' ? 'tasks.todoInProgress' : 'tasks.todoPending') },
                element(StateDot, { state: todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'ongoing' : 'idle' })),
              element('span', null, todo.content)))) : availabilityLabel(task.todos, t))))
            if (finalExpanded) {
              let finalContent
              if (finalState === undefined || finalState.status === 'loading') {
                finalContent = t('tasks.finalLoading')
              } else if (finalState.status === 'error') {
                finalContent = t('tasks.finalError')
              } else if (finalState.value.final === null) {
                finalContent = t('tasks.finalNone')
              } else {
                finalContent = element(React.Fragment, null,
                  element('div', { className: 'dbt-final-copy' }, element(MarkdownText, {
                    text: finalState.value.final.text,
                    labels: { code: { copyLabel: t('tasks.copyCode'), copiedLabel: t('tasks.copiedCode') }, footnotes: t('tasks.footnotes') },
                  })),
                  finalState.value.truncated ? element('div', { className: 'dbt-final-meta' }, `${t('tasks.finalTruncated')} · ${finalState.value.totalCodePoints}`) : null)
              }
              detailRows.push(element('div', {
                key: 'final',
                className: 'dbt-projection-detail dbt-final-detail',
                'data-feedback': pendingFinalIds.has(task.id) ? 'pending' : undefined,
                'data-tone': finalState?.status ?? 'loading',
                'aria-label': t('tasks.final'),
              }, element('div', {
                className: 'dbt-final-input-toggle', role: 'button', tabIndex: 0,
                'data-no-card-drag': true, draggable: false,
                'aria-expanded': inputExpanded,
                'aria-label': t(inputExpanded ? 'tasks.collapseInput' : 'tasks.expandInput'),
                onClickCapture: (event) => {
                  if (!shouldToggleFinalInput(event.target)) return
                  if (event.detail === 2 && finalClicks.current.doubleClick(task.id, () => toggleProjection(task.id, 'final', preferences.defaultFinalExpanded))) {
                    event.preventDefault()
                    return
                  }
                  if (event.detail > 2) return
                  finalClicks.current.click(task.id, () => toggleProjection(task.id, 'input', preferences.defaultInputExpanded))
                },
                onKeyDown: (event) => {
                  if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
                  event.preventDefault()
                  event.stopPropagation()
                  finalClicks.current.cancel(task.id)
                  toggleProjection(task.id, 'input', preferences.defaultInputExpanded)
                },
              }, element('div', { className: 'dbt-projection-copy' }, finalContent)),
              finalState?.status === 'error' ? element('button', {
                type: 'button', className: 'dbt-final-retry', 'data-no-card-drag': true, draggable: false,
                title: finalState.message,
                onClick: () => setFinalRetry((value) => value + 1),
              }, t('tasks.finalRetry')) : null))
            }
            return element('article', {
              key: task.id,
              className: 'dbt-task-card',
              'data-session-id': task.id,
              'data-current': String(task.current),
              'data-state': task.session.status,
              'data-execution-warning': executionWarning?.kind,
              'data-drop': dropHalf,
              'aria-label': `${projectName}: ${stateLabel}`,
              title: stateLabel,
              tabIndex: 0,
              draggable: true,
              onPointerDownCapture: (event) => {
                dragOriginGuard.current = event.target?.closest?.('[data-no-card-drag]') ? task.id : null
              },
              onKeyDown: (event) => {
                if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return
                event.preventDefault()
                openSession(task.id)
              },
              onClick: (event) => {
                const fromControl = event.detail !== 0 && dragOriginGuard.current === task.id
                dragOriginGuard.current = null
                if (fromControl || event.target?.closest?.('[data-no-card-drag]') || dragClickGuard.current === task.id) return
                openSession(task.id)
                // The browser's second click is the double-click gesture. Keep the
                // first click immediate; do not re-open Final after its own body
                // double-click unmounts that control before a later dblclick event.
                if (event.detail === 2 && isTaskCardFinalShortcutTarget(event.target)) {
                  void cardFinalRequests.current?.request(task.id)
                }
              },
              onDragStart: (event) => {
                if (dragOriginGuard.current === task.id || event.target?.closest?.('[data-no-card-drag]')) {
                  dragOriginGuard.current = null
                  event.preventDefault()
                  return
                }
                const canMove = taskPins.writable === true && !pendingMoves.has(task.id)
                if (!writeSessionReferenceDrag(event.dataTransfer, task.id, canMove)) { event.preventDefault(); return }
                event.dataTransfer.setData('application/x-dsh-session', task.id)
                dragClickGuard.current = task.id
                setDrag(canMove ? { sessionId: task.id, overId: task.id, half: 'before' } : null)
              },
              onDragEnd: () => {
                setDrag(null)
                window.setTimeout(() => { if (dragClickGuard.current === task.id) dragClickGuard.current = null }, 0)
              },
              onDragOver: (event) => {
                if (drag === null || taskPins.writable !== true || pendingMoves.has(drag.sessionId) || !isSessionReferenceDrag(event.dataTransfer)) return
                event.preventDefault()
                event.stopPropagation()
                event.dataTransfer.dropEffect = 'move'
                const rect = event.currentTarget.getBoundingClientRect()
                const half = twoColumns ? (event.clientX < rect.left + rect.width / 2 ? 'before' : 'after') : (event.clientY < rect.top + rect.height / 2 ? 'before' : 'after')
                if (drag.overId !== task.id || drag.half !== half) setDrag({ ...drag, overId: task.id, half })
              },
              onDrop: (event) => {
                if (!canCommitTaskDrop(event)) return
                event.preventDefault()
                event.stopPropagation()
                commitDrop(task.id, drag.overId === task.id ? drag.half : 'before')
              },
            },
            element('div', { className: 'dbt-task-title-row' },
              element('button', {
                type: 'button',
                className: 'dbt-project-icon',
                style: { color: iconColor },
                'data-no-card-drag': true,
                draggable: false,
                disabled: workspace === undefined || appearanceState.status !== 'ready',
                title: t('tasks.editAppearance'),
                'aria-label': t('tasks.editAppearance'),
                onClick: () => setEditingWorkspaceId(workspace?.workspaceId ?? null),
              }, renderCatalogIcon(icon, 18)),
              element('div', { className: 'dbt-task-open' },
                element('span', { className: 'dbt-task-project' }, projectName),
                element('span', { className: 'dbt-task-session-line' },
                  executionWarning !== null ? element('svg', {
                    className: 'dbt-task-error-icon', width: 14, height: 14, viewBox: '0 0 24 24',
                    fill: 'none', stroke: 'currentColor', strokeWidth: 2, 'aria-hidden': true,
                  }, element('path', { d: 'M12 3 2 21h20L12 3Z', strokeLinejoin: 'round' }),
                  element('path', { d: 'M12 9v5m0 3v1' })) :
                  task.session.status === 'running' ? element(StateDot, { state: 'ongoing' }) : null,
                  element('button', { type: 'button', className: 'dbt-task-rename', 'data-no-card-drag': true, draggable: false,
                    title: t('tasks.rename'), 'aria-label': `${t('tasks.rename')}: ${task.title}`,
                    onClick: () => setTaskAction({ kind: 'rename', id: task.id, title: task.title }),
                  }, task.title),
                  element('span', { className: 'dbt-task-time' }, compactRelativeTime(task.updatedAt, now, t, relativeTime)))),
              element('button', {
                type: 'button',
                className: 'dbt-task-unpin',
                'data-no-card-drag': true,
                draggable: false,
                disabled: pendingMoves.has(task.id),
                title: t('tasks.unpin'),
                'aria-label': t('tasks.unpin'),
                'aria-pressed': true,
                onDragStart: (event) => event.preventDefault(),
                onClick: () => { void unpinTask(task.id).catch(() => {}) },
              }, renderOfficialPinIcon(14))),
            element('div', { className: 'dbt-task-projection-bar' },
              element('button', {
                type: 'button',
                className: 'dbt-projection-toggle',
                'data-no-card-drag': true,
                draggable: false,
                disabled: !goalAvailable,
                'aria-expanded': goalExpanded,
                'aria-label': t(goalExpanded ? 'tasks.collapseGoal' : 'tasks.expandGoal'),
                title: goalLabel,
                onClick: () => { if (goalAvailable) toggleProjection(task.id, 'goal', preferences.defaultGoalExpanded) },
              }, element(IconGoalOutlineRegular, { size: 14 }), element(goalExpanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { size: 14 })),
              todoVisible ? element('button', {
                type: 'button',
                className: 'dbt-projection-toggle',
                'data-no-card-drag': true,
                draggable: false,
                disabled: !todoAvailable,
                'aria-expanded': todoExpanded,
                'aria-label': t(todoExpanded ? 'tasks.collapseTodo' : 'tasks.expandTodo'),
                title: todoLabel,
                onClick: () => { if (todoAvailable) toggleProjection(task.id, 'todo', preferences.defaultTodoExpanded) },
              }, element(IconChecklistOutlineRegular, { size: 14 }), todoAvailable ? element('span', { className: 'dbt-todo-count' }, todoLabel) : null, element(todoExpanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { size: 14 })) : null,
              task.session.status !== 'idle' ? null : element('button', {
                type: 'button',
                className: 'dbt-projection-toggle',
                'data-no-card-drag': true,
                draggable: false,
                'aria-expanded': finalExpanded,
                'aria-label': t(finalExpanded ? 'tasks.collapseFinal' : 'tasks.expandFinal'),
                title: t('tasks.final'),
                onClick: () => {
                  finalClicks.current.cancel(task.id)
                  toggleProjection(task.id, 'final', preferences.defaultFinalExpanded)
                },
              }, element(IconSparkleRegular, { size: 14 }), element(finalExpanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular, { size: 14 }))),
            detailRows.length === 0 ? null : element('div', { className: 'dbt-projection-details' }, ...detailRows),
            task.session.status !== 'idle' ? null : element('div', {
              className: 'dbt-continue-shell', hidden: !inputExpanded,
              'data-no-card-drag': true, draggable: false,
              onDragStart: (event) => event.preventDefault(),
            }, element(TaskContinueInput, {
              sessionId: task.id,
              active: inputExpanded,
              createTaskInput,
              t,
            })),
            answerable ? element('div', {
              className: 'dbt-question-surface',
              'data-no-card-drag': true,
              draggable: false,
              onDragStart: (event) => event.preventDefault(),
            },
            inlineQuestion ? element(TaskQuestionCard, {
              key: `${task.id}:${questionTarget.requestKey ?? questionTarget.callId}`,
              target: questionTarget, createTaskQuestion, fontSize: preferences.detailFontSize,
              revealQuestion, canRevealQuestion, t,
            }) : element('button', {
              type: 'button',
              className: 'dbt-task-answer',
              title: t('tasks.answerHint'),
              onClick: (event) => {
                event.stopPropagation()
                revealQuestion(task.id, answerCallId)
              },
            }, t('tasks.answer'))) : null)
          }))),
        editingWorkspace !== undefined ? element(AppearanceDialog, {
          workspace: editingWorkspace,
          appearance: appearanceByWorkspace.get(editingWorkspace.workspaceId),
          appearanceState,
          onClose: () => setEditingWorkspaceId(null),
          t,
        }) : null,
        taskAction === null ? null : element(TaskActionDialog, {
          key: `${taskAction.kind}:${taskAction.id}`,
          action: taskAction,
          onClose: () => setTaskAction(null),
          onSubmit: (action, text) => {
            const current = tasks.find((item) => item.id === action.id)
            if (current === undefined || action.kind === 'continue' && current.session.status !== 'idle') throw new Error(t('tasks.actionUnavailable'))
            return submitTaskAction(action, text)
          },
          t,
        }))
    }

    function SidebarRegion({ wide, collapsed, view, setView, twoColumns, preferences, actionNotices, toggleSidebar, renderSlot, useSessions, useWorkspaces, useSessionStatus, useTaskConnection, usePanelInfo, useTaskPins, openSession, moveTaskBefore, unpinTask, revealQuestion, canRevealQuestion, findTaskQuestion, createTaskQuestion, submitTaskAction, createTaskInput, t }) {
      // Unlike the native scrolling navigation, the tabs stay fixed. Only the list scrolls.
      const [hookContext] = requireModule('react').useState(() => {
        const section = { bindScrollerRef: node => { section.current = node } }
        return { useSectionScroller: () => section }
      })
      const workspace = () => renderSlot('sidebar.workspaces', {
        wide, collapsed, expandSidebar: () => { if (collapsed) toggleSidebar() },
      }, { hookContext })
      if (!wide) return workspace()
      return element('div', { className: 'dbt-region-shell' },
        element('div', { className: 'dbt-view-tabs', role: 'tablist', 'aria-label': 'Sidebar view' },
          element('button', { type: 'button', role: 'tab', className: 'dbt-view-tab', 'aria-selected': view === 'native', onClick: () => setView('native') }, t('view.native')),
          element('button', { type: 'button', role: 'tab', className: 'dbt-view-tab', 'aria-selected': view === 'tasks', onClick: () => setView('tasks') }, t('view.tasks'))),
        element('div', { className: 'dbt-region-panel', role: 'tabpanel', 'data-view': view },
          actionNotices ? element(ActionNotice, { notices: actionNotices, t }) : null,
          view === 'native' ? workspace() : element(TaskSwimlane, {
            useSessions,
            useWorkspaces,
            useSessionStatus, useTaskConnection,
            usePanelInfo,
            useTaskPins,
            openSession,
            moveTaskBefore,
            unpinTask,
            revealQuestion,
            canRevealQuestion,
            findTaskQuestion,
            createTaskQuestion,
            submitTaskAction,
            createTaskInput,
            twoColumns,
            preferences,
            t,
          })))
    }

    function PanelRow({ panel, wide = true, usePanelInfo, selectPanel, renderSlot, renderFactorySlot, canUnpin, unpinLabel, setPanelPinned }) {
      const { Tooltip, IconPinFillRegular, focusWithoutRing } = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')
      const active = usePanelInfo((info) => info.activePanelId === panel.id)
      return element('div', { className: 'dbt-panel-entry' },
        element(Tooltip, { label: panel.label, delayMs: SIDEBAR_LAYOUT.tooltipDelayMs, side: 'bottom', portal: true,
          children: element('button', {
            type: 'button', className: 'dbt-panel-row',
            'aria-label': panel.label, 'aria-current': active ? 'page' : undefined,
            onClick: () => selectPanel(panel.id),
          }, element('span', { className: 'dbt-panel-glyph', 'aria-hidden': 'true' },
            typeof renderFactorySlot === 'function'
              ? renderFactorySlot('sidebar.panel.icon', { id: panel.id, size: SIDEBAR_LAYOUT.iconSize, active })
              : renderSlot('sidebar.panellist', { size: SIDEBAR_LAYOUT.iconSize, active }, { only: panel.id })),
          typeof renderFactorySlot === 'function' ? element('span', { className: 'dbt-panel-trailing' },
            renderFactorySlot('sidebar.panel.trailing', { id: panel.id, wide, active })) : null) }),
        // Native More lists only UNPINNED entries. Keep a separate unpin affordance,
        // or the menu would have no way to acquire its first hidden launcher.
        canUnpin ? element(Tooltip, { label: unpinLabel, delayMs: SIDEBAR_LAYOUT.tooltipDelayMs, side: 'bottom', portal: true,
          children: element('button', { type: 'button', className: 'dbt-panel-unpin', 'aria-label': unpinLabel,
            onClick: (event) => {
              const more = event.currentTarget.closest('nav')?.querySelector('button[aria-haspopup="menu"]')
              if (more) { if (typeof focusWithoutRing === 'function') focusWithoutRing(more); else more.focus() }
              setPanelPinned(panel.id, false)
            },
          }, element(IconPinFillRegular, { size: 12, 'aria-hidden': true })) }) : null)
    }

    function PanelMoreMenu({ entries, label, onOpen, onPinnedChange, renderSlot }) {
      const React = requireModule('react')
      const { Menu, Tooltip, IconAppsAddOutlineRegular } = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')
      const [open, setOpen] = React.useState(false)
      const onDismiss = () => setOpen(false)
      return element(Menu, {
        open, onClose: onDismiss, portal: true, autoFocus: true,
        className: 'dbt-panel-more-anchor', listClassName: 'dbt-panel-more-menu',
        anchor: element(Tooltip, { label, delayMs: SIDEBAR_LAYOUT.tooltipDelayMs, side: 'bottom', portal: true,
          children: element('button', { type: 'button', className: 'dbt-panel-row',
            'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': open,
            onClick: () => setOpen(value => !value),
          }, element(IconAppsAddOutlineRegular, { size: SIDEBAR_LAYOUT.iconSize, 'aria-hidden': true })) }),
      }, renderSlot('sidebar.panellist.actions', { entries, onOpen, onPinnedChange, onDismiss }))
    }

    /**
     * Guarded root: the component actually handed to `ctx.slots.register`.
     *
     * Two narrow jobs:
     *  1. Forensics — record whether a hook can legally run in this frame. That one
     *     fact separates "React called us" from "something called the component as a
     *     plain function", which is the difference between a props bug and an
     *     unsupported call site.
     *  2. Containment — a bare call (no arguments) from anywhere outside React gets a
     *     visible diagnostic block instead of throwing. A throw during render is what
     *     makes the slot retire the occupant and blank the whole column.
     *
     * It deliberately owns no hook except the probe, so the short circuit below can
     * never change the real component's hook order.
     */
    function SidebarRootGuard(props) {
      const React = requireModule('react')
      const startedAt = Date.now()
      // Probe FIRST: a guard that returned before this would hide the very bare call
      // the probe exists to observe, and B would be misread as "did not crash".
      let hookOk = true
      try { React.useState(0) } catch { hookOk = false }
      const zeroArg = arguments.length === 0
      // Captured here, while this frame is still the top of the stack: inside the
      // caller, not after createElement. Empty for a React render, which needs none.
      const stack = zeroArg && !hookOk ? captureCallStack() : ''
      if (RENDER_PROBE) {
        writeRenderProbe({
          zeroArg,
          isElement: React.isValidElement(props),
          propKeys: props !== null && typeof props === 'object' ? Object.keys(props).slice(0, 8) : [],
          durationMs: Date.now() - startedAt,
          hookOk,
          stack,
        })
        if (renderProbeCount === 1) {
          writeStorage(RENDER_ENV_KEY, JSON.stringify({
            revision: BUILD_REVISION,
            reactVersion: React.version,
            propsNull: props === null || props === undefined,
            argCount: arguments.length,
          }))
        }
      }
      // Dry-run guard, after the probe.
      if (zeroArg && !hookOk) {
        return React.createElement('div', {
          'data-better-tasks-diagnostic': 'bare-call',
          style: { padding: '10px', font: '12px/1.5 ui-monospace, monospace', color: '#ff8f8f' },
        }, `Better Tasks: sidebar root invoked outside React (revision ${BUILD_REVISION})`)
      }
      // Safe defaults keep the real component's hook sequence stable.
      const safe = props === null || props === undefined ? {} : props
      // Rendered as an element so the real component keeps its own fiber. The
      // occupant's throw came from an undefined element type (React #130) among the
      // descendant icons, which is fixed at the source; no boundary is carried here.
      return React.createElement(BetterSidebarRoot, safe)
    }

    /** AppFrame mounts this root-scoped chrome seat only while the macOS rail is hidden. */
    function SidebarReopenControls({ toggleSidebar, startSession, useRemoteAccess, t }) {
      const { Tooltip, IconPanelLeftOutlineRegular: PanelIcon, IconNewChatOutlineRegular: NewIcon } = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')
      return element('div', { className: 'dbt-shell-leading' },
        element(Tooltip, {
          label: t('toggle.open'), delayMs: SIDEBAR_LAYOUT.tooltipDelayMs, portal: true,
          children: element('button', {
            type: 'button', className: 'dbt-icon-button',
            'data-sidebar-opener': '', 'aria-label': t('toggle.open'), 'aria-expanded': false,
            onClick: toggleSidebar,
          }, element(PanelIcon, { size: 16 })),
        }),
        (typeof useRemoteAccess !== 'function' || useRemoteAccess('session/create')) ? element(Tooltip, {
          label: t('session.new.label'), delayMs: SIDEBAR_LAYOUT.tooltipDelayMs, portal: true,
          children: element('button', {
            type: 'button', className: 'dbt-icon-button',
            'aria-label': t('session.new.label'),
            onClick: () => startSession(),
          }, element(NewIcon, { size: 16 })),
        }) : null)
    }

    function BetterSidebarRoot({
      collapsed,
      width,
      startSession,
      toggleSidebar,
      selectPanel,
      usePanels,
      usePanelInfo,
      useEntryPins,
      useEntryActions,
      useShortcuts,
      useRemoteAccess,
      setPanelPinned,
      nativePanelIcons = false,
      useSessions,
      useWorkspaces,
      useSessionStatus, useTaskConnection,
      useTaskPins,
      useTaskPreferences,
      setTaskPreference,
      actionNotices,
      openSession,
      moveTaskBefore,
      unpinTask,
      revealQuestion,
      canRevealQuestion,
      findTaskQuestion,
      createTaskQuestion,
      submitTaskAction,
      createTaskInput,
      t,
      renderSlot,
      renderFactorySlot,
    }) {
      const React = requireModule('react')
      const { Tooltip, IconNewChatOutlineMedium, IconNewChatOutlineRegular, ShortcutKeys } = requireModule('@deepseek-ai/dsh-client-ui-primitives/client')
      const panels = usePanels((value) => value)
      const unpinned = useEntryPins?.((value) => value) ?? []
      const hasEntryActions = useEntryActions?.((value) => value) ?? false
      const activePanelId = usePanelInfo?.((info) => info.activePanelId)
      const newShortcut = useShortcuts?.((rows) => rows.find(row => row.id === 'session.new'))
      const canStartSession = typeof useRemoteAccess !== 'function' || useRemoteAccess('session/create')
      const preferences = useTaskPreferences((snapshot) => snapshot.value)
      // D1: the view is a Config preference rather than plugin-local localStorage, so
      // the Host persists it and 0.2 and 0.1.5 reach it through the same path. The old
      // localStorage value is folded in once by migrateLegacySidebarView().
      const view = preferences.sidebarView === 'tasks' ? 'tasks' : 'native'
      const setView = (next) => {
        void Promise.resolve(setTaskPreference('sidebarView', next === 'tasks' ? 'tasks' : 'native'))
          .catch(() => actionNotices?.show(t('settings.writeFailed')))
      }
      const windowsTitlebar = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-windows-titlebar')
      const [settled, setSettled] = React.useState(collapsed)
      React.useEffect(() => {
        if (!collapsed) {
          setSettled(false)
          return undefined
        }
        const timer = window.setTimeout(() => setSettled(true), 150)
        return () => window.clearTimeout(timer)
      }, [collapsed])
      const wide = windowsTitlebar ? !collapsed : !collapsed || !settled
      const twoColumns = !collapsed && (preferences.columnLayout === 'double' || (preferences.columnLayout === 'auto' && width > TASK_GRID_TWO_COLUMN_THRESHOLD))
      const lastWideWidth = React.useRef(width)
      if (!collapsed) lastWideWidth.current = width
      const toggleLabel = collapsed ? t('toggle.open') : t('toggle.collapse')
      const newLabel = t('session.new.label')
      const startNewSession = () => startSession()

      return element('aside', {
        className: 'dbt-sidebar',
        'data-wide': String(wide),
        'data-collapsing': String(collapsed && wide),
        style: wide ? { width: collapsed ? lastWideWidth.current : width } : undefined,
        'aria-label': 'DSH sidebar',
      },
      element('div', { className: 'dbt-brand-row' },
        wide ? element(canStartSession ? 'button' : 'span', {
          type: canStartSession ? 'button' : undefined,
          className: 'dbt-brand',
          'aria-label': canStartSession ? newLabel : undefined,
          'aria-keyshortcuts': canStartSession ? newShortcut?.aria : undefined,
          onClick: canStartSession ? startNewSession : undefined,
        },
        element('span', { className: 'dbt-brand-mark', 'aria-hidden': 'true' },
          renderSlot('sidebar.brand.mark', { size: 24 }, { fallback: element('span', null, '◆') })),
        element('span', { className: 'dbt-brand-name' },
          renderSlot('sidebar.brand.name', {}, { fallback: element('span', null, t('brand.fallback')) }))) : null,
        element(Tooltip, {
          label: toggleLabel,
          delayMs: SIDEBAR_LAYOUT.tooltipDelayMs,
          side: windowsTitlebar ? 'bottom' : 'right',
          portal: windowsTitlebar,
          children: element('button', {
            type: 'button',
            className: 'dbt-icon-button dbt-toggle', 'data-sidebar-toggle': '',
            'aria-label': toggleLabel,
            'aria-expanded': !collapsed,
            onClick: toggleSidebar,
          },
          !wide && !windowsTitlebar ? element('span', { className: 'dbt-rail-mark', 'aria-hidden': 'true' },
            renderSlot('sidebar.brand.mark', { size: 24 }, { fallback: element('span', null, '◆') })) : null,
          element(IconPanelLeftOutlineRegular, { className: 'dbt-panel-icon', size: wide || windowsTitlebar ? 16 : 18 }),
          !wide ? renderSlot('sidebar.toggle.badge', {}) : null)
        })), 
      // rc.3 HOC: owner content is an option, not an owner prop or a fallback.
      // The renderer keeps this button when no optional action is registered.
      canStartSession ? element('div', { className: 'dbt-new-session-row' },
        renderSlot('sidebar.session.action', { wide }, { children: element(Tooltip, {
        label: newLabel, shortcutKeys: newShortcut?.keys, delayMs: SIDEBAR_LAYOUT.tooltipDelayMs,
        side: windowsTitlebar ? 'bottom' : 'right', disabled: wide,
        children: element('button', {
          type: 'button', className: 'dbt-new-session',
          'aria-label': newLabel, 'aria-keyshortcuts': newShortcut?.aria, onClick: startNewSession,
        }, element('span', { className: 'dbt-new-label-mask' },
          element('span', { className: 'dbt-new-content' },
            element(wide ? IconNewChatOutlineMedium ?? IconNewChatOutlineRegular : IconNewChatOutlineRegular,
              { size: wide ? 14 : windowsTitlebar ? 16 : 18, 'aria-hidden': true }),
            wide ? element('span', { className: 'dbt-new-label' }, t('session.new')) : null)),
          wide && newShortcut?.keys?.length > 0 ? element('span', { className: 'dbt-new-shortcut', 'aria-hidden': true },
            element(ShortcutKeys, { keys: newShortcut.keys })) : null),
      }) })) : null,
      panels.length > 0 ? element('nav', { className: 'dbt-panel-list', 'aria-label': t('panels.label') },
        ...panels.filter(panel => panel.id === 'plugins' || !hasEntryActions || !unpinned.includes(panel.id)).map((panel) => element(PanelRow, {
          key: panel.id, panel, wide, usePanelInfo, selectPanel, renderSlot, setPanelPinned,
          canUnpin: hasEntryActions && panel.id !== 'plugins', unpinLabel: t('panels.unpin', { name: panel.label }),
          renderFactorySlot: nativePanelIcons ? renderFactorySlot : undefined,
        })),
        hasEntryActions ? element(PanelMoreMenu, {
          label: t('panels.more'),
          entries: panels.filter(panel => panel.id !== 'plugins').map(panel => ({
            id: panel.id, label: panel.label, pinned: !unpinned.includes(panel.id), active: panel.id === activePanelId,
          })),
          onOpen: selectPanel, onPinnedChange: setPanelPinned, renderSlot,
        }) : null) : null,
      element('div', { className: 'dbt-workspaces' },
        element(SidebarRegion, {
          wide,
          collapsed,
          view,
          setView,
          twoColumns,
          preferences,
          actionNotices,
          toggleSidebar,
          renderSlot,
          useSessions,
          useWorkspaces,
          useSessionStatus, useTaskConnection,
          usePanelInfo,
          useTaskPins,
          openSession,
          moveTaskBefore,
          unpinTask,
          revealQuestion,
          canRevealQuestion,
          findTaskQuestion,
          createTaskQuestion,
          submitTaskAction,
          createTaskInput,
          t,
        })),
      element('div', { className: 'dbt-foot' },
        element('div', { className: 'dbt-footer-actions' }, renderSlot('sidebar.footer.action', { wide })),
        element('div', { className: 'dbt-settings' }, renderSlot('sidebar.settings', { wide }))))
    }

    function TaskSettingsSection({ useTaskPreferences, setTaskPreference, t }) {
      const React = requireModule('react')
      const element = React.createElement
      const snapshot = useTaskPreferences((value) => value)
      const [draft, setDraft] = React.useState(snapshot.value)
      const [pending, setPending] = React.useState(false)
      const notices = useActionNoticeStore()
      React.useEffect(() => setDraft(snapshot.value), [snapshot.value])
      const writable = snapshot.status === 'ready' && snapshot.writable && !pending
      const update = (field, value) => {
        if (!writable) return
        setDraft((current) => ({ ...current, [field]: value }))
        notices.dismiss()
        setPending(true)
        Promise.resolve(setTaskPreference(field, value)).catch(() => {
          setDraft(snapshot.value)
          notices.show(t('settings.writeFailed'))
        }).finally(() => setPending(false))
      }
      const switchRow = (field, label) => element('div', { className: 'dbt-settings-switch-row', key: field },
        element('span', null, label),
        element('button', {
          type: 'button',
          role: 'switch',
          className: 'dbt-settings-switch',
          'aria-label': label,
          'aria-checked': String(draft[field]),
          disabled: !writable,
          onClick: () => update(field, !draft[field]),
        }))
      const status = snapshot.status === 'loading' ? t('settings.loading')
        : snapshot.status === 'unavailable' ? t('settings.unavailable')
        : snapshot.status === 'ready' && !snapshot.writable ? t('settings.readOnly') : null
      return element('section', { className: 'dbt-settings-section', 'aria-labelledby': 'dbt-settings-title' },
        element('div', { className: 'dbt-settings-heading' },
          element('h2', { id: 'dbt-settings-title' }, t('settings.title')),
          element('p', null, t('settings.description'))),
        status === null ? null : element('div', { className: 'dbt-settings-status' }, status),
        element(ActionNotice, { notices, t }),
        element('div', { className: 'dbt-settings-group' },
          element('div', { className: 'dbt-settings-group-title' }, t('settings.fontSize')),
          element('div', { className: 'dbt-settings-card' },
            element('div', { className: 'dbt-settings-font-options' },
              ...[11, 12, 13, 14, 15, 16].map((size) => element('button', {
                key: size,
                type: 'button',
                className: 'dbt-settings-font-option',
                'aria-label': `${size}px`,
                'aria-pressed': String(draft.detailFontSize === size),
                disabled: !writable,
                onClick: () => update('detailFontSize', size),
              }, `${size}px`))),
            element('p', { className: 'dbt-settings-hint' }, t('settings.fontSizeHint')))),
        element('div', { className: 'dbt-settings-group' },
          element('div', { className: 'dbt-settings-group-title' }, t('settings.titleEmphasis')),
          element('div', { className: 'dbt-settings-card' },
            element('div', { className: 'dbt-settings-segments', 'data-options': '2' },
              ...['project', 'task'].map((emphasis) => element('button', {
                key: emphasis,
                type: 'button',
                className: 'dbt-settings-segment',
                'aria-pressed': String(draft.titleEmphasis === emphasis),
                disabled: !writable,
                onClick: () => update('titleEmphasis', emphasis),
              }, t(`settings.titleEmphasis.${emphasis}`)))),
            element('p', { className: 'dbt-settings-hint' }, t('settings.titleEmphasisHint')))),
        element('div', { className: 'dbt-settings-group' },
          element('div', { className: 'dbt-settings-group-title' }, t('settings.defaultExpansion')),
          element('div', { className: 'dbt-settings-card' },
            switchRow('defaultTodoExpanded', t('settings.todoExpanded')),
            switchRow('defaultGoalExpanded', t('settings.goalExpanded')),
            switchRow('defaultFinalExpanded', t('settings.finalExpanded')),
            switchRow('defaultInputExpanded', t('settings.inputExpanded')),
            element('p', { className: 'dbt-settings-hint' }, t('settings.expansionHint')))),
        element('div', { className: 'dbt-settings-group' },
          element('div', { className: 'dbt-settings-group-title' }, t('settings.columns')),
          element('div', { className: 'dbt-settings-card' },
            element('div', { className: 'dbt-settings-segments' },
              ...['auto', 'single', 'double'].map((layout) => element('button', {
                key: layout,
                type: 'button',
                className: 'dbt-settings-segment',
                'aria-pressed': String(draft.columnLayout === layout),
                disabled: !writable,
                onClick: () => update('columnLayout', layout),
              }, t(`settings.columns.${layout}`)))),
            element('p', { className: 'dbt-settings-hint' }, t('settings.columnsHint')))))
    }

    function mountTaskSettingsSection(ctx, taskPreferences) {
      const injected = () => ({
        hooks: { taskPreferences: taskPreferences.source },
        setTaskPreference: (field, value) => taskPreferences.set(field, value),
      })
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'better-tasks',
        order: 45,
        label: () => ctx.locale.bind(NS)('settings.nav'),
        locale: NS,
        inject: injected,
      }, TaskSettingsSection))
    }

    function mountSidebar(ctx, taskPins, taskPreferences, actionNotices) {
      const t = ctx.locale.bind(NS)
      const reportFailure = promise => promise.catch(cause => { actionNotices.show(cause); throw cause })
      // One confirmed native membership source for the official list and task cards.
      // uiWorkspace adds the official sidebar pin-fronting policy without navigation.
      ctx.effect(() => taskPins.connectNative({
        source: ctx.get?.('workspaces')?.list,
        sessions: ctx.get?.('sessions')?.list,
        pinSession: (id) => ctx.uiWorkspace.pinSession(id),
        unpinSession: (id) => ctx.uiWorkspace.unpinSession(id),
      }), 'dsh-better-tasks: native Pin projection')
      ctx.effect(() => ctx.uiWorkspace.onSessionCreated((sessionId) => reportFailure(taskPins.pinCreated(sessionId))), 'dsh-better-tasks: auto-pin created sessions')

      // 0.2's catalog is metadata-only until projections are explicitly requested.
      // Read the Host-owned snapshots for pinned sessions, including unopened ones;
      // sessions.refreshProjections deduplicates per connection and needs no retain.
      ctx.effect(() => {
        const refresh = () => {
          const sessions = ctx.get?.('sessions')
          if (typeof sessions?.refreshProjections !== 'function') return
          for (const id of taskPins.source.getSnapshot().queue.sessionIds) {
            void sessions.refreshProjections(id).catch(() => {})
          }
        }
        const stop = taskPins.source.subscribe(refresh)
        refresh()
        return stop
      }, 'dsh-better-tasks: pinned session projections')

      const panels = createSnapshotStore([])
      const panelPins = createPanelLauncherPins()
      const nativePanelIcons = typeof ctx.slots.registerFactory === 'function'
      const entryActions = {
        getSnapshot: () => nativePanelIcons && ctx.slots.entriesOfSlot('sidebar.panellist.actions').length > 0,
        subscribe: (listener) => ctx.slots.subscribe('sidebar.panellist.actions', listener),
      }
      const emptyShortcuts = createSnapshotStore([])
      const syncPanels = () => {
        const next = ctx.slots.entriesOfSlot('sidebar.panellist').map(({ options }, index) => ({
          id: options.id,
          order: options.order ?? 0,
          registrationIndex: index,
          label: resolveLabel(options.label, options.id),
        })).filter((panel) => typeof panel.id === 'string' && panel.id !== '')
          .sort((left, right) => left.order - right.order || left.registrationIndex - right.registrationIndex)
        panels.set(next)
      }

      ctx.effect(() => ctx.slots.subscribe('sidebar.panellist', syncPanels), 'dsh-better-tasks: panel entries')
      ctx.effect(() => ctx.locale.subscribe(syncPanels), 'dsh-better-tasks: panel labels')

      // Optional factory lookup keeps startup independent of the input providers.
      // The surface owns its retained generation; metadata reads are not editor leases.
      // 0.4.0-rc.1 registers the Session status map as the `uiSession:sessionStatus`
      // sub-service. Reaching it as `ctx.get('uiSession').sessionStatus` resolves
      // `uiSession:sessionStatus` on THIS scope, which throws
      // `cannot get property "uiSession:sessionStatus" without inject` unless the
      // caller declares that key. `ctx.get` reads the store without the inject
      // requirement, so the sidebar keeps no load-order dependency on the status
      // provider. Older generations expose it as a plain member; the guarded
      // fallback keeps them sending and degrades to undefined, never a throw.
      const sessionStatusService = () => {
        const service = ctx.get('uiSession:sessionStatus')
        if (service !== undefined) return service
        try { return ctx.get('uiSession')?.sessionStatus } catch { return undefined }
      }
      const taskInputs = createTaskInputManager({
        getConversation: () => ctx.get('conversation'),
        getSessions: () => ctx.get('sessions'),
        getStatus: (id) => sessionStatusService()?.getSnapshot().get(id),
        getGoals: () => ctx.get('remote:goals') ?? ctx.get('remote')?.goals,
        isPinned: (id) => taskPins.source.getSnapshot().queue.sessionIds.includes(id),
      })
      const createTaskInput = (sessionId, options) => taskInputs.create(sessionId, {
        ...options,
        onWarning: detail => actionNotices.show(`${t('tasks.goalResumeWarning')}: ${detail}`, 'warning'),
      })
      const findTaskQuestion = (sessionId) => {
        try { return ctx.get('questionSurface')?.find?.(sessionId) }
        catch { return undefined } // Optional discovery cannot retire the sidebar root.
      }
      const createTaskQuestion = (options) => {
        const provider = ctx.get('questionSurface')
        if (typeof provider?.createCard !== 'function') throw new Error('Inline question surface is unavailable')
        return provider.createCard(options)
      }
      ctx.effect(() => () => taskInputs.dispose(), 'dsh-better-tasks: input surfaces')

      const taskConnection = createSnapshotStore(false)
      const connection = ctx.get?.('connection')?.state
      if (connection) ctx.effect(() => watchTaskConnection(connection, taskConnection.set), 'dsh-better-tasks: connection notice')
      const injectProps = () => ({
        setTaskPreference: (field, value) => taskPreferences.set(field, value),
        startSession: (workspaceId, beforeOpen) => ctx.uiWorkspace.startSession(workspaceId, beforeOpen),
        toggleSidebar: () => ctx.layout.toggleSidebar(),
        selectPanel: (panelId) => {
          if (panels.getSnapshot().some(panel => panel.id === panelId)) ctx.layout.selectPanel(panelId)
        },
        setPanelPinned: (panelId, pinned) => {
          if (panels.getSnapshot().some(panel => panel.id === panelId)) panelPins.setPinned(panelId, pinned)
        },
        nativePanelIcons,
        openSession: (sessionId) => ctx.uiWorkspace.openSession(sessionId),
        actionNotices,
        moveTaskBefore: (sessionId, beforeSessionId) => reportFailure(taskPins.moveBefore(sessionId, beforeSessionId)),
        unpinTask: (sessionId) => reportFailure(taskPins.setPinned(sessionId, false)),
        createTaskInput,
        findTaskQuestion,
        createTaskQuestion,
        submitTaskAction: (action, text) => {
          if (action.kind !== 'rename') throw new Error('Messages must use the native input surface')
          return taskInputs.rename(action.id, text)
        },
        // Optional by design: a composition without `ui-user-questions` (or without
        // this Session's call identity) hides the action instead of rendering a dead
        // button. Probed per render, not memoized: the service may load later.
        canRevealQuestion: () => ctx.get('userQuestionPanels') !== undefined,
        revealQuestion: (sessionId, callId) => {
          // A missing optional provider is not a failed reveal.
          const result = ctx.get('userQuestionPanels')?.reveal(sessionId, callId) ?? null
          if (result === false) actionNotices.show(t('tasks.answerFailed'))
          return result
        },
        hooks: { panels, entryPins: panelPins.source, entryActions,
          shortcuts: ctx.get?.('shortcuts')?.catalog ?? ctx.shortcuts?.catalog ?? emptyShortcuts,
          taskPins: taskPins.source, taskPreferences: taskPreferences.source, taskConnection },
      })

      ctx.slots.inject('sidebar', () => {
        // The factory is the sole owner of panellist on rc.2; keep the direct legacy
        // declaration only on renderers without factories. No duplicate slot owners.
        const stopIcon = nativePanelIcons ? ctx.slots.registerFactory({
          name: 'sidebar.panel.icon', scope: 'root', inline: true,
          children: { 'sidebar.panellist': { kind: 'list', scope: 'root' } },
        }, SidebarPanelIcon) : undefined
        const stopTrailing = nativePanelIcons ? ctx.slots.registerFactory({
          name: 'sidebar.panel.trailing', scope: 'root', inline: true,
          children: { 'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true } },
        }, SidebarPanelTrailing) : undefined
        const stopSidebar = ctx.slots.register({
          name: 'sidebar', locale: NS,
          children: createSidebarChildDeclarations({ iconsInFactory: nativePanelIcons }),
          inject: injectProps,
        }, SidebarRootGuard)
        return () => { stopSidebar(); stopTrailing?.(); stopIcon?.() }
      })
      // Disabling native ui-sidebar removes more than its column root. Restore its
      // outside-the-column reopen seat without taking over the native frame.
      ctx.slots.inject('shell.leading', () => ctx.slots.register({
        name: 'shell.leading',
        locale: NS,
        inject: () => ({
          toggleSidebar: () => ctx.layout.toggleSidebar(),
          startSession: () => ctx.uiWorkspace.startSession(),
        }),
      }, SidebarReopenControls))

      syncPanels()
    }

    function apply(ctx) {
      ctx.effect(() => installStyles(), 'dsh-better-tasks: styles')
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-better-tasks: dictionaries')
      const taskPins = createTaskPinsClient()
      const actionNotices = createActionNoticeStore()
      ctx.effect(() => actionNotices.attach(), 'dsh-better-tasks: action notices')
      const taskPreferences = createTaskPreferencesStore()
      ctx.effect(() => ctx.reflect.provide('betterTaskPins', taskPins), 'dsh-better-tasks: pin service')
      ctx.effect(() => taskPins.start(), 'dsh-better-tasks: pin projection')
      // Settings, two generations, neither name in the module-level `inject`:
      //   0.1.5 -> `settingsScope.bind({ namespace })` returns the read/write scope.
      //   0.2   -> that service is gone; `configForms.get(entryId)` returns a
      //            ConfigFormController whose getSnapshot/subscribe/set are the same
      //            shape. The namespace is the plugin's own entry id, which is why
      //            TASK_SETTINGS_NAMESPACE is both the 0.1.5 namespace and (by
      //            install convention, as every in-box plugin does) the 0.2 row id.
      // A generation that lacks one name still activates: inject is non-blocking, and
      // only the matching probe fires.
      let settingsBound = false
      /**
       * Fold the pre-D1 localStorage view preference into the Config once.
       *
       * The Config is the single source of truth from now on, so the legacy key is
       * removed only after the Host write lands; a failed or unwritable Host leaves it
       * in place for the next start. Runs behind the settings inject, which is why it
       * cannot be a render-time effect.
       * @param store - the preferences store.
       */
      let migrationPending = false
      const migrateLegacySidebarView = (store) => {
        if (migrationPending) return
        let legacy = null
        try {
          if (localStorage.getItem(VIEW_MIGRATED_KEY) !== null) return
          legacy = localStorage.getItem(LEGACY_VIEW_KEY)
        } catch {
          return
        }
        if (legacy !== 'tasks' && legacy !== 'native') {
          writeStorage(VIEW_MIGRATED_KEY, '1')
          return
        }
        if (store.source.getSnapshot().writable !== true) return
        migrationPending = true
        void Promise.resolve().then(() => store.set('sidebarView', legacy)).then(
          () => {
            try { localStorage.removeItem(LEGACY_VIEW_KEY) } catch {}
            writeStorage(VIEW_MIGRATED_KEY, '1')
          },
          () => {},
        ).finally(() => { migrationPending = false })
      }
      const bindSettings = (scope) => {
        if (settingsBound) return
        const settings = typeof scope.configForms?.get === 'function'
          ? scope.configForms.get(TASK_SETTINGS_ENTRY_ID)
          : typeof scope.settingsScope?.bind === 'function'
            ? scope.settingsScope.bind({ namespace: TASK_SETTINGS_NAMESPACE })
            : undefined
        if (settings === undefined) return
        settingsBound = true
        scope.effect(() => taskPreferences.connect(settings), 'dsh-better-tasks: settings projection')
        // Config forms load asynchronously. Run migration once a writable snapshot
        // arrives, not just while the controller still reports `loading`.
        scope.effect(() => taskPreferences.source.subscribe(() => migrateLegacySidebarView(taskPreferences)), 'dsh-better-tasks: legacy view migration')
        migrateLegacySidebarView(taskPreferences)
        mountTaskSettingsSection(scope, taskPreferences)
      }
      ctx.inject(['configForms'], bindSettings)
      ctx.inject(['settingsScope'], bindSettings)
      ctx.inject(['uiWorkspace'], (scope) => mountSidebar(scope, taskPins, taskPreferences, actionNotices))
    }

    const contract = Object.freeze({
      activityRanges: ACTIVITY_RANGE_DAYS,
      childSlots: SIDEBAR_CHILD_SLOTS,
      beforeIdForTaskDrop,
      createSidebarChildDeclarations,
      derivePinnedTasks,
      deriveRecentTasks,
      indexWorkspacesBySession,
      loadProjectAppearances,
      summarizeGoal,
      summarizeSession,
      summarizeTodos,
      taskExecutionWarning,
    })

    return { name, inject, apply, contract }
  },
})
