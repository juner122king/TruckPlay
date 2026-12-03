import { afterEach, describe, expect, it, vi } from 'vitest'
import { strings as zhStrings } from '../state/strings/zh_cn'
import type { MapLabel } from './mapData'
import type { Destination } from './places'
import { toLngLat } from './projection'
import {
  createOverviewSession,
  layoutEndpointPills,
  resolveOverviewEndpointLabels,
  routeBounds,
  sampleRoutePoints,
} from './routeOverview'
import type { Point } from './route'

afterEach(() => vi.useRealTimers())

describe('current-route overview session', () => {
  function setup() {
    vi.useFakeTimers()
    const change = vi.fn(),
      back = vi.fn(),
      lockChange = vi.fn()
    const session = createOverviewSession(change, back, lockChange)
    return { session, change, back, lockChange }
  }
  it('hides cards on entry and restores navigation after exactly 15 seconds', () => {
    const { session, change, back } = setup()
    session.enter()
    expect(change).toHaveBeenLastCalledWith(true)
    vi.advanceTimersByTime(14999)
    expect(back).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(change).toHaveBeenLastCalledWith(false)
    expect(back).toHaveBeenCalledTimes(1)
    expect(session.active()).toBe(false)
  })
  it('only explicit activity resets the deadline, not animation or telemetry', () => {
    const { session, back } = setup()
    session.enter()
    vi.advanceTimersByTime(14000)
    session.touch()
    vi.advanceTimersByTime(14000)
    expect(back).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(back).toHaveBeenCalledTimes(1)
  })
  it('never recentres in the middle of a long drag and restarts on release', () => {
    const { session, back } = setup()
    session.enter()
    session.hold(true)
    vi.advanceTimersByTime(60000)
    expect(back).not.toHaveBeenCalled()
    session.hold(false)
    vi.advanceTimersByTime(15000)
    expect(back).toHaveBeenCalledTimes(1)
  })
  it('manual return, leaving maps and disposal cancel the pending callback', () => {
    const { session, back } = setup()
    session.enter()
    session.exit()
    session.exit()
    vi.advanceTimersByTime(60000)
    expect(back).not.toHaveBeenCalled()
    session.enter()
    vi.advanceTimersByTime(15000)
    expect(back).toHaveBeenCalledTimes(1)
  })
  it('supports locking overview so it never auto-returns until explicitly exited', () => {
    const { session, change, back, lockChange } = setup()
    expect(session.mode()).toBe('off')

    session.enter()
    expect(session.mode()).toBe('timed')
    expect(session.locked()).toBe(false)
    vi.advanceTimersByTime(10000)

    session.lock()
    expect(session.mode()).toBe('locked')
    expect(session.locked()).toBe(true)
    expect(lockChange).toHaveBeenLastCalledWith(true)

    vi.advanceTimersByTime(60000)
    session.touch()
    session.hold(true)
    session.hold(false)
    vi.advanceTimersByTime(60000)
    expect(back).not.toHaveBeenCalled()
    expect(session.active()).toBe(true)

    session.exit()
    expect(session.mode()).toBe('off')
    expect(session.locked()).toBe(false)
    expect(lockChange).toHaveBeenLastCalledWith(false)
    expect(change).toHaveBeenLastCalledWith(false)
  })
  it('handles long, looping, short and missing routes', () => {
    expect(routeBounds([])).toBeNull()
    expect(routeBounds([[NaN, Infinity]])).toBeNull()
    expect(routeBounds([[10, 20]])).toEqual([
      [-5, 5],
      [25, 35],
    ])
    expect(
      routeBounds([
        [0, 0],
        [200, -100],
        [0, 0],
      ]),
    ).toEqual([
      [0, -100],
      [200, 0],
    ])
    const points: Point[] = Array.from({ length: 200000 }, (_, i) => [i, -i])
    expect(routeBounds(points)).toEqual([
      [0, -199999],
      [199999, 0],
    ])
  })
})

