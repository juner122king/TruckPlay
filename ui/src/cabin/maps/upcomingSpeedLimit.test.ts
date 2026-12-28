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
import { strings as enStrings } from '../state/strings/en_us'
import { strings as zhStrings } from '../state/strings/zh_cn'
import { GuidanceFooterView } from './GuidanceCard'
import { NavGuidancePanelView } from './NavGuidancePanel'
import { SpeedLimitPillView } from './SpeedLimitPill'
import {
  createSpeedLimitBaseline,
  resolveStableSpeedLimit,
  SPEED_LIMIT_BASELINE_CONFIRM_MS,
  type SpeedLimitRoute,
  upcomingNavSpeedLimitFor,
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

describe('upcomingNavSpeedLimitFor (standalone full-screen nav HUD)', () => {
  it('ignores speed increases and minor drops (< 10 km/h or < 5 mph)', () => {
    const upRoute = makeRoute([
      { span: 0, t: 0.3, x: 0, z: -150, limitMps: 100 / 3.6, nativeValue: 100, nativeMph: false },
    ])
    expect(upcomingNavSpeedLimitFor(upRoute, 0, baseTelemetry, false)).toBeNull()

    const minorDropKmh = makeRoute([
      { span: 0, t: 0.3, x: 0, z: -150, limitMps: 75 / 3.6, nativeValue: 75, nativeMph: false },
    ])
    expect(upcomingNavSpeedLimitFor(minorDropKmh, 0, { ...baseTelemetry, speed: 80 / 3.6 }, false)).toBeNull()

    const minorDropMph = makeRoute([
      { span: 0, t: 0.3, x: 0, z: -150, limitMps: 62 * 0.44704, nativeValue: 62, nativeMph: true },
    ])
    expect(
      upcomingNavSpeedLimitFor(
        minorDropMph,
        0,
        { ...baseTelemetry, speed: 65 * 0.44704, navigationSpeedLimit: 65 * 0.44704 },
        true,
      ),
    ).toBeNull()
  })

  it('hides when current speed is already at or below the upcoming limit, and applies overspeed tolerance (+5 km/h / +3 mph)', () => {
    const route = makeRoute([{ span: 0, t: 0.3, x: 0, z: -150, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false }])

    // At 60 km/h (already compliant): hidden.
    expect(upcomingNavSpeedLimitFor(route, 0, { ...baseTelemetry, speed: 60 / 3.6 }, false)).toBeNull()

    // At 63 km/h (+3 km/h < 5 km/h tolerance) and near (150m <= 180m): amber 'soon', not overspeed/urgent.
    const mild = upcomingNavSpeedLimitFor(route, 0, { ...baseTelemetry, speed: 63 / 3.6 }, false)
    expect(mild).not.toBeNull()
    expect(mild?.overspeed).toBe(false)
    expect(mild?.urgent).toBe(false)
    expect(mild?.stage).toBe('soon')
    expect(mild?.distanceText).toBe('')
    expect(mild?.remainingRatio).toBeCloseTo(150 / 350, 2)

    // At 65 km/h (+5 km/h >= tolerance) and near: red urgent 'slow'.
    const over = upcomingNavSpeedLimitFor(route, 0, { ...baseTelemetry, speed: 65 / 3.6 }, false)
    expect(over?.overspeed).toBe(true)
    expect(over?.urgent).toBe(true)
    expect(over?.stage).toBe('slow')

    // Far (300m > 180m) with overspeed: red overspeed, stage 'ahead' (not urgent yet).
    const farRoute = makeRoute([
      { span: 0, t: 0.6, x: 0, z: -300, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false },
    ])
    const farOver = upcomingNavSpeedLimitFor(farRoute, 0, { ...baseTelemetry, speed: 70 / 3.6 }, false)
    expect(farOver?.overspeed).toBe(true)
    expect(farOver?.urgent).toBe(false)
    expect(farOver?.stage).toBe('ahead')
    expect(farOver?.remainingRatio).toBeCloseTo(300 / 350, 2)
  })

  it('expands lookahead (450-700m) and urgent threshold (220m) for large drops (>= 25 km/h)', () => {
    // Drop 80 -> 50 (delta 30 >= 25) at 600m ahead. At speed = 35 m/s (18 * 35 = 630m), large drop is visible!
    const largeDropRoute = makeRoute([
      { span: 1, t: 0.2, x: 0, z: -600, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false },
    ])
    const shown = upcomingNavSpeedLimitFor(largeDropRoute, 0, { ...baseTelemetry, speed: 35 }, false)
    expect(shown?.limit).toBe(50)
    expect(shown?.stage).toBe('ahead')

    // Regular drop 80 -> 60 (delta 20 < 25) at 600m exceeds standard max window (550m), so stays hidden.
    const regularDropRoute = makeRoute([
      { span: 1, t: 0.2, x: 0, z: -600, limitMps: 60 / 3.6, nativeValue: 60, nativeMph: false },
    ])
    expect(upcomingNavSpeedLimitFor(regularDropRoute, 0, { ...baseTelemetry, speed: 35 }, false)).toBeNull()

    // Large drop at 200m (<= 220m urgent threshold for large drops) triggers 'slow' when overspeed.
    const largeNearRoute = makeRoute([
      { span: 0, t: 0.4, x: 0, z: -200, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false },
    ])
    const nearLarge = upcomingNavSpeedLimitFor(largeNearRoute, 0, { ...baseTelemetry, speed: 70 / 3.6 }, false)
    expect(nearLarge?.urgent).toBe(true)
    expect(nearLarge?.stage).toBe('slow')
  })

  it('promotes a lower cascaded speed limit within 250 m after the first drop', () => {
    // 90 -> 70 at 200m, then 70 -> 50 at 380m (180m later <= 250m): directly shows 50!
    const cascaded = makeRoute([
      { span: 0, t: 0.4, x: 0, z: -200, limitMps: 70 / 3.6, nativeValue: 70, nativeMph: false },
      { span: 0, t: 0.76, x: 0, z: -380, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false },
    ])
    const snap = upcomingNavSpeedLimitFor(
      cascaded,
      0,
      { ...baseTelemetry, speed: 85 / 3.6, navigationSpeedLimit: 90 / 3.6 },
      false,
    )
    expect(snap?.limit).toBe(50)
    expect(snap?.overspeed).toBe(true)

    // When the second drop is 300m after the first (> 250m), keep the nearest drop (70).
    const spaced = makeRoute([
      { span: 0, t: 0.4, x: 0, z: -200, limitMps: 70 / 3.6, nativeValue: 70, nativeMph: false },
      { span: 1, t: 0, x: 0, z: -500, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false },
    ])
    const nearest = upcomingNavSpeedLimitFor(
      spaced,
      0,
      { ...baseTelemetry, speed: 85 / 3.6, navigationSpeedLimit: 90 / 3.6 },
      false,
    )
    expect(nearest?.limit).toBe(70)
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

    const navSnap = {
      key: '0:200:50',
      limit: 50,
      direction: 'down' as const,
      distanceText: '',
      overspeed: true,
      urgent: true,
      stage: 'slow' as const,
      remainingRatio: 0.42,
    }
    const navHtml = renderToStaticMarkup(
      createElement(NavGuidancePanelView, {
        shown: { key: 's1', step: { kind: 'arrive' }, distance: '500 m', then: null },
        leaving: null,
        closing: false,
        trip: null,
        activeLanes: null,
        activeTurn: null,
        camera: null,
        speedLimit: navSnap,
        american: false,
        endingRoute: false,
        busyFuel: false,
        text: zhStrings,
      }),
    )
    expect(navHtml).toContain('nav-alerts-row')
    expect(navHtml).toContain('nav-alert-speed-limit glass is-overspeed is-urgent')
    expect(navHtml).toContain('speed-limit-pill dir-down overspeed urgent standalone has-progress stage-slow')
    expect(navHtml).toContain('请减速至')
    expect(navHtml).toContain('speed-limit-pill-progress-track')
    expect(navHtml).toContain('scaleX(0.42)')
    expect(navHtml).not.toContain('speed-limit-pill-distance')
    // Natural reading order: label appears before the sign badge in standalone nav HUD.
    expect(navHtml.indexOf('speed-limit-pill-label')).toBeLessThan(navHtml.indexOf('speed-limit-pill-sign'))

    const navEnHtml = renderToStaticMarkup(
      createElement(NavGuidancePanelView, {
        shown: { key: 's1', step: { kind: 'arrive' }, distance: '500 m', then: null },
        leaving: null,
        closing: false,
        trip: null,
        activeLanes: null,
        activeTurn: null,
        camera: null,
        speedLimit: { ...navSnap, overspeed: false, urgent: false, stage: 'ahead', remainingRatio: 0.85 },
        american: true,
        endingRoute: false,
        busyFuel: false,
        text: enStrings,
      }),
    )
    expect(navEnHtml).toContain('Drops to')
    expect(navEnHtml).not.toContain('is-overspeed')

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
