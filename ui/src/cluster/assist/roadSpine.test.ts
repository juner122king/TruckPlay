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
})
