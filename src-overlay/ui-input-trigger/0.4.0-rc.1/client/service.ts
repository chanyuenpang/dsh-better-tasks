import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InputSurfaceTarget, InputSurfaceToken } from '../types.ts'
import { MenuView } from './MenuView.tsx'
import { InputTriggerController, type SourceRoster } from './controller.ts'

// The platform owns inputTriggers. Detached surfaces borrow its live sources, never its editor state.
export class SurfaceTriggers {
  private readonly live = { usedTokens: new WeakSet<InputSurfaceToken>(), surfaces: new Map<InputSurfaceToken, InputTriggerController>() }
  constructor(private readonly ctx: ClientContext) {
    ctx.on('locale/change', () => {
      for (const controller of this.live.surfaces.values()) controller.refreshOpenMenu()
    })
  }
  /** Detached controllers borrow the roster but never the native editor or event route. */
  createSurface(actx: ClientContext, token: InputSurfaceToken, target: InputSurfaceTarget, store: typeof createSnapshotStore): InputTriggerController & { readonly View: typeof MenuView } {
    const sessions = this.ctx.sessions
    const session = sessions.sessionOf(actx)
    const binding = session === undefined ? undefined : sessions.binding(session.sessionId)
    if (binding === undefined || binding.session !== session) throw new Error('slash.createSurface requires a retained Session scope')
    if (target.signal.aborted || typeof token !== 'object' || token === null || this.live.usedTokens.has(token)) {
      throw new Error('input surface token is closed or already used')
    }
    // Pinned 0.4.0-rc.1 controller layout; fail closed on an unknown runtime.
    const native = this.ctx.inputTriggers.sessionOf(binding.ctx) as unknown as { deps?: { roster?: SourceRoster } }
    const roster = native.deps?.roster
    if (typeof roster?.all !== 'function' || typeof roster.sources !== 'function') throw new Error('Missing native input source roster')
    this.live.usedTokens.add(token)
    const controller = Object.assign(new InputTriggerController({
      actx: binding.ctx, sessionId: binding.sessionId, surface: { token, target },
      roster,
    }, store), { View: MenuView })
    const originalDispose = controller.dispose.bind(controller)
    let closed = false
    let removeBinding: (() => unknown) | undefined
    let removeOwner: (() => unknown) | undefined
    controller.dispose = () => {
      if (closed) return
      closed = true
      target.signal.removeEventListener('abort', controller.dispose)
      this.live.surfaces.delete(token)
      const releaseBinding = removeBinding
      const releaseOwner = removeOwner
      removeBinding = removeOwner = undefined
      try { originalDispose() } finally {
        try { void releaseBinding?.() } finally { void releaseOwner?.() }
      }
    }
    this.live.surfaces.set(token, controller)
    target.signal.addEventListener('abort', controller.dispose, { once: true })
    try {
      removeBinding = binding.ctx.effect(() => controller.dispose, 'slash: input surface')
      removeOwner = this.ctx.effect(() => controller.dispose, 'slash: surface provider lifetime')
      if (target.signal.aborted) throw new Error('input surface closed during creation')
      return controller
    } catch (error) {
      controller.dispose()
      throw error
    }
  }

}
