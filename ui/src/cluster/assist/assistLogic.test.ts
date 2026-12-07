import { describe, expect, it } from 'vitest'
import { analyzeAssistScene, computeHorizonY, projectEgo, reverseTrajectory, worldToEgo } from './assistLogic'
import {
  buildRoadSpineInto,
  createLocalRouteCache,
  createRoadMotionEstimator,
  createRoadSpine,
  sampleRoadSpineInto,
} from './roadSpine'

describe('assistLogic', () => {
  it('transforms SCS world coordinates into player ego space', () => {
    // Heading 0 = north (-z), right = +x
    const ahead = worldToEgo(100, -50, 100, 0, 0)
    expect(ahead.forward).toBeCloseTo(50, 3)
    expect(ahead.right).toBeCloseTo(0, 3)

    const right = worldToEgo(105, 0, 100, 0, 0)
    expect(right.right).toBeCloseTo(5, 3)
    expect(right.forward).toBeCloseTo(0, 3)
  })

  it('identifies ACC lead vehicle and left/right blind spots', () => {
    const scene = analyzeAssistScene(
      0,
      0,
      0,
      [
        {
          id: 1,
          x: 0.4,
          y: 0,
          z: -28,
          heading: 0,
          speed: 20,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 0,
        },
        {
          id: 2,
          x: -3.6,
          y: 0,
          z: 4,
          heading: 0,
          speed: 23,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 0,
        },
        {
          id: 3,
          x: 3.8,
          y: 0,
          z: -2,
          heading: 0,
          speed: 21,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 0,
        },
      ],
      [],
      [],
    )
    expect(scene.leadVehicle?.id).toBe(1)
    expect(scene.leftBlindSpot).toBe(true)
    expect(scene.rightBlindSpot).toBe(true)
  })

  it('locks onto lead vehicles around road curves and ignores overpass traffic at different elevation', () => {
    const spine = createRoadSpine()
    buildRoadSpineInto(spine, createLocalRouteCache(), createRoadMotionEstimator(), {
      px: 0,
      py: 10,
      pz: 0,
      headingTurns: 0,
      pitchTurns: 0,
      speed: 20,
      steering: -0.4, // curves right (kappa = +0.01 rad/m, R = 100 m)
      dt: 0.016,
      paused: false,
      routeId: null,
      routeNodes: null,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 0,
      snapSmoothing: true,
    })

    const onCurve = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
    sampleRoadSpineInto(spine, 50, 0.3, onCurve)
    // Right-curving road puts s=50m well to the right of straight axis (> 10 m)
    expect(onCurve.right).toBeGreaterThan(10)

    const scene = analyzeAssistScene(
      0,
      0,
      0,
      [
        // Vehicle following the curved ego lane at s=50m
        {
          id: 11,
          x: onCurve.right,
          y: 10,
          z: -onCurve.forward,
          heading: onCurve.yaw / (Math.PI * 2),
          speed: 18,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 0,
        },
        // Vehicle on an elevated overpass 9m above the player directly ahead
        {
          id: 12,
          x: 0,
          y: 19,
          z: -20,
          heading: 0,
          speed: 20,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 0,
        },
      ],
      [],
      [],
      spine,
      10,
    )

    expect(scene.leadVehicle?.id).toBe(11)
    expect(scene.vehicles.some((v) => v.id === 12)).toBe(false)
  })

  it('keeps the true horizon in the upper band, projects 15-170m road below it, and frames the trailer compactly', () => {
    const horizonY = computeHorizonY(1600, 600)
    expect(horizonY).toBeGreaterThan(100)
    expect(horizonY).toBeLessThan(235)

    const near = projectEgo(0, 0, 10, 1600, 600)!
    const far = projectEgo(0, 0, 80, 1600, 600)!
    const distant = projectEgo(0, 0, 170, 1600, 600)!
    expect(far.scale).toBeLessThan(near.scale)
    expect(far.y).toBeLessThan(near.y)
    expect(distant.y).toBeGreaterThan(horizonY)

    // Trailer center (-2.6) and tail (-5.7) stay compact and completely inside the 600px frame with a bottom lane apron.
    const trailerCenter = projectEgo(0, 0, -2.6, 1600, 600)!
    const trailerTail = projectEgo(0, 0, -5.7, 1600, 600)!
    const trailerScreenWidth = 2.48 * trailerCenter.scale
    expect(trailerScreenWidth).toBeGreaterThan(50)
    expect(trailerScreenWidth).toBeLessThan(110)
    expect(trailerTail.y).toBeLessThan(580)
  })

  it('generates symmetric reverse wheel tracks when steering is centered', () => {
    const tracks = reverseTrajectory(0)
    expect(tracks.left).toHaveLength(15)
    expect(tracks.left[0].right).toBeCloseTo(-tracks.right[0].right, 4)
  })

  it('filters cross-street signals and separates ATS left-turn vs through signals in 3D assist', () => {
    const semaphores = [
      // Near-side perpendicular cross-street pole (facing East = 0.75 turns)
      { x: 6, y: 0, z: -18, heading: 0.75, state: 1, kind: 0, countdown: 5, duration: 44 },
      // Far-side approach protected left-turn pole (facing North = 0 turns)
      { x: 12.2, y: 0, z: -42, heading: 0, state: 1, kind: 1, countdown: 55, duration: 70 },
      // Far-side approach through pole (facing North = 0 turns)
      { x: 13.2, y: 0, z: -42, heading: 0, state: 1, kind: 0, countdown: 41, duration: 60 },
    ]

    const straightScene = analyzeAssistScene(4, 0, 0, [], [], semaphores, null, 0, false)
    expect(straightScene.aheadSemaphore?.countdown).toBe(41)

    const leftScene = analyzeAssistScene(1, 0, 0, [], [], semaphores, null, 0, true)
    expect(leftScene.aheadSemaphore?.countdown).toBe(55)
  })
})
