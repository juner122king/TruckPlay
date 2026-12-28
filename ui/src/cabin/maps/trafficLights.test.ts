import { describe, expect, it } from 'vitest'
import type { SemaphoreInfo, Telemetry } from '../../shared/host'
import { useLive } from '../state/store'
import {
  nearestTrafficLightAhead,
  syncTrafficLights,
  trafficLightStateClass,
  type TrafficLightPool,
  upcomingTrafficLightsAhead,
} from './trafficLights'

const baseTelemetry: Telemetry = {
  x: 0,
  y: 0,
  z: 0,
  // 0 heading in turns: north (-z direction)
  heading: 0,
  pitch: 0,
  roll: 0,
  speed: 10,
  engineRpm: 1200,
  gear: 6,
  displayedGear: 6,
  cruiseControlSpeed: 60,
  fuel: 300,
  fuelRange: 800,
  navigationDistance: 1000,
  navigationTime: 120,
  navigationSpeedLimit: 80,
  gameTime: 500,
  multiplayerTimeOffset: 0,
  localScale: 19,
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

describe('nearestTrafficLightAhead', () => {
  it('detects a traffic light ahead in north direction (-z)', () => {
    const semaphores: SemaphoreInfo[] = [
      { x: 5, y: 0, z: -50, heading: 0.5, state: 2, countdown: 12.5, duration: 30 },
      { x: 5, y: 0, z: -150, heading: 0.5, state: 0, countdown: 25.0, duration: 40 },
    ]
    const nearest = nearestTrafficLightAhead(semaphores, baseTelemetry)
    expect(nearest).not.toBeNull()
    expect(nearest?.semaphore.countdown).toBe(12.5)
    expect(nearest?.distance).toBeCloseTo(50, 1)
  })

  it('ignores traffic lights behind, on adjacent streets, or on overpasses in free-driving mode', () => {
    const semaphores: SemaphoreInfo[] = [
      // Behind (+z when heading north)
      { x: 0, y: 0, z: 50, heading: 0, state: 2, countdown: 10, duration: 30 },
      // Adjacent parallel street (25m lateral, previously allowed by 45m corridor)
      { x: 25, y: 0, z: -60, heading: 0, state: 0, countdown: 20, duration: 30 },
      // Near cross-street signal (14m lateral at only 15m ahead, outside tapered cone)
      { x: 14, y: 0, z: -15, heading: 0, state: 1, countdown: 15, duration: 30 },
      // Overpass signal directly above (y = 18m vs truck y = 0m)
      { x: 2, y: 18, z: -50, heading: 0, state: 1, countdown: 12, duration: 30 },
      // Inactive / off (state 4)
      { x: 2, y: 0, z: -40, heading: 0, state: 4, countdown: 0, duration: 0 },
    ]
    const nearest = nearestTrafficLightAhead(semaphores, baseTelemetry)
    expect(nearest).toBeNull()
  })

  it('ignores traffic lights straight ahead of the truck nose when the active navigation route turns away', () => {
    // Reproduces the yard-exit scenario: truck faces North (heading 0), and a traffic light sits 110m
    // North at (4, -110), but the active route goes West and then turns South, never going North.
    const route = {
      nodes: [
        { position: [-10, -5] as [number, number], forward: [-1, 0] as [number, number] },
        { position: [-60, -5] as [number, number], forward: [-1, 0] as [number, number] },
        { position: [-60, 80] as [number, number], forward: [0, 1] as [number, number] },
      ],
    }
    const semaphores: SemaphoreInfo[] = [{ x: 4, y: 0, z: -110, heading: 0.5, state: 1, countdown: 19, duration: 30 }]
    const nearest = nearestTrafficLightAhead(semaphores, baseTelemetry, route, 0)
    expect(nearest).toBeNull()
  })

  it('matches only traffic lights along the active navigation route and ignores non-route lights past a turn', () => {
    // Route goes North from (0, 0) to (0, -60), then turns West to (-100, -60).
    const route = {
      nodes: [
        { position: [0, 0] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, -60] as [number, number], forward: [0, -1] as [number, number] },
        { position: [-100, -60] as [number, number], forward: [-1, 0] as [number, number] },
      ],
      paths: new Map<number, [number, number][]>([
        [
          1,
          [
            [0, -60],
            [-15, -60],
            [-40, -60],
            [-100, -60],
          ],
        ],
      ]),
    }
    const semaphores: SemaphoreInfo[] = [
      // Non-route traffic light continuing straight North at (3, -120)
      { x: 3, y: 0, z: -120, heading: 0.5, state: 1, countdown: 19, duration: 30 },
      // On-route traffic light along the Westbound road after the turn at (-55, -55)
      { x: -55, y: 0, z: -55, heading: 0.25, state: 3, countdown: 14, duration: 30 },
    ]
    const nearest = nearestTrafficLightAhead(semaphores, baseTelemetry, route, 1)
    expect(nearest).not.toBeNull()
    expect(nearest?.semaphore.countdown).toBe(14)
  })

  it('works when truck is heading east (0.75 turns, +x)', () => {
    // East: heading = 0.75
    const eastTelemetry: Telemetry = {
      ...baseTelemetry,
      heading: 0.75,
    }
    const semaphores: SemaphoreInfo[] = [
      // 80m ahead east (+x), 4m right (+z)
      { x: 80, y: 0, z: 4, heading: 0.25, state: 0, countdown: 18, duration: 30 },
      // 200m ahead east (+x)
      { x: 200, y: 0, z: 0, heading: 0.25, state: 2, countdown: 5, duration: 30 },
    ]
    const nearest = nearestTrafficLightAhead(semaphores, eastTelemetry)
    expect(nearest).not.toBeNull()
    expect(nearest?.semaphore.countdown).toBe(18)
    expect(nearest?.distance).toBeCloseTo(80, 1)
  })

  it('ignores near-side opposing and perpendicular cross-street poles at an ATS T-junction', () => {
    // Reproduces ATS `us_cross_2-1-2_city_t_2-1-2_city_tmpl` (`tr_sem_prof.base_left3`):
    // Truck approaches heading South (0.5 turns, +z) along x = -6 from z = -40.
    // Near-side opposing left-turn pole sits 17m ahead (heading ~North, turns green 16s earlier).
    // Near-side perpendicular T-stem pole sits 32m ahead (heading East, turns green 26s earlier).
    // Actual far-side pole for our approach sits 65m ahead (heading South, 44s red).
    const southTelemetry: Telemetry = { ...baseTelemetry, x: -6, z: -40, heading: 0.5 }
    const route = {
      nodes: [
        { position: [-6, -50] as [number, number], forward: [0, 1] as [number, number] },
        { position: [-6, 80] as [number, number], forward: [0, 1] as [number, number] },
      ],
    }
    const semaphores: SemaphoreInfo[] = [
      // Near-side opposing protected left-turn pole (facing ~North, 28s red -> 16s faster!)
      { x: -14.3, y: 0, z: -22.8, heading: 0.04, state: 1, kind: 1, countdown: 28, duration: 54 },
      // Near-side perpendicular T-stem pole (facing East = 0.75 turns, 2s red -> 26s faster!)
      { x: 6, y: 0, z: -8, heading: 0.75, state: 1, kind: 0, countdown: 2, duration: 44 },
      // Actual far-side Southbound pole (facing South = 0.5 turns, 44s red)
      { x: -15.9, y: 0, z: 25.3, heading: 0.5, state: 1, kind: 0, countdown: 44, duration: 44 },
    ]
    const nearest = nearestTrafficLightAhead(semaphores, southTelemetry, route, 0)
    expect(nearest).not.toBeNull()
    expect(nearest?.semaphore.countdown).toBe(44)
  })

  it('prefers tightly aligned main light over closer angled auxiliary light on the same pole', () => {
    // Northbound (0 turns, -z): straight light at 0° (`heading: 0`) vs angled corner auxiliary light at ~37° (`heading: 0.896`)
    const semaphores: SemaphoreInfo[] = [
      { x: 13.5, y: 0, z: -55.9, heading: 0.896, state: 1, kind: 0, countdown: 12, duration: 44 },
      { x: 13.5, y: 0, z: -56.1, heading: 0, state: 1, kind: 0, countdown: 28, duration: 28 },
    ]
    const nearest = nearestTrafficLightAhead(semaphores, baseTelemetry)
    expect(nearest).not.toBeNull()
    expect(nearest?.semaphore.countdown).toBe(28)
  })

  it('separates protected left-turn arrows from through lights using route turn intent and left blinker', () => {
    // Northbound (0 turns, -z) with side-by-side left-turn arrow (kind: 1, closer by 0.5m) and through light (kind: 0)
    const semaphores: SemaphoreInfo[] = [
      { x: 4, y: 0, z: -59.5, heading: 0, state: 1, kind: 1, countdown: 10, duration: 54 },
      { x: 6, y: 0, z: -60.0, heading: 0, state: 1, kind: 0, countdown: 26, duration: 44 },
    ]

    // Going straight on route -> must pick standard through light (26s), NOT closer left-turn arrow (10s)
    const straightRoute = {
      nodes: [
        { position: [0, 0] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, -140] as [number, number], forward: [0, -1] as [number, number] },
      ],
    }
    expect(nearestTrafficLightAhead(semaphores, baseTelemetry, straightRoute, 0)?.semaphore.countdown).toBe(26)

    // Turning left on route (North -> West at z = -60) -> should pick protected left-turn arrow (10s)
    const leftRoute = {
      nodes: [
        { position: [0, 0] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, -60] as [number, number], forward: [0, -1] as [number, number] },
        { position: [-100, -60] as [number, number], forward: [-1, 0] as [number, number] },
      ],
    }
    expect(nearestTrafficLightAhead(semaphores, baseTelemetry, leftRoute, 0)?.semaphore.countdown).toBe(10)

    // Free-driving without left blinker -> picks standard through light (26s)
    expect(nearestTrafficLightAhead(semaphores, baseTelemetry)?.semaphore.countdown).toBe(26)
    // Free-driving with left blinker enabled -> picks protected left-turn arrow (10s)
    expect(nearestTrafficLightAhead(semaphores, { ...baseTelemetry, leftBlinker: true })?.semaphore.countdown).toBe(10)
  })

  it('captures US far-side traffic light across a T-junction turn instead of exit-road cross-traffic light', () => {
    // Approaching T-stem heading East (0.75 turns, +x) from (-40, 4) to (0, 4), then turning South (0, +80)
    const eastTelemetry: Telemetry = { ...baseTelemetry, x: -40, z: 4, heading: 0.75 }
    const turnRightRoute = {
      nodes: [
        { position: [-40, 4] as [number, number], forward: [1, 0] as [number, number] },
        { position: [0, 4] as [number, number], forward: [1, 0] as [number, number] },
        { position: [0, 80] as [number, number], forward: [0, 1] as [number, number] },
      ],
    }
    const semaphores: SemaphoreInfo[] = [
      // T-stem far-side light at (+12.6, +14.8), facing East (0.75 turns), 38s red
      { x: 12.6, y: 0, z: 14.8, heading: 0.75, state: 1, kind: 0, countdown: 38, duration: 44 },
      // Cross-road Southbound light at (-15.9, +25.3), facing South (0.5 turns), 12s red
      { x: -15.9, y: 0, z: 25.3, heading: 0.5, state: 1, kind: 0, countdown: 12, duration: 44 },
    ]
    const nearest = nearestTrafficLightAhead(semaphores, eastTelemetry, turnRightRoute, 0)
    expect(nearest).not.toBeNull()
    expect(nearest?.semaphore.countdown).toBe(38)
  })

  it('matches wide US multi-lane far-side poles up to 22m laterally and falls back to 180-deg UK poles', () => {
    // Wide US road: truck in left lane, far-side curb pole 19m to the right, facing North (0 turns)
    const straightRoute = {
      nodes: [
        { position: [0, 0] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, -120] as [number, number], forward: [0, -1] as [number, number] },
      ],
    }
    const wideUs: SemaphoreInfo[] = [
      { x: 19, y: 0, z: -70, heading: 0, state: 1, kind: 0, countdown: 33, duration: 44 },
    ]
    expect(nearestTrafficLightAhead(wideUs, baseTelemetry, straightRoute, 0)?.semaphore.countdown).toBe(33)

    // UK left-hand prefab: only 180°-opposite pole exists at this intersection -> fallback matches it
    const ukOnly: SemaphoreInfo[] = [
      { x: -5, y: 0, z: -30, heading: 0.5, state: 1, kind: 0, countdown: 19, duration: 23 },
    ]
    expect(nearestTrafficLightAhead(ukOnly, baseTelemetry, straightRoute, 0)?.semaphore.countdown).toBe(19)
  })

  it('keeps locking onto the approach left-turn arrow at an ATS 4-way intersection all the way to the stop line', () => {
    // Real geometry from `us_cross_2-1-2_city_x_2-1-2_city_tmpl.ppd`:
    // Entry node at (-2, 28) heading North (0, -1), left exit node at (-28, -2) heading West (-1, 0).
    // Far-side approach poles sit at z = -22.2 (50.2m past entry node): left_turn (kind 1, 70s red) & double_cut (kind 0, 60s red).
    // Exit-road Westbound poles sit at (-22.3, -12.5/-13.5) heading West (0.25 turns).
    const semaphores: SemaphoreInfo[] = [
      { x: 12.2, y: 0, z: -22.2, heading: 0, state: 1, kind: 1, countdown: 55, duration: 70 },
      { x: 13.2, y: 0, z: -22.2, heading: 0, state: 1, kind: 0, countdown: 41, duration: 60 },
      { x: -12.5, y: 0, z: 21.7, heading: 0.5, state: 1, kind: 1, countdown: 14, duration: 70 },
      { x: -13.5, y: 0, z: 21.7, heading: 0.5, state: 1, kind: 0, countdown: 12, duration: 60 },
      { x: -22.3, y: 0, z: -12.5, heading: 0.25, state: 1, kind: 1, countdown: 35, duration: 70 },
      { x: -22.3, y: 0, z: -13.5, heading: 0.25, state: 1, kind: 0, countdown: 25, duration: 60 },
    ]
    const leftRoute = {
      nodes: [
        { position: [0, 80] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, 28] as [number, number], forward: [0, -1] as [number, number] },
        { position: [-28, -4] as [number, number], forward: [-1, 0] as [number, number] },
        { position: [-100, -4] as [number, number], forward: [-1, 0] as [number, number] },
      ],
    }

    // Approaching from 80m, 50m, 35m, and stopped past the entry node at z = 25m / 20m / 15m waiting to turn left
    for (const z of [80, 50, 35, 25, 20, 15]) {
      const truck: Telemetry = { ...baseTelemetry, x: 0, z, heading: 0 }
      const match = nearestTrafficLightAhead(semaphores, truck, leftRoute, 0)
      expect(match?.semaphore.countdown, `z=${z}`).toBe(55)
    }

    // Straight route across the same 4-way intersection picks the approach through signal (41s)
    const straightRoute = {
      nodes: [
        { position: [4, 80] as [number, number], forward: [0, -1] as [number, number] },
        { position: [4, 28] as [number, number], forward: [0, -1] as [number, number] },
        { position: [4, -28] as [number, number], forward: [0, -1] as [number, number] },
        { position: [4, -100] as [number, number], forward: [0, -1] as [number, number] },
      ],
    }
    for (const z of [80, 35, 20]) {
      const truck: Telemetry = { ...baseTelemetry, x: 4, z, heading: 0 }
      const match = nearestTrafficLightAhead(semaphores, truck, straightRoute, 0)
      expect(match?.semaphore.countdown, `straight z=${z}`).toBe(41)
    }

    // Free-driving stopped at z = 20 (37..42m from far-side poles): no blinker picks through (41s), left blinker picks left_turn (55s)
    expect(
      nearestTrafficLightAhead(semaphores, { ...baseTelemetry, x: 4, z: 20, heading: 0 })?.semaphore.countdown,
    ).toBe(41)
    expect(
      nearestTrafficLightAhead(semaphores, { ...baseTelemetry, x: 1, z: 20, heading: 0, leftBlinker: true })?.semaphore
        .countdown,
    ).toBe(55)
  })

  it('does not let an exit-road straight light override our approach light on an unprotected left turn', () => {
    // 4-way intersection where Northbound approach has only a standard through signal (no protected left arrow),
    // while the Westbound exit road 35m ahead also has a standard signal (wantLeft=false).
    const semaphores: SemaphoreInfo[] = [
      { x: 13.2, y: 0, z: -22.2, heading: 0, state: 1, kind: 0, countdown: 44, duration: 44 },
      { x: -22.3, y: 0, z: -13.5, heading: 0.25, state: 1, kind: 0, countdown: 18, duration: 44 },
    ]
    const leftRoute = {
      nodes: [
        { position: [0, 60] as [number, number], forward: [0, -1] as [number, number] },
        { position: [0, 28] as [number, number], forward: [0, -1] as [number, number] },
        { position: [-28, -4] as [number, number], forward: [-1, 0] as [number, number] },
        { position: [-90, -4] as [number, number], forward: [-1, 0] as [number, number] },
      ],
    }
    const match = nearestTrafficLightAhead(semaphores, { ...baseTelemetry, x: 0, z: 25, heading: 0 }, leftRoute, 0)
    expect(match?.semaphore.countdown).toBe(44)
  })

  it('prefers far-side forward light across wide 20m-median US divided intersections (75m+ depth)', () => {
    // Reproduces `us_cross_2-2_country_20m_x_2-1-2_country_tmpl.ppd`: near-side opposing pole is 75m closer than far-side pole.
    const semaphores: SemaphoreInfo[] = [
      { x: -13, y: 0, z: 26, heading: 0.5, state: 1, kind: 0, countdown: 12, duration: 60 },
      { x: 14, y: 0, z: -49, heading: 0, state: 1, kind: 0, countdown: 48, duration: 60 },
    ]
    const straightRoute = {
      nodes: [
        { position: [4, 60] as [number, number], forward: [0, -1] as [number, number] },
        { position: [4, -100] as [number, number], forward: [0, -1] as [number, number] },
      ],
    }
    const match = nearestTrafficLightAhead(semaphores, { ...baseTelemetry, x: 4, z: 45, heading: 0 }, straightRoute, 0)
    expect(match?.semaphore.countdown).toBe(48)
  })

  it('maps Prism3D semaphore states to correct CSS classes', () => {
    // 0: Yellow, 1: Red, 2: Red+Amber, 3: Green
    expect(trafficLightStateClass(0)).toBe('traffic-yellow')
    expect(trafficLightStateClass(1)).toBe('traffic-red')
    expect(trafficLightStateClass(2)).toBe('traffic-red-amber')
    expect(trafficLightStateClass(3)).toBe('traffic-green')
    expect(trafficLightStateClass(4)).toBe('traffic-off')
  })

  it('groups distinct left, straight, and right signals at the upcoming intersection while preserving primary intent', () => {
    const semaphores: SemaphoreInfo[] = [
      { x: 11.2, y: 0, z: -42, heading: 0, state: 1, kind: 1, countdown: 55, duration: 70 },
      { x: 12.2, y: 0, z: -42, heading: 0, state: 3, kind: 0, countdown: 18, duration: 60 },
      { x: 13.2, y: 0, z: -42, heading: 0, state: 0, kind: 2, countdown: 3, duration: 30 },
      // Perpendicular cross-street light must be excluded from the group
      { x: -12, y: 0, z: -20, heading: 0.75, state: 1, kind: 0, countdown: 9, duration: 40 },
    ]
    const group = upcomingTrafficLightsAhead(semaphores, { ...baseTelemetry, x: 4, z: 0, heading: 0 })
    expect(group).not.toBeNull()
    expect(group?.signals.map((s) => [s.direction, s.semaphore.countdown])).toEqual([
      ['left', 55],
      ['straight', 18],
      ['right', 3],
    ])
    expect(group?.primary.direction).toBe('straight')
    expect(group?.anchor[0]).toBeCloseTo(12.2, 2)
    expect(group?.anchor[1]).toBeCloseTo(-42, 2)

    const rightBlinkerGroup = upcomingTrafficLightsAhead(semaphores, {
      ...baseTelemetry,
      x: 4,
      z: 0,
      heading: 0,
      rightBlinker: true,
    })
    expect(rightBlinkerGroup?.primary.direction).toBe('right')
    expect(rightBlinkerGroup?.primary.semaphore.countdown).toBe(3)
  })

  it('syncTrafficLights activates only the single nearest marker and renders multi-direction cells independently', () => {
    const makeMockCell = () => {
      const classes = new Set(['traffic-light-cell'])
      const attrs = new Map<string, string>()
      return {
        root: {
          style: { display: 'none' },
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
        },
        housing: {},
        meta: { style: { display: '' } },
        dirBox: { style: { display: '' } },
        dirPath: {
          setAttribute: (k: string, v: string) => attrs.set(k, v),
          getAttribute: (k: string) => attrs.get(k) ?? null,
        },
        timer: { style: { display: '' }, textContent: '' },
      }
    }

    const markers: any[] = []
    const elements: any[] = []
    for (let i = 0; i < 4; i++) {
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
      markers.push(marker)
      elements.push({
        badge: { className: '' },
        pin: {},
        cells: [makeMockCell(), makeMockCell(), makeMockCell()],
      })
    }
    const pool = { markers, elements } as unknown as TrafficLightPool

    const mockMap: any = {
      getZoom: () => 16,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }),
      project: () => ({ x: 500, y: 500 }),
    }

    // Multi-phase ATS intersection: protected left (2.2s urgent red) + straight (24s green)
    useLive.setState({
      telemetry: baseTelemetry,
      route: null,
      routeNext: 0,
      semaphores: [
        { x: 2, y: 0, z: -40, heading: 0, state: 1, kind: 1, countdown: 2.2, duration: 54 },
        { x: 4, y: 0, z: -40, heading: 0, state: 3, kind: 0, countdown: 24.0, duration: 40 },
        { x: 3, y: 0, z: -120, heading: 0, state: 0, kind: 0, countdown: 3.0, duration: 30 },
      ],
    })

    syncTrafficLights(mockMap, pool)

    expect(pool.markers[0].getElement().isConnected).toBe(true)
    expect(pool.elements[0].badge.className).toContain('is-multi')
    expect(pool.elements[0].cells[0].root.style.display).toBe('inline-flex')
    expect(pool.elements[0].cells[0].root.className).toContain('dir-left')
    expect(pool.elements[0].cells[0].root.className).toContain('traffic-red')
    expect(pool.elements[0].cells[0].root.className).toContain('urgent')
    expect(pool.elements[0].cells[0].dirBox.style.display).toBe('inline-flex')
    expect(pool.elements[0].cells[0].timer.textContent).toBe('3')

    expect(pool.elements[0].cells[1].root.style.display).toBe('inline-flex')
    expect(pool.elements[0].cells[1].root.className).toContain('dir-straight')
    expect(pool.elements[0].cells[1].root.className).toContain('traffic-green')
    expect(pool.elements[0].cells[1].root.className).not.toContain('urgent')
    expect(pool.elements[0].cells[1].dirBox.style.display).toBe('inline-flex')
    expect(pool.elements[0].cells[1].timer.textContent).toBe('24')

    expect(pool.elements[0].cells[2].root.style.display).toBe('none')

    for (let i = 1; i < pool.markers.length; i++) {
      expect(pool.markers[i].getElement().isConnected).toBe(false)
    }
  })

  it('syncTrafficLights hides active markers when hidden and omits direction arrows for single standard lights', () => {
    const makeMockCell = () => ({
      root: { style: { display: 'none' }, className: '' },
      housing: {},
      meta: { style: { display: '' } },
      dirBox: { style: { display: '' } },
      dirPath: { setAttribute: () => {} },
      timer: { style: { display: '' }, textContent: '' },
    })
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
    const element = {
      badge: { className: '' },
      pin: {},
      cells: [makeMockCell(), makeMockCell(), makeMockCell()],
    }
    const pool = { markers: [marker], elements: [element] } as unknown as TrafficLightPool
    const mockMap: any = {
      getZoom: () => 16,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }),
      project: () => ({ x: 500, y: 500 }),
    }

    useLive.setState({
      telemetry: baseTelemetry,
      route: null,
      routeNext: 0,
      semaphores: [{ x: 2, y: 0, z: -40, heading: 0.5, state: 1, countdown: 2.4, duration: 24 }],
    })

    syncTrafficLights(mockMap, pool)
    expect(el.isConnected).toBe(true)
    expect(element.badge.className).toContain('traffic-red')
    expect(element.badge.className).toContain('urgent')
    expect(element.badge.className).not.toContain('is-multi')
    expect(element.cells[0].dirBox.style.display).toBe('none')
    expect(element.cells[0].timer.textContent).toBe('3')
    expect(element.cells[1].root.style.display).toBe('none')

    useLive.setState({
      semaphores: [{ x: 2, y: 0, z: -40, heading: 0.5, state: 3, countdown: 12, duration: 30 }],
    })
    syncTrafficLights(mockMap, pool)
    expect(element.badge.className).toContain('traffic-green')
    expect(element.badge.className).not.toContain('urgent')
    expect(element.cells[0].timer.textContent).toBe('12')

    // Hidden during route overview removes connected marker
    syncTrafficLights(mockMap, pool, true)
    expect(el.isConnected).toBe(false)
  })

  it('syncTrafficLights preserves MapLibre marker classes across state updates', () => {
    const classes = new Set(['maplibregl-marker', 'maplibregl-marker-anchor-bottom', 'traffic-light-badge'])
    const makeMockCell = () => ({
      root: { style: { display: 'none' }, className: '' },
      housing: {},
      meta: { style: { display: '' } },
      dirBox: { style: { display: '' } },
      dirPath: { setAttribute: () => {} },
      timer: { style: { display: '' }, textContent: '' },
    })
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
    const element = {
      badge,
      pin: {},
      cells: [makeMockCell(), makeMockCell(), makeMockCell()],
    }
    const pool = { markers: [marker], elements: [element] } as unknown as TrafficLightPool
    const mockMap: any = {
      getZoom: () => 16,
      getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }),
      project: () => ({ x: 500, y: 500 }),
    }

    useLive.setState({
      telemetry: baseTelemetry,
      route: null,
      routeNext: 0,
      semaphores: [{ x: 2, y: 0, z: -40, heading: 0.5, state: 1, countdown: 0, duration: 24 }],
    })
    syncTrafficLights(mockMap, pool)
    expect(classes.has('maplibregl-marker')).toBe(true)
    expect(classes.has('maplibregl-marker-anchor-bottom')).toBe(true)
    expect(classes.has('traffic-red')).toBe(true)
    expect(classes.has('no-timer')).toBe(true)

    useLive.setState({
      semaphores: [{ x: 2, y: 0, z: -40, heading: 0.5, state: 3, countdown: 10, duration: 30 }],
    })
    syncTrafficLights(mockMap, pool)
    expect(classes.has('maplibregl-marker')).toBe(true)
    expect(classes.has('maplibregl-marker-anchor-bottom')).toBe(true)
    expect(classes.has('traffic-green')).toBe(true)
    expect(classes.has('traffic-red')).toBe(false)
    expect(classes.has('no-timer')).toBe(false)
  })
})