describe('overview endpoint address labels & placement', () => {
  const labels: MapLabel[] = [
    { name: 'Berlin', localized: '柏林', kind: 'city', at: toLngLat(0, 0), population: 3_500_000 },
    { name: 'München', localized: '慕尼黑', kind: 'city', at: toLngLat(20_000, 15_000), population: 1_500_000 },
  ]
  const places: Destination[] = [
    { kind: 'fuel', name: 'Shell', city: '柏林', at: toLngLat(120, 80), node: 'a1' },
    { kind: 'company', name: 'LKW', city: '慕尼黑', at: toLngLat(20_100, 15_050), node: 'b2' },
  ]

  it('resolves nearby place/city for origin and job company + city for freight destination', () => {
    const res = resolveOverviewEndpointLabels({
      originPoint: [100, 50],
      destinationPoint: [20_100, 15_050],
      job: {
        active: true,
        cargoLoaded: true,
        special: false,
        cargo: 'Electronics',
        cargoMass: 12_000,
        sourceCity: '柏林',
        sourceCompany: 'Tradeaux',
        destinationCity: '慕尼黑',
        destinationCompany: 'EuroGoodies',
        deliveryTime: 2000,
        plannedDistanceKm: 580,
        income: 12_000,
      },
      routeTargets: [],
      places,
      labels,
      kindNames: zhStrings.destinations.kinds,
    })
    expect(res.origin).toEqual({ text: 'Shell · 柏林', city: '柏林' })
    expect(res.destination).toEqual({ text: 'EuroGoodies · 慕尼黑', city: '慕尼黑' })
  })

  it('resolves pickup company before cargo is loaded and free-roam UID place / nearest city fallback', () => {
    const pickup = resolveOverviewEndpointLabels({
      originPoint: [1_500, 200],
      destinationPoint: [20_000, 15_000],
      job: {
        active: true,
        cargoLoaded: false,
        special: false,
        cargo: 'Timber',
        cargoMass: 18_000,
        sourceCity: '柏林',
        sourceCompany: 'Tradeaux',
        destinationCity: '慕尼黑',
        destinationCompany: 'EuroGoodies',
        deliveryTime: 2000,
        plannedDistanceKm: 580,
        income: 12_000,
      },
      routeTargets: [],
      places,
      labels,
      kindNames: zhStrings.destinations.kinds,
    })
    expect(pickup.origin).toEqual({ text: '柏林', city: '柏林' })
    expect(pickup.destination).toEqual({ text: 'Tradeaux · 柏林', city: '柏林' })

    const freeRoamUid = resolveOverviewEndpointLabels({
      originPoint: [1_500, 200],
      destinationPoint: [20_100, 15_050],
      job: null,
      routeTargets: [{ uid: 'b2', position: [20_100, 15_050], nodeIndex: 10, locked: false }],
      places,
      labels,
      kindNames: zhStrings.destinations.kinds,
    })
    expect(freeRoamUid.destination).toEqual({ text: 'LKW · 慕尼黑', city: '慕尼黑' })

    const freeRoamPin = resolveOverviewEndpointLabels({
      originPoint: [50_000, 50_000],
      destinationPoint: [21_000, 15_500],
      job: null,
      routeTargets: [],
      places,
      labels,
      kindNames: zhStrings.destinations.kinds,
    })
    expect(freeRoamPin.origin).toBeNull()
    expect(freeRoamPin.destination).toEqual({ text: '慕尼黑', city: '慕尼黑' })
  })

  it('faces origin and destination pills away from each other and hides origin when too close', () => {
    expect(layoutEndpointPills({ x: 200, y: 120 }, { x: 420, y: 360 })).toEqual({
      originPlacement: 'above',
      destPlacement: 'below',
    })
    expect(layoutEndpointPills({ x: 200, y: 380 }, { x: 420, y: 120 })).toEqual({
      originPlacement: 'below',
      destPlacement: 'above',
    })
    expect(layoutEndpointPills({ x: 200, y: 200 }, { x: 220, y: 220 })).toEqual({
      originPlacement: 'hidden',
      destPlacement: 'above',
    })
    expect(layoutEndpointPills(null, { x: 220, y: 220 })).toEqual({
      originPlacement: 'hidden',
      destPlacement: 'above',
    })
  })

  it('downsamples long routes to bounded points preserving start and end', () => {
    const line: Point[] = Array.from({ length: 500 }, (_, i) => [i * 10, i * 5])
    const sampled = sampleRoutePoints(line, 32)
    expect(sampled).toHaveLength(32)
    expect(sampled[0]).toEqual([0, 0])
    expect(sampled[sampled.length - 1]).toEqual([4990, 2495])
  })
})
