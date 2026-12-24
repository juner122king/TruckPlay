import { createElement, useSyncExternalStore } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { StateCreator, StoreApi } from 'zustand/vanilla'
import { createStore } from 'zustand/vanilla'
import { shallow } from 'zustand/vanilla/shallow'

vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>()
  const useStore = <T, U = T>(api: StoreApi<T>, selector: (state: T) => U = (s) => s as unknown as U): U =>
    useSyncExternalStore(
      api.subscribe,
      () => selector(api.getState()),
      () => selector(api.getState()),
    )
  const createImpl = <T>(createState: StateCreator<T, [], []>) => {
    const api = createStore(createState)
    const useBoundStore = <U = T>(selector?: (state: T) => U) => useStore(api, selector)
    return Object.assign(useBoundStore, api)
  }
  const create = (<T>(createState?: StateCreator<T, [], []>) =>
    createState ? createImpl(createState) : createImpl) as typeof actual.create
  return { ...actual, create, useStore }
})
import type { SpeedLimitChange, Telemetry } from '../../shared/host'
import { useLive } from '../state/store'
import { strings as zhStrings } from '../state/strings/zh_cn'
import { GuidanceFooterView } from './GuidanceCard'
import { NavGuidancePanelView } from './NavGuidancePanel'
import { SpeedLimitPillView } from './SpeedLimitPill'
import {
  createSpeedLimitBaseline,
  resolveStableSpeedLimit,
  SPEED_LIMIT_BASELINE_CONFIRM_MS,
  type SpeedLimitRoute,
  upcomingSpeedLimitFor,
  upcomingSpeedLimitsFor,
  validSpeedLimits,
} from './upcomingSpeedLimit'
import { useUpcomingSpeedLimit } from './useUpcomingSpeedLimit'

const baseTelemetry: Telemetry = {
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  speed: 20, // 72 km/h -> TTC window = 350m
  engineRpm: 1200,
  gear: 6,
  displayedGear: 6,
  cruiseControlSpeed: 60,
  fuel: 300,
  fuelRange: 800,
  navigationDistance: 20000,
  navigationTime: 600,
  navigationSpeedLimit: 80 / 3.6, // 80 km/h
  gameTime: 500,
  multiplayerTimeOffset: 0,
  localScale: 20,
  dashboardBacklight: 1,
  electricEnabled: true,
  engineEnabled: true,
  parkingBrake: false,
  lowBeam: false,
  highBeam: false,
  leftBlinker: false,
  rightBlinker: false,
  paused: false,
}

function makeRoute(changes: SpeedLimitChange[], scale = 20): SpeedLimitRoute {
  // Straight north route: 0 (z=0) -> 1 (z=-500) -> 2 (z=-1000)
  return {
    nodes: [
      { position: [0, 0], forward: [0, -1] },
      { position: [0, -500], forward: [0, -1] },
      { position: [0, -1000], forward: [0, -1] },
    ],
    distances: [1000 * scale, 500 * scale, 0],
    paths: new Map(),
    shifts: new Map(),
    maneuvers: [],
    speedLimits: changes,
  }
}

describe('validSpeedLimits', () => {
  it('filters malformed host entries and sorts by (span, t)', () => {
    const parsed = validSpeedLimits(
      [
        [1, 0.25, 0, -625, 13.89, 50, false],
        'invalid',
        [99, 0.5, 0, 0, 10, 36, false], // span >= nodeCount - 1
        [0, 0.8, 0, -400, 16.67, 60, false],
        [0, 0.3, 0, -150, -5, 10, false], // negative limitMps
        [0, 0.4, 0, -200, 4 / 3.6, 4, false], // implausible sub-15 km/h AI crawl rule
        [0, 0.45, 0, -225, 5 * 0.44704, 5, true], // implausible sub-10 mph AI crawl rule
      ],
      3,
    )
    expect(parsed).toEqual([
      { span: 0, t: 0.8, x: 0, z: -400, limitMps: 16.67, nativeValue: 60, nativeMph: false },
      { span: 1, t: 0.25, x: 0, z: -625, limitMps: 13.89, nativeValue: 50, nativeMph: false },
    ])
  })
})

