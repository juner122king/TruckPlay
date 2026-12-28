import { describe, expect, it } from 'vitest'
import type { Telemetry } from '../../shared/host'
import { useLive } from '../state/store'
import { pointOnRouteSpan } from './guidanceDistance'
import { toLngLat } from './projection'
import { type SpeedLimitMarkerPool, syncSpeedLimitMarkers } from './speedLimitMarkers'

const baseTelemetry: Telemetry = {
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  speed: 20,
  engineRpm: 1200,
  gear: 6,
  displayedGear: 6,
  cruiseControlSpeed: 60,
  fuel: 300,
  fuelRange: 800,
  navigationDistance: 10000,
  navigationTime: 600,
  navigationSpeedLimit: 80 / 3.6,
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

function makePool() {
  const markers: any[] = []
  const elements: any[] = []
  const setLngLatCalls = [0, 0]
  const lastLngLat: ([number, number] | null)[] = [null, null]
  for (let i = 0; i < 2; i++) {
    const el = { isConnected: false }
    const idx = i
    markers.push({
      getElement: () => el,
      addTo: () => {
        el.isConnected = true
      },
      remove: () => {
        el.isConnected = false
      },
      setLngLat: (lngLat: [number, number]) => {
        setLngLatCalls[idx]++
        lastLngLat[idx] = lngLat
      },
    })
    elements.push({
      badge: { className: '' },
      pin: {},
      signBox: {},
      limitText: { textContent: '' },
      pointer: {},
    })
  }
  return {
    pool: { markers, elements } as unknown as SpeedLimitMarkerPool,
    markers,
    elements,
    setLngLatCalls,
    lastLngLat,
  }
}

describe('syncSpeedLimitMarkers', () => {
  it('draws up to 2 markers, dirties only on changes, and clears on zoom-out or Route Overview', () => {
    const { pool, markers, elements, setLngLatCalls } = makePool()
    let zoom = 15
    const mockMap: any = {
      getZoom: () => zoom,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }),
      project: () => ({ x: 500, y: 500 }),
    }

    useLive.setState({
      telemetry: baseTelemetry,
      mph: false,
      game: 'ets2',
      truckersmpGame: null,
      routeNext: 0,
      route: {
        id: 1,
        nodes: [
          { position: [0, 0], forward: [0, -1] },
          { position: [0, -500], forward: [0, -1] },
        ],
        distances: [10000, 0],
        heights: [0, 0],
        paths: new Map(),
        shifts: new Map(),
        maneuvers: [],
        speedLimits: [
          { span: 0, t: 0.2, x: 0, z: -100, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false },
          { span: 0, t: 0.7, x: 0, z: -350, limitMps: 100 / 3.6, nativeValue: 100, nativeMph: false },
        ],
      },
    })

    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(markers[0].getElement().isConnected).toBe(true)
    expect(markers[1].getElement().isConnected).toBe(true)
    expect(elements[0].limitText.textContent).toBe('50')
    expect(elements[0].badge.className).toContain('dir-down')
    expect(elements[0].badge.className).toContain('overspeed')
    expect(elements[1].limitText.textContent).toBe('100')
    expect(elements[1].badge.className).toContain('dir-up')
    expect(elements[1].badge.className).toContain('three-digits')
    expect(setLngLatCalls).toEqual([1, 1])

    // Identical frame should hit WeakMap dirty check and not call setLngLat again.
    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(setLngLatCalls).toEqual([1, 1])

    // ATS switches styling to `.american`.
    useLive.setState({ game: 'ats' })
    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(elements[0].badge.className).toContain('american')

    // Zoom below CORRIDOR_MIN_ZOOM (13.5) clears markers.
    zoom = 12
    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(markers[0].getElement().isConnected).toBe(false)
    expect(markers[1].getElement().isConnected).toBe(false)

    // Route Overview (hidden = true) clears markers even at close zoom.
    zoom = 16
    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(markers[0].getElement().isConnected).toBe(true)
    syncSpeedLimitMarkers(mockMap, pool, true)
    expect(markers[0].getElement().isConnected).toBe(false)
    expect(markers[1].getElement().isConnected).toBe(false)
  })

  it('preserves MapLibre marker classes across state updates', () => {
    const classes = new Set(['maplibregl-marker', 'maplibregl-marker-anchor-bottom', 'speed-limit-badge'])
    const el = { isConnected: false }
    const marker = {
      getElement: () => el,
      addTo: () => {
        el.isConnected = true
      },
      remove: () => {
        el.isConnected = false
      },
      setLngLat: () => {},
    }
    const badge = {
      classList: {
        add: (...items: string[]) => items.forEach((item) => classes.add(item)),
        remove: (...items: string[]) => items.forEach((item) => classes.delete(item)),
      },
      get className() {
        return Array.from(classes).join(' ')
      },
      set className(value: string) {
        classes.clear()
        for (const item of value.split(/\s+/).filter(Boolean)) classes.add(item)
      },
    }
    const pool = {
      markers: [marker],
      elements: [{ badge, pin: {}, signBox: {}, limitText: { textContent: '' }, pointer: {} }],
    } as unknown as SpeedLimitMarkerPool
    const mockMap: any = {
      getZoom: () => 16,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }),
      project: () => ({ x: 500, y: 500 }),
    }

    useLive.setState({
      telemetry: baseTelemetry,
      mph: false,
      game: 'ets2',
      truckersmpGame: null,
      routeNext: 0,
      route: {
        id: 2,
        nodes: [
          { position: [0, 0], forward: [0, -1] },
          { position: [0, -500], forward: [0, -1] },
        ],
        distances: [10000, 0],
        heights: [0, 0],
        paths: new Map(),
        shifts: new Map(),
        maneuvers: [],
        speedLimits: [{ span: 0, t: 0.2, x: 0, z: -100, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false }],
      },
    })

    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(classes.has('maplibregl-marker')).toBe(true)
    expect(classes.has('maplibregl-marker-anchor-bottom')).toBe(true)
    expect(classes.has('speed-limit-badge')).toBe(true)
    expect(classes.has('dir-down')).toBe(true)
    expect(classes.has('overspeed')).toBe(true)

    // Switch to an ATS 100-limit increase: MapLibre classes remain intact and old dynamic classes clear.
    useLive.setState({
      game: 'ats',
      route: {
        id: 3,
        nodes: [
          { position: [0, 0], forward: [0, -1] },
          { position: [0, -500], forward: [0, -1] },
        ],
        distances: [10000, 0],
        heights: [0, 0],
        paths: new Map(),
        shifts: new Map(),
        maneuvers: [],
        speedLimits: [{ span: 0, t: 0.4, x: 0, z: -200, limitMps: 100 / 3.6, nativeValue: 100, nativeMph: false }],
      },
    })
    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(classes.has('maplibregl-marker')).toBe(true)
    expect(classes.has('maplibregl-marker-anchor-bottom')).toBe(true)
    expect(classes.has('dir-up')).toBe(true)
    expect(classes.has('dir-down')).toBe(false)
    expect(classes.has('overspeed')).toBe(false)
    expect(classes.has('american')).toBe(true)
    expect(classes.has('three-digits')).toBe(true)
  })

  it('places markers directly onto the shift-adjusted drawn navigation line', () => {
    const { pool, lastLngLat } = makePool()
    const mockMap: any = {
      getZoom: () => 16,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }),
      project: () => ({ x: 500, y: 500 }),
    }
    const route = {
      id: 4,
      nodes: [
        { position: [0, 0] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, -500] as [number, number], forward: [0, -1] as [number, number] },
      ],
      distances: [10000, 0],
      heights: [0, 0],
      paths: new Map(),
      // Divided highway: drawn purple route line is shifted +6 m east onto the northbound carriageway.
      shifts: new Map([
        [0, 6],
        [1, 6],
      ]),
      maneuvers: [],
      speedLimits: [{ span: 0, t: 0.2, x: 0, z: -100, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false }],
    }

    useLive.setState({
      telemetry: { ...baseTelemetry, x: 6 },
      mph: false,
      game: 'ets2',
      truckersmpGame: null,
      routeNext: 0,
      route,
    })

    syncSpeedLimitMarkers(mockMap, pool, false)
    const expected = toLngLat(6, -100)
    expect(lastLngLat[0]).not.toBeNull()
    expect(lastLngLat[0]![0]).toBeCloseTo(expected[0], 8)
    expect(lastLngLat[0]![1]).toBeCloseTo(expected[1], 8)

    // Verify pointOnRouteSpan boundary values and invalid inputs.
    expect(pointOnRouteSpan(route, 0, 0)).toEqual([6, 0])
    expect(pointOnRouteSpan(route, 0, 1)).toEqual([6, -500])
    expect(pointOnRouteSpan(route, 2, 0.5)).toBeNull()
    expect(pointOnRouteSpan(null, 0, 0.5)).toBeNull()
  })

  it('filters minor speed deltas (< 10 km/h) and applies overspeed tolerance (+5 km/h) on map signs', () => {
    const { pool, markers, elements } = makePool()
    const mockMap: any = {
      getZoom: () => 16,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }),
      project: () => ({ x: 500, y: 500 }),
    }
    const route = {
      id: 5,
      nodes: [
        { position: [0, 0] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, -700] as [number, number], forward: [0, -1] as [number, number] },
      ],
      distances: [14000, 0],
      heights: [0, 0],
      paths: new Map(),
      shifts: new Map(),
      maneuvers: [],
      speedLimits: [
        // Minor 5 km/h drop (80 -> 75) should be filtered out.
        { span: 0, t: 0.15, x: 0, z: -105, limitMps: 75 / 3.6, nativeValue: 75, nativeMph: false },
        // Real drop to 50 at 210m and speed increase to 100 at 680m (within 700m marker horizon).
        { span: 0, t: 0.3, x: 0, z: -210, limitMps: 50 / 3.6, nativeValue: 50, nativeMph: false },
        { span: 0, t: 0.97, x: 0, z: -679, limitMps: 100 / 3.6, nativeValue: 100, nativeMph: false },
      ],
    }

    // At 53 km/h (+3 km/h < 5 km/h tolerance): sign shows 50 without overspeed pulse; second marker shows 100 increase.
    useLive.setState({
      telemetry: { ...baseTelemetry, speed: 53 / 3.6 },
      mph: false,
      game: 'ets2',
      truckersmpGame: null,
      routeNext: 0,
      route,
    })
    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(markers[0].getElement().isConnected).toBe(true)
    expect(markers[1].getElement().isConnected).toBe(true)
    expect(elements[0].limitText.textContent).toBe('50')
    expect(elements[0].badge.className).toContain('dir-down')
    expect(elements[0].badge.className).not.toContain('overspeed')
    expect(elements[1].limitText.textContent).toBe('100')
    expect(elements[1].badge.className).toContain('dir-up')

    // At 55 km/h (+5 km/h >= tolerance): sign activates overspeed halo.
    useLive.setState({ telemetry: { ...baseTelemetry, speed: 55 / 3.6 } })
    syncSpeedLimitMarkers(mockMap, pool, false)
    expect(elements[0].badge.className).toContain('overspeed')
  })
})
