import { describe, expect, it } from 'vitest'
import type { Telemetry } from '../../shared/host'
import { useLive } from '../state/store'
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
      setLngLat: () => {
        setLngLatCalls[idx]++
      },
    })
    elements.push({
      badge: { className: '' },
      pin: {},
      dirIcon: { innerHTML: '' },
      signBox: {},
      limitText: { textContent: '' },
    })
  }
  return { pool: { markers, elements } as unknown as SpeedLimitMarkerPool, markers, elements, setLngLatCalls }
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
})
