import { useEffect, useRef, useState } from 'react'

export const SWEEP_DURATION_MS = 960
const SWEEP_STARTUP_DELAY_MS = 2150
const SWEEP_FRESH_IGNITION_WINDOW_MS = 4000

/** Maps normalized sweep time `t` (0..1) and real gauge ratio `actualRatio` (0..1) into an animated sweep ratio. */
export function computeSweptRatio(progress: number, actualRatio: number): number {
  const t = Math.max(0, Math.min(1, progress))
  const target = Math.max(0, Math.min(1, actualRatio))
  const upSplit = 0.45
  if (t <= upSplit) {
    const u = t / upSplit
    return 1 - (1 - u) ** 3
  }
  const v = (t - upSplit) / (1 - upSplit)
  const settle = v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2
  return 1 - (1 - target) * settle
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

interface UseClusterStartupSweepOptions {
  electricsTurnedOnAt: number
  electricEnabled: boolean
  showStartup: boolean
  preview: boolean
  lite: boolean
}

/**
 * Triggers a single gauge self-check sweep (`0 -> 1.0 -> live ratio`) when ignition/electrics
 * freshly turn on. Disabled in preview, `data-lite`, and reduced-motion modes.
 */
export function useClusterStartupSweep({
  electricsTurnedOnAt,
  electricEnabled,
  showStartup,
  preview,
  lite,
}: UseClusterStartupSweepOptions): number | null {
  const [sweep, setSweep] = useState<{ at: number; progress: number } | null>(null)
  const lastSweptAtRef = useRef<number>(0)
  const canSweep = !preview && !lite && electricEnabled && electricsTurnedOnAt > 0 && !prefersReducedMotion()

  useEffect(() => {
    if (!canSweep) return
    if (lastSweptAtRef.current === electricsTurnedOnAt) return
    const ageMs = Date.now() - electricsTurnedOnAt
    if (ageMs < -1000 || ageMs > SWEEP_FRESH_IGNITION_WINDOW_MS) return

    lastSweptAtRef.current = electricsTurnedOnAt
    let delayTimer: number | null = null
    let rafId = 0
    let cancelled = false

    const beginLoop = () => {
      if (cancelled) return
      const startAt = performance.now()
      let lastTick = 0
      const step = (now: number) => {
        if (cancelled) return
        const p = (now - startAt) / SWEEP_DURATION_MS
        if (p >= 1) {
          setSweep(null)
          return
        }
        if (now - lastTick >= 30) {
          lastTick = now
          setSweep({ at: electricsTurnedOnAt, progress: p })
        }
        rafId = requestAnimationFrame(step)
      }
      setSweep({ at: electricsTurnedOnAt, progress: 0 })
      rafId = requestAnimationFrame(step)
    }

    const delayMs = showStartup ? Math.max(0, SWEEP_STARTUP_DELAY_MS - Math.max(0, ageMs)) : 0
    if (delayMs > 0) {
      delayTimer = window.setTimeout(beginLoop, delayMs)
    } else {
      rafId = requestAnimationFrame(beginLoop)
    }

    return () => {
      cancelled = true
      if (delayTimer !== null) window.clearTimeout(delayTimer)
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [canSweep, electricsTurnedOnAt, showStartup])

  if (!canSweep || !sweep || sweep.at !== electricsTurnedOnAt) return null
  return sweep.progress
}