describe('upcomingSpeedLimitFor', () => {
  it('detects speed drops with game-scaled distance and overspeed/urgent flags', () => {
    // Drop to 50 km/h at t=0.3 on span 0 (150m physical ahead; 150 * 20 = 3000m game-scaled)
    const route = makeRoute([{ span: 0, t: 0.3, x: 0, z: -150, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false }])
    const snap = upcomingSpeedLimitFor(route, 0, baseTelemetry, '.', false)
    expect(snap).not.toBeNull()
    expect(snap?.direction).toBe('down')
    expect(snap?.limit).toBe(50)
    expect(snap?.distanceText).toBe('3.0 km')
    expect(snap?.overspeed).toBe(true) // 72 > 50
    expect(snap?.urgent).toBe(true) // 150 <= 180
  })

  it('detects speed increases without overspeed or urgent warning', () => {
    const route = makeRoute(
      [{ span: 0, t: 0.2, x: 0, z: -100, limitMps: 80 / 3.6, nativeValue: 80, nativeMph: false }],
      3,
    )
    const snap = upcomingSpeedLimitFor(
      route,
      0,
      { ...baseTelemetry, speed: 15, navigationSpeedLimit: 50 / 3.6, localScale: 3, navigationDistance: 3000 },
      '.',
      false,
    )
    expect(snap).not.toBeNull()
    expect(snap?.direction).toBe('up')
    expect(snap?.limit).toBe(80)
    expect(snap?.distanceText).toBe('300 m')
    expect(snap?.overspeed).toBe(false)
    expect(snap?.urgent).toBe(false)
  })

  it('deduplicates targets already matching telemetry and advances to next real change', () => {
    const route = makeRoute([
      { span: 0, t: 0.2, x: 0, z: -100, limitMps: 80 / 3.6, nativeValue: 80, nativeMph: false }, // matches telemetry!
      { span: 0, t: 0.5, x: 0, z: -250, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false },
    ])
    const snap = upcomingSpeedLimitFor(route, 0, baseTelemetry, '.', false)
    expect(snap?.limit).toBe(60)
    expect(snap?.direction).toBe('down')
  })

  it('uses speed-adaptive TTC lookahead (350-550m) with +70m exit hysteresis and immediate pass hide', () => {
    // At t=0.82 -> 410m ahead. At speed=20 m/s (window=350m), hidden. At speed=32 m/s (14*32=448m), shown!
    const route = makeRoute([
      { span: 0, t: 0.82, x: 0, z: -410, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false },
    ])
    expect(upcomingSpeedLimitFor(route, 0, baseTelemetry, '.', false)).toBeNull()

    const fastShown = upcomingSpeedLimitFor(route, 0, { ...baseTelemetry, speed: 32 }, '.', false)
    expect(fastShown).not.toBeNull()

    // With previousKey retained, slowing down to 25 m/s (window = 350m, +70m hysteresis = 420m) still holds the pill.
    const held = upcomingSpeedLimitFor(route, 0, { ...baseTelemetry, speed: 25 }, '.', false, fastShown!.key)
    expect(held?.key).toBe(fastShown!.key)

    // Once truck passes the point (z = -420 -> -10m behind), hides immediately.
    expect(
      upcomingSpeedLimitFor(route, 0, { ...baseTelemetry, z: -420, speed: 25 }, '.', false, fastShown!.key),
    ).toBeNull()
  })

  it('preserves native mph integer cleanly and renders mixed units via mps fallback', () => {
    const route = makeRoute([{ span: 0, t: 0.4, x: 0, z: -200, limitMps: 24.5872, nativeValue: 55, nativeMph: true }])
    const mphSnap = upcomingSpeedLimitFor(route, 0, { ...baseTelemetry, navigationSpeedLimit: 65 * 0.44704 }, '.', true)
    expect(mphSnap?.limit).toBe(55)
    expect(mphSnap?.direction).toBe('down')

    // Same native mph sign viewed with km/h unit setting converts m/s accurately (~89 km/h)
    const kmhSnap = upcomingSpeedLimitFor(
      route,
      0,
      { ...baseTelemetry, navigationSpeedLimit: 65 * 0.44704 },
      '.',
      false,
    )
    expect(kmhSnap?.limit).toBe(89)
  })

  it('collects up to 2 upcoming changes for route markers within 650m', () => {
    const route = makeRoute([
      { span: 0, t: 0.2, x: 0, z: -100, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false },
      { span: 0, t: 0.7, x: 0, z: -350, limitMps: 100 / 3.6, nativeValue: 100, nativeMph: false },
      { span: 1, t: 0.6, x: 0, z: -800, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false }, // > 650m
    ])
    const items = upcomingSpeedLimitsFor(route, 0, baseTelemetry, false)
    expect(items.map((x) => [x.limit, x.direction])).toEqual([
      [60, 'down'],
      [100, 'up'],
    ])
  })

  it('suppresses false 80 alerts during brief telemetry flickers while adopting confirmed or entered limits immediately', () => {
    const baseline = createSpeedLimitBaseline()
    const route = makeRoute([{ span: 0, t: 0.3, x: 0, z: -150, limitMps: 80 / 3.6, nativeValue: 80, nativeMph: false }])

    // Establish 80 km/h baseline on route 1.
    expect(resolveStableSpeedLimit(baseline, 1, 80, null, 1000)).toBe(80)

    // Brief 1-2 frame flicker to 60 km/h (< 450ms): baseline holds at 80, so upcoming 80 is suppressed!
    const flickerLimit = resolveStableSpeedLimit(baseline, 1, 60, null, 1100)
    expect(flickerLimit).toBe(80)
    expect(
      upcomingSpeedLimitFor(
        route,
        0,
        { ...baseTelemetry, navigationSpeedLimit: 60 / 3.6 },
        '.',
        false,
        null,
        flickerLimit,
      ),
    ).toBeNull()

    // Once 60 km/h persists >= 450ms, baseline updates to 60 and upcoming 80 is shown normally.
    const confirmedLimit = resolveStableSpeedLimit(baseline, 1, 60, null, 1100 + SPEED_LIMIT_BASELINE_CONFIRM_MS)
    expect(confirmedLimit).toBe(60)
    const snap = upcomingSpeedLimitFor(
      route,
      0,
      { ...baseTelemetry, navigationSpeedLimit: 60 / 3.6 },
      '.',
      false,
      null,
      confirmedLimit,
    )
    expect(snap?.limit).toBe(80)
    expect(snap?.direction).toBe('up')

    // Entering the announced 80 km/h zone adopts 80 immediately (0 ms lag) and hides the alert.
    const enteredLimit = resolveStableSpeedLimit(baseline, 1, 80, snap!.limit, 1600)
    expect(enteredLimit).toBe(80)
    expect(upcomingSpeedLimitFor(route, 0, baseTelemetry, '.', false, snap!.key, enteredLimit)).toBeNull()
  })

  it('deduplicates consecutive identical upcoming marker targets', () => {
    const route = makeRoute([
      { span: 0, t: 0.2, x: 0, z: -100, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false },
      { span: 0, t: 0.4, x: 0, z: -200, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false },
      { span: 0, t: 0.6, x: 0, z: -300, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false },
    ])
    const items = upcomingSpeedLimitsFor(route, 0, baseTelemetry, false)
    expect(items.map((x) => x.limit)).toEqual([60, 50])
  })

  it('ignores implausibly low speed-limit entries such as 4 km/h', () => {
    const route = makeRoute([{ span: 0, t: 0.2, x: 0, z: -100, limitMps: 4 / 3.6, nativeValue: 4, nativeMph: false }])
    expect(upcomingSpeedLimitFor(route, 0, baseTelemetry, '.', false)).toBeNull()
    expect(upcomingSpeedLimitsFor(route, 0, baseTelemetry, false)).toEqual([])
  })
})

