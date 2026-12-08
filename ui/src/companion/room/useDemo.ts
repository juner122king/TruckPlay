import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { DEMO_CHANNEL, type DemoCommand, type DemoReport } from '../../shared/demoProtocol'
import { call, windowInFront } from '../bridge'

/** A box on the screen, in its own pixels (1280x720). */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** Whether the companion's window is in front now: not minimised, and the one Windows has in front. */
async function inFront(): Promise<boolean> {
  return document.visibilityState === 'visible' && windowInFront()
}

/** How long the companion window stays hidden/minimized before hibernating its live demo iframe (ms). */
export const HIBERNATE_AFTER_MS = 5000

/** How long the companion window stays backgrounded/occluded while the game runs before hibernating its live demo iframe (ms). */
export const BACKGROUND_HIBERNATE_AFTER_MS = 30000

export interface DemoOptions {
  /** Whether a supported game is currently running/connected (enables 30s background hibernation). */
  gameRunning?: boolean
  /** Whether the caller unmounts the preview iframe while hibernating (default: true). */
  canHibernate?: boolean
  /** Whether the preview screen is currently shown in the layout (default: true). */
  active?: boolean
}

/**
 * Decides the next hibernation action for the companion preview iframe:
 * - `'wake'`: restore the preview iframe immediately
 * - `'keep'`: keep current state with no timer scheduled
 * - number: schedule hibernation after this many milliseconds
 */
export function nextHibernateAction(state: {
  canHibernate: boolean
  hibernating: boolean
  hidden: boolean
  away: boolean
  gameRunning: boolean
}): 'wake' | 'keep' | number {
  if (!state.canHibernate) return state.hibernating ? 'wake' : 'keep'
  if (!state.hidden && (!state.away || !state.gameRunning)) {
    return state.hibernating ? 'wake' : 'keep'
  }
  if (state.hibernating) return 'keep'
  if (state.hidden) return HIBERNATE_AFTER_MS
  if (state.away && state.gameRunning) return BACKGROUND_HIBERNATE_AFTER_MS
  return 'keep'
}

/** The live WestPlay in the screen (cabin.html in demo mode, cabin/demo.ts): commands to it, its icons'
 * places from it. While the window isn't in front, the room and the demo in it hold still (`away`: what never
 * ends paused, nothing drawn), and go on as it comes back. When hidden to the tray/minimized (5s) or
 * backgrounded/occluded behind a running game (30s), the embedded demo iframe hibernates to release its
 * WebView2 memory/VRAM, and seamlessly restores when the window returns to the foreground. */
export function useDemo(options: DemoOptions = {}): {
  frame: RefObject<HTMLIFrameElement | null>
  ready: boolean
  /** True while the companion window is hidden/minimized or backgrounded behind a running game long enough to unload the preview iframe. */
  hibernating: boolean
  /** Where it is now (`home`, `dashboard`, `app:music`), as it last said. */
  route: string
  send(command: DemoCommand): void
  locate(target: string): Promise<Rect | null>
} {
  const { gameRunning = false, canHibernate = true, active = true } = options
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const [hibernating, setHibernating] = useState(false)
  const [away, setAway] = useState(false)
  const [route, setRoute] = useState('home')
  const waiting = useRef(new Map<number, (rect: Rect | null) => void>())
  const nextId = useRef(1)

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow) return
      const data = event.data as { channel?: string } & DemoReport
      if (data?.channel !== DEMO_CHANNEL) return
      if (data.type === 'ready') setReady(true)
      if (data.type === 'route') setRoute(data.route)
      if (data.type === 'located') {
        waiting.current.get(data.id)?.(data.rect)
        waiting.current.delete(data.id)
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [])

  const send = useCallback((command: DemoCommand) => {
    frame.current?.contentWindow?.postMessage({ channel: DEMO_CHANNEL, ...command }, location.origin)
  }, [])

  // Flush any pending `locate` promises when the iframe unloads for hibernation.
  useEffect(() => {
    if (!hibernating) return
    for (const resolve of waiting.current.values()) resolve(null)
    waiting.current.clear()
  }, [hibernating])

  // Hibernate the demo iframe when hidden/minimized (5s) or backgrounded/occluded while the game runs (30s).
  useEffect(() => {
    let timer: number | undefined
    const syncHibernation = () => {
      window.clearTimeout(timer)
      timer = undefined
      const action = nextHibernateAction({
        canHibernate,
        hibernating,
        hidden: !active || document.visibilityState === 'hidden',
        away,
        gameRunning,
      })
      if (action === 'wake') {
        setHibernating(false)
      } else if (typeof action === 'number') {
        timer = window.setTimeout(() => {
          setHibernating(true)
          setReady(false)
        }, action)
      }
    }
    syncHibernation()
    document.addEventListener('visibilitychange', syncHibernation)
    window.addEventListener('focus', syncHibernation)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', syncHibernation)
      window.removeEventListener('focus', syncHibernation)
    }
  }, [active, away, canHibernate, gameRunning, hibernating])

  // Re-send `away` whenever a freshly mounted demo iframe finishes loading.
  useEffect(() => {
    if (ready) send({ type: 'away', away })
  }, [ready, away, send])

  // In front or not: the page marked, and the demo told. Asked each second while visible
  // (no event fires when the window comes up behind another); paused completely while hidden in the tray.
  useEffect(() => {
    let mounted = true
    let held: boolean | null = null
    let asking: number | undefined
    const applyAway = (nextAway: boolean) => {
      if (!mounted || nextAway === held) return
      held = nextAway
      setAway(nextAway)
      document.documentElement.toggleAttribute('data-away', nextAway)
      send({ type: 'away', away: nextAway })
      call('room_held', { held: nextAway }).catch((error: unknown) => console.error('Not logged', error))
    }
    const follow = () => {
      if (!active || document.visibilityState !== 'visible') {
        if (asking !== undefined) {
          window.clearInterval(asking)
          asking = undefined
        }
        applyAway(true)
        return
      }
      if (asking === undefined) {
        asking = window.setInterval(follow, 1000)
      }
      inFront().then((front) => applyAway(!front), console.error)
    }
    follow()
    window.addEventListener('focus', follow)
    window.addEventListener('blur', follow)
    document.addEventListener('visibilitychange', follow)
    return () => {
      mounted = false
      if (asking !== undefined) window.clearInterval(asking)
      window.removeEventListener('focus', follow)
      window.removeEventListener('blur', follow)
      document.removeEventListener('visibilitychange', follow)
      document.documentElement.removeAttribute('data-away')
    }
  }, [active, send])
  const locate = useCallback(
    (target: string) =>
      new Promise<Rect | null>((resolve) => {
        const id = nextId.current++
        waiting.current.set(id, resolve)
        send({ type: 'locate', target, id })
        window.setTimeout(() => {
          if (waiting.current.delete(id)) resolve(null)
        }, 1000)
      }),
    [send],
  )
  return { frame, ready, hibernating, route, send, locate }
}
