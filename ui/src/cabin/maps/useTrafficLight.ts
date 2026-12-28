import { useEffect, useState } from 'react'
import type { SemaphoreInfo, Telemetry } from '../../shared/host'
import type { TrafficLightDirection } from '../../shared/semaphores'
import { useLive } from '../state/store'
import { upcomingLightsFor } from './navigationSnapshot'
import { type TrafficLightRoute, trafficLightStateClass } from './trafficLightData'

export interface TrafficLightHeadSnapshot {
  direction: TrafficLightDirection
  /** True when this direction cell should render a directional arrow (`←` / `↑` / `→`). */
  showDirection: boolean
  stateClass: string
  countdown: number
  urgent: boolean
}

export interface TrafficLightSnapshot {
  /** Distinct active direction signals at the upcoming intersection, ordered left -> straight -> right (1..3 items). */
  signals: TrafficLightHeadSnapshot[]
  /** True when more than one direction signal is displayed side-by-side. */
  multi: boolean
  /** True when any displayed direction signal is in urgent countdown (<= 3s). */
  urgent: boolean
}

export function sameTrafficLightSnapshot(a: TrafficLightSnapshot | null, b: TrafficLightSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.multi !== b.multi || a.urgent !== b.urgent || a.signals.length !== b.signals.length) return false
  for (let i = 0; i < a.signals.length; i++) {
    const sa = a.signals[i]
    const sb = b.signals[i]
    if (
      sa.direction !== sb.direction ||
      sa.showDirection !== sb.showDirection ||
      sa.stateClass !== sb.stateClass ||
      sa.countdown !== sb.countdown ||
      sa.urgent !== sb.urgent
    ) {
      return false
    }
  }
  return true
}

/** Quantizes upcoming intersection signals into flat head snapshots so HUDs re-render only when displayed values change. */
export function trafficLightSnapshotOf(
  semaphores: readonly SemaphoreInfo[],
  telemetry: Telemetry | null,
  route: TrafficLightRoute | null,
  routeNext: number,
): TrafficLightSnapshot | null {
  const group = upcomingLightsFor(semaphores, telemetry, route, routeNext)
  if (!group) return null

  const active = group.signals.filter((entry) => trafficLightStateClass(entry.semaphore.state) !== 'traffic-off')
  if (active.length === 0) return null

  const multi = active.length > 1
  const signals: TrafficLightHeadSnapshot[] = active.map((entry) => {
    const stateClass = trafficLightStateClass(entry.semaphore.state)
    const countdown = Math.max(0, Math.ceil(entry.semaphore.countdown))
    return {
      direction: entry.direction,
      showDirection: multi || entry.direction !== 'straight',
      stateClass,
      countdown,
      urgent: countdown > 0 && countdown <= 3,
    }
  })

  return {
    signals,
    multi,
    urgent: signals.some((s) => s.urgent),
  }
}

export function useUpcomingTrafficLight(enabled = true): TrafficLightSnapshot | null {
  const [snapshot, setSnapshot] = useState<TrafficLightSnapshot | null>(() => {
    if (!enabled) return null
    const state = useLive.getState()
    return trafficLightSnapshotOf(state.semaphores, state.telemetry, state.route, state.routeNext)
  })

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const sync = (state: ReturnType<typeof useLive.getState>) => {
      const next = trafficLightSnapshotOf(state.semaphores, state.telemetry, state.route, state.routeNext)
      setSnapshot((cur) => (sameTrafficLightSnapshot(cur, next) ? cur : next))
    }

    queueMicrotask(() => {
      if (!cancelled) sync(useLive.getState())
    })

    const unsub = useLive.subscribe((state, prev) => {
      if (
        state.semaphores === prev.semaphores &&
        state.telemetry === prev.telemetry &&
        state.route === prev.route &&
        state.routeNext === prev.routeNext
      ) {
        return
      }
      sync(state)
    })

    return () => {
      cancelled = true
      unsub()
    }
  }, [enabled])

  return enabled ? snapshot : null
}
