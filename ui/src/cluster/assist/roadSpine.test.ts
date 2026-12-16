import { describe, expect, it } from 'vitest'
import {
  ELEVATION_MAX,
  type RawRouteNode,
  buildRoadSpineInto,
  createLocalRouteCache,
  createRoadMotionEstimator,
  createRoadSpine,
  detectSharpRouteTurn,
  projectOntoRoadSpineInto,
  sampleGroundUp,
  sampleRoadSpineInto,
  scaleElevation,
  updateRoadMotion,
} from './roadSpine'

describe('roadSpine', () => {
  it('reconstructs smooth Hermite curves from GPS routeNodes and anchors s=0 under the ego truck', () => {
    // 2-node curved motorway sweeping right: starts at (0, 0) heading north (0, -1),
    // curves smoothly to (40, -100) heading northeast (0.707, -0.707).
    const routeNodes: RawRouteNode[] = [
      [0, 0, 0, -1, 500, 10],
      [40, -100, Math.SQRT1_2, -Math.SQRT1_2, 380, 14],
      [120, -180, Math.SQRT1_2, -Math.SQRT1_2, 260, 18],
    ]
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    // Ego truck is in right lane (+1.85m right of route centerline) at (1.85, -10), heading north (0).
    buildRoadSpineInto(spine, cache, est, {
      px: 1.85,
      py: 10,
      pz: -10,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 22,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 1,
      routeNodes,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
    })

    expect(spine.routeWeight).toBeCloseTo(1, 3)

    // At s = 0, the ego lane centerline must pass right under the truck at (0, 0, 0).
    const s0 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    expect(sampleRoadSpineInto(spine, 0, 0, s0)).toBe(true)
    expect(Math.abs(s0.right)).toBeLessThan(0.25)
    expect(Math.abs(s0.forward)).toBeLessThan(0.25)
    expect(Math.abs(s0.up)).toBeLessThan(0.05)

    // Ahead at s = 80m, the curve sweeps clearly to the right (+x) and rises gently uphill.
    const s80 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    expect(sampleRoadSpineInto(spine, 80, 0, s80)).toBe(true)
    expect(s80.right).toBeGreaterThan(12)
    expect(s80.up).toBeGreaterThan(0.5)
    expect(s80.up).toBeLessThan(ELEVATION_MAX)
    // Unit normal has length 1.
    expect(Math.hypot(s80.nx, s80.nz)).toBeCloseTo(1, 4)
    // Turning right yields negative tangent yaw (left positive convention).
    expect(s80.yaw).toBeLessThan(-0.2)
  })

  it('uses resolved junction routePaths when present and respects routeShifts', () => {
    const routeNodes: RawRouteNode[] = [
      [0, 0, 0, -1, 300, 0],
      [0, -40, 0, -1, 260, 0],
      [-50, -90, -1, 0, 180, 0],
    ]
    // Junction path at span 1 curves sharply left.
    const routePaths = new Map<number, [number, number][]>([
      [
        1,
        [
          [0, -40],
          [-6, -62],
          [-22, -78],
          [-50, -90],
        ],
      ],
    ])
    const routeShifts = new Map<number, number>([
      [0, 4.0],
      [1, 4.0],
    ])

    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    buildRoadSpineInto(spine, cache, est, {
      px: 4.0,
      py: 0,
      pz: -10,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 15,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 2,
      routeNodes,
      routePaths,
      routeShifts,
      routeNext: 1,
      snapSmoothing: true,
    })

    expect(spine.routeWeight).toBeCloseTo(1, 3)
    const s60 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 60, 0, s60)
    expect(s60.right).toBeLessThan(-10)
    expect(s60.yaw).toBeGreaterThan(0.3)
  })

  it('soft-saturates extreme elevation deltas symmetrically and monotonically', () => {
    expect(scaleElevation(0)).toBe(0)
    expect(scaleElevation(4)).toBeGreaterThan(1.5)
    expect(scaleElevation(4)).toBeLessThan(ELEVATION_MAX)
    expect(scaleElevation(50)).toBeLessThanOrEqual(ELEVATION_MAX)
    expect(scaleElevation(-50)).toBeGreaterThanOrEqual(-ELEVATION_MAX)
    expect(scaleElevation(-6)).toBeCloseTo(-scaleElevation(6), 6)
  })

  it('fuses yaw-rate curvature on 20Hz telemetry without 60fps decay and resets on teleport', () => {
    const est = createRoadMotionEstimator()
    // Initialize driving north at 20 m/s
    updateRoadMotion(est, 0, 0, 0, 0, 20, 0, 0.016, false, null)

    // Simulate a R = 200 m right-hand curve (heading decreases as truck moves forward).
    // Each 50ms telemetry step moves 1.0 m and turns -1/200 rad (-1/(200*2pi) turns).
    let x = 0
    let z = 0
    let heading = 0
    const dHeading = -1 / (200 * Math.PI * 2)
    for (let step = 0; step < 30; step++) {
      // Advance pose once every 3 frames (20Hz telemetry vs 60fps rAF)
      const rad = heading * Math.PI * 2
      x += -Math.sin(rad) * 1.0
      z += -Math.cos(rad) * 1.0
      heading += dHeading
      updateRoadMotion(est, x, z, heading, 0.005, 20, -0.05, 0.016, false, null)
      // Two duplicate telemetry frames at 60fps should NOT zero out yaw curvature
      updateRoadMotion(est, x, z, heading, 0.005, 20, -0.05, 0.016, false, null)
      updateRoadMotion(est, x, z, heading, 0.005, 20, -0.05, 0.016, false, null)
    }

    // True curvature is +0.005 rad/m (right turn); fused estimate should be close to +0.004..0.005.
    expect(est.smoothCurvature).toBeGreaterThan(0.0035)
    expect(est.smoothCurvature).toBeLessThan(0.006)
    expect(est.smoothPitch).toBeGreaterThan(0.02)

    // Teleport >40 m resets curvature immediately to steering fallback (0).
    updateRoadMotion(est, x + 500, z - 500, 0.25, 0, 0, 0, 0.016, false, null)
    expect(est.smoothCurvature).toBe(0)
    expect(est.smoothPitch).toBe(0)
  })

  it('continues C1-smoothly along tangent on tight fallback arcs without folding backward', () => {
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    // Full right steering -> max fallback curvature (+0.022 rad/m, R ~ 45.5 m)
    buildRoadSpineInto(spine, cache, est, {
      px: 0,
      py: 0,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 0,
      steering: -1,
      dt: 0.016,
      paused: false,
      routeId: null,
      routeNodes: null,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 0,
      snapSmoothing: true,
    })

    const s80 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    const s120 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 80, 0, s80)
    sampleRoadSpineInto(spine, 120, 0, s120)

    // Must keep advancing monotonically outward along tangent, never stalling or looping back.
    expect(s120.right).toBeGreaterThan(s80.right + 20)
    expect(s120.forward).toBeGreaterThan(s80.forward)

    // Projection round-trip on the curve recovers arc-length and lateral offset accurately.
    const proj = { s: 0, lateral: 0, up: 0, tangentYaw: 0 }
    const offSample = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 50, -3.7, offSample)
    expect(projectOntoRoadSpineInto(spine, offSample.right, offSample.forward, proj)).toBe(true)
    expect(proj.s).toBeCloseTo(50, 0)
    expect(proj.lateral).toBeCloseTo(-3.7, 0)
  })

  it('keeps worldAligned nav path on true world post-turn road and detects sharp left turns', () => {
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()
    // 90-degree left turn at z = -26: route centerline at x = 0 going north, turning west onto z = -26.
    // Ego truck is offset 2.25 m to the right of the route centerline (x = +2.25, z = 0).
    const nodes: RawRouteNode[] = [
      [0, 30, 0, -1, 200, 10],
      [0, -26, 0, -1, 144, 10],
      [-80, -26, -1, 0, 64, 10],
    ]
    const paths = new Map<number, [number, number][]>([
      [
        1,
        [
          [0, -26],
          [-6, -26],
          [-20, -26],
          [-80, -26],
        ],
      ],
    ])

    buildRoadSpineInto(spine, cache, est, {
      px: 2.25,
      py: 10,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 0,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 9,
      routeNodes: nodes,
      routePaths: paths,
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
    })

    const atEgo = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    const afterTurn = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 0, 0, atEgo)
    sampleRoadSpineInto(spine, 55, 0, afterTurn)

    // At s = 0, gently anchored under ego truck
    expect(Math.abs(atEgo.right)).toBeLessThan(0.25)
    // Past s = 18 m (after the 90 deg left turn onto z = -26), forward in ego space stays locked at ~26 m
    // (NOT shifted sideways by the 2.25 m pre-turn lane anchor!).
    expect(afterTurn.forward).toBeCloseTo(26, 1)
    expect(afterTurn.right).toBeLessThan(-15)

    // Sharp left-turn hint detected for procedural fallback
    const hint = detectSharpRouteTurn(spine)
    expect(hint).not.toBeNull()
    expect(hint!.dirSign).toBe(-1)
    expect(sampleGroundUp(spine, 20)).toBeCloseTo(0, 2)
  })

  it('keeps worldAligned guide ribbon in ego lane on open 2-lane and 3-lane highways (never drifting to centerline)', () => {
    // Gently curving 200 m radius motorway heading north, curving right.
    const nodes: RawRouteNode[] = [
      [0, 40, 0, -1, 4500, 0],
      [0, -40, 0, -1, 4420, 0],
      [20, -180, 0.28, -0.96, 4280, 0],
      [80, -320, 0.5, -0.866, 4120, 0],
    ]

    for (const laneOffset of [2.25, 4.5]) {
      const spine = createRoadSpine()
      const cache = createLocalRouteCache()
      const est = createRoadMotionEstimator()

      buildRoadSpineInto(spine, cache, est, {
        px: laneOffset,
        py: 0,
        pz: 0,
        headingTurns: 0,
        pitchTurns: 0,
        speed: 22,
        steering: 0,
        dt: 0.016,
        paused: false,
        routeId: 20 + laneOffset,
        routeNodes: nodes,
        routePaths: new Map(),
        routeShifts: new Map(),
        routeNext: 1,
        snapSmoothing: true,
        worldAligned: true,
        navTurn: 'right',
        navDistanceToTurn: 4300,
      })

      // On the straight section (s = 0..40 m), spine stays anchored under ego lane (right ≈ 0), NOT swinging left to -laneOffset!
      const s0 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
      const s25 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
      const s40 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
      sampleRoadSpineInto(spine, 0, 0, s0)
      sampleRoadSpineInto(spine, 25, 0, s25)
      sampleRoadSpineInto(spine, 40, 0, s40)
      expect(Math.abs(s0.right)).toBeLessThan(0.15)
      expect(Math.abs(s25.right)).toBeLessThan(0.15)
      expect(Math.abs(s40.right)).toBeLessThan(0.25)
    }
  })

  it('does not collapse to centerline when passing a straight-through motorway prefab in routePaths', () => {
    const nodes: RawRouteNode[] = [
      [0, 30, 0, -1, 2000, 0],
      [0, -30, 0, -1, 1940, 0],
      [0, -90, 0, -1, 1880, 0],
      [0, -220, 0, -1, 1750, 0],
    ]
    // Straight-through highway interchange prefab (span 1: no turn deflection)
    const paths = new Map<number, [number, number][]>([
      [
        1,
        [
          [0, -30],
          [0, -50],
          [0, -70],
          [0, -90],
        ],
      ],
    ])
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    buildRoadSpineInto(spine, cache, est, {
      px: 2.25,
      py: 0,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 24,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 30,
      routeNodes: nodes,
      routePaths: paths,
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
    })

    const s60 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    const s120 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 60, 0, s60)
    sampleRoadSpineInto(spine, 120, 0, s120)
    expect(Math.abs(s60.right)).toBeLessThan(0.15)
    expect(Math.abs(s120.right)).toBeLessThan(0.15)
  })

  it('smoothly converges ego-lane anchor into world path ahead of an upcoming highway exit', () => {
    const nodes: RawRouteNode[] = [
      [0, 30, 0, -1, 500, 0],
      [0, -80, 0, -1, 390, 0],
      [25, -180, 0.24, -0.97, 285, 0],
    ]
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    // Ego in left lane (-2.25 m), exiting right at 80 m ahead
    buildRoadSpineInto(spine, cache, est, {
      px: -2.25,
      py: 0,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 22,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 31,
      routeNodes: nodes,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
      navTurn: 'exit-right',
      navDistanceToTurn: 80,
    })

    const s30 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    const s80 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    const s96 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 30, 0, s30)
    sampleRoadSpineInto(spine, 80, 0, s80)
    sampleRoadSpineInto(spine, 96, 0, s96)

    // Well before exit opening (s = 30 <= 66): stays in ego's left lane (right ≈ 0)
    expect(Math.abs(s30.right)).toBeLessThan(0.15)
    // At exit mouth (s = 80, midpoint of 66..94 transition): partially shifted toward the ramp
    expect(s80.right).toBeGreaterThan(0.6)
    expect(s80.right).toBeLessThan(2.0)
    // Into the exit ramp (s = 96 >= 94): converged onto world ramp path
    expect(s96.right).toBeGreaterThan(2.2)
  })

  it('stays centered in ego lane along the entire straight approach before a T-junction stop line', () => {
    // 2-lane city approach heading north to a T-junction at z = -36 (36 m ahead), turning 90 deg right.
    // Prefab routePaths starts 24 m early at z = -12 with a straight approach then turns right at z = -36.
    const nodes: RawRouteNode[] = [
      [0, 30, 0, -1, 180, 0],
      [0, -12, 0, -1, 138, 0],
      [60, -36, 1, 0, 54, 0],
    ]
    const paths = new Map<number, [number, number][]>([
      [
        1,
        [
          [0, -12],
          [0, -24],
          [0, -36],
          [10, -36],
          [30, -36],
          [60, -36],
        ],
      ],
    ])
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    // Ego stopped in the LEFT lane (-2.25 m from carriageway dashed center line) at (x = -2.25, z = 0)
    buildRoadSpineInto(spine, cache, est, {
      px: -2.25,
      py: 0,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 0,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 33,
      routeNodes: nodes,
      routePaths: paths,
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
      navTurn: 'right',
      navDistanceToTurn: 130,
    })

    // Along the entire straight approach up to 4 m before the corner (s = 0..30 m),
    // the blue guide ribbon must stay dead-center in the left lane (right ≈ 0), NOT drift onto the dashed center line (+2.25)!
    for (const sProbe of [0, 10, 20, 28, 30]) {
      const sample = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
      sampleRoadSpineInto(spine, sProbe, 0, sample)
      expect(Math.abs(sample.right)).toBeLessThan(0.15)
    }

    // After turning right onto z = -36 (s = 65 m), spine aligns cleanly with the post-turn eastbound road (forward ≈ 36 m).
    const afterTurn = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 65, 0, afterTurn)
    expect(afterTurn.forward).toBeCloseTo(36, 1)
    expect(afterTurn.right).toBeGreaterThan(20)
  })

  it('snaps worldAligned spine cleanly to painted lane center using laneCenterInEgoRight', () => {
    const nodes: RawRouteNode[] = [
      [0, 30, 0, -1, 1000, 0],
      [0, -200, 0, -1, 770, 0],
    ]
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    // Right lane center is at x = +2.25; truck drifted +0.40 m right to px = +2.65,
    // so lane center sits -0.40 m to the left in ego coordinates.
    buildRoadSpineInto(spine, cache, est, {
      px: 2.65,
      py: 0,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 20,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 32,
      routeNodes: nodes,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
      laneCenterInEgoRight: -0.4,
    })

    const s0 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    const s60 = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 0, 0, s0)
    sampleRoadSpineInto(spine, 60, 0, s60)
    // Spine stays dead-center on the painted lane (x = +2.25 => -0.40 m in ego frame)
    expect(s0.right).toBeCloseTo(-0.4, 2)
    expect(s60.right).toBeCloseTo(-0.4, 2)
  })

  it('reports exact remaining routeEndS near destination and Infinity mid-route (0 when off-route)', () => {
    const spine = createRoadSpine()
    const cache = createLocalRouteCache()
    const est = createRoadMotionEstimator()

    // Short route ending 42 m ahead at z = -42 (reaches final node)
    const shortNodes: RawRouteNode[] = [
      [0, 20, 0, -1, 62, 0],
      [0, -42, 0, -1, 0, 0],
    ]
    buildRoadSpineInto(spine, cache, est, {
      px: 0,
      py: 0,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 10,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 40,
      routeNodes: shortNodes,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
    })
    expect(spine.routeEndS).toBeCloseTo(42, 1)

    // Long route extending beyond the 260 m local window => Infinity
    const longNodes: RawRouteNode[] = []
    for (let i = 0; i < 12; i++) {
      longNodes.push([0, 20 - i * 40, 0, -1, (11 - i) * 40, 0])
    }
    buildRoadSpineInto(spine, cache, est, {
      px: 0,
      py: 0,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 20,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 41,
      routeNodes: longNodes,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
    })
    expect(spine.routeEndS).toBe(Infinity)

    // Off-route inside a depot 40 m off the street => routeWeight = 0 and routeEndS = 0
    buildRoadSpineInto(spine, cache, est, {
      px: 40,
      py: 0,
      pz: 0,
      headingTurns: 0.25,
      pitchTurns: 0,
      speed: 0,
      steering: 0,
      dt: 0.016,
      paused: false,
      routeId: 41,
      routeNodes: longNodes,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 1,
      snapSmoothing: true,
      worldAligned: true,
    })
    expect(spine.routeWeight).toBe(0)
    expect(spine.routeEndS).toBe(0)
  })
})