describe('SpeedLimitPill & HUD panel integration', () => {
  it('renders ETS2/ATS styles, direction classes, and embeds into NavGuidancePanel & GuidanceFooter', () => {
    const snap = {
      key: '0:200:50',
      limit: 50,
      direction: 'down' as const,
      distanceText: '300 m',
      overspeed: true,
      urgent: true,
    }
    const atsHtml = renderToStaticMarkup(
      createElement(SpeedLimitPillView, { limit: snap, label: 'Ahead', american: true }),
    )
    expect(atsHtml).toContain('speed-limit-pill dir-down overspeed urgent american')
    expect(atsHtml).toContain('Ahead')
    expect(atsHtml).toContain('300 m')
    expect(atsHtml).toContain('50')

    const compactUpHtml = renderToStaticMarkup(
      createElement(SpeedLimitPillView, {
        limit: { ...snap, direction: 'up', limit: 100, overspeed: false, urgent: false },
        label: '前方限速',
        compact: true,
      }),
    )
    expect(compactUpHtml).toContain('speed-limit-pill dir-up compact')
    expect(compactUpHtml).toContain('three-digits')
    expect(compactUpHtml).not.toContain('speed-limit-pill-label')

    const navHtml = renderToStaticMarkup(
      createElement(NavGuidancePanelView, {
        shown: { key: 's1', step: { kind: 'arrive' }, distance: '500 m', then: null },
        leaving: null,
        closing: false,
        trip: null,
        activeLanes: null,
        activeTurn: null,
        camera: null,
        speedLimit: snap,
        american: false,
        endingRoute: false,
        busyFuel: false,
        text: zhStrings,
      }),
    )
    expect(navHtml).toContain('nav-alerts-row')
    expect(navHtml).toContain('speed-limit-pill')

    const footerHtml = renderToStaticMarkup(
      createElement(GuidanceFooterView, {
        thenStep: null,
        signal: null,
        camera: null,
        speedLimit: snap,
        american: true,
        closing: false,
        variant: 'widget',
      }),
    )
    expect(footerHtml).toContain('guidance-alerts')
    expect(footerHtml).toContain('speed-limit-pill dir-down overspeed urgent compact american')
  })

  it('useUpcomingSpeedLimit returns shallow-stable flat snapshots without nested-object thrashing', () => {
    const change: SpeedLimitChange = {
      span: 0,
      t: 0.5,
      x: 0,
      z: -250,
      limitMps: 50 / 3.6,
      nativeValue: 50,
      nativeMph: false,
    }
    const route = makeRoute([change])
    const a = upcomingSpeedLimitFor(route, 1, baseTelemetry, '.', false)
    const b = upcomingSpeedLimitFor(route, 1, baseTelemetry, '.', false)
    expect(a).not.toBeNull()
    expect(shallow(a, b)).toBe(true)

    const prev = useLive.getState()
    try {
      useLive.setState({
        game: 'ats',
        mph: false,
        routeNext: 1,
        telemetry: baseTelemetry,
        route: {
          id: 1,
          nodes: [...route.nodes],
          distances: [...route.distances],
          heights: [0, 0, 0],
          paths: route.paths,
          shifts: route.shifts,
          maneuvers: [...route.maneuvers],
          laneHints: [],
          speedLimits: [change],
        },
      })
      function Probe() {
        return createElement('span', null, encodeURIComponent(JSON.stringify(useUpcomingSpeedLimit())))
      }
      const html = renderToStaticMarkup(createElement(Probe))
      const captured = JSON.parse(decodeURIComponent(html.slice('<span>'.length, -'</span>'.length)))
      expect(captured).toEqual({ snapshot: a, american: true })
    } finally {
      useLive.setState(prev, true)
    }
  })
})
