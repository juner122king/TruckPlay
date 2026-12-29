import { useEffect, useState } from 'react'
import { useLive } from '../state/store'
import { GROWS_FROM_KMH, mapGrows, UNTOUCHED_MS } from './mapGrows'

/** What counts as using the screen: the pointer moved (the interaction key held), pressed, the wheel, a key. */
const USES = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const

/** When the screen was last used (the page's clock, ms): the page coming up counts as a use. */
let lastUse = performance.now()
const usedListeners = new Set<() => void>()

export function resetIdleClock() {
  lastUse = performance.now()
  for (const listener of usedListeners) listener()
}

if (typeof window !== 'undefined') {
  for (const use of USES) {
    window.addEventListener(use, resetIdleClock, { passive: true, capture: true })
  }
}

/**
 * Whether the Dashboard's map has auto-grown to fill the screen while `on`:
 * driving at >= 30 km/h with the screen untouched for 30 s.
 * Paused while a live video widget is actively playing (`pausedByVideo = true`).
 * Any screen use or slowing below 30 km/h brings the widgets back.
 */
export function useMapGrown(on: boolean, pausedByVideo = false): boolean {
  const active = on && !pausedByVideo
  const fast = useLive((state) => Math.abs(state.telemetry?.speed ?? 0) * 3.6 >= GROWS_FROM_KMH)
  const [grown, setGrown] = useState(false)
  if ((!active || !fast) && grown) {
    setGrown(false)
  }
  useEffect(() => {
    if (!active || !fast) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      clearTimeout(timer)
      const untouched = performance.now() - lastUse
      setGrown(mapGrows(true, GROWS_FROM_KMH, untouched))
      if (untouched < UNTOUCHED_MS) timer = setTimeout(check, UNTOUCHED_MS - untouched)
    }
    const untouched = performance.now() - lastUse
    timer = setTimeout(check, Math.max(0, UNTOUCHED_MS - untouched))
    usedListeners.add(check)
    return () => {
      clearTimeout(timer)
      usedListeners.delete(check)
    }
  }, [active, fast])
  return active && fast && grown
}
