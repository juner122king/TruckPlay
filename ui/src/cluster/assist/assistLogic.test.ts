import { describe, expect, it } from 'vitest'
import {
  TRAFFIC_FLAG_BRAKING,
  TRAFFIC_FLAG_LEFT_BLINKER,
  TRAFFIC_FLAG_PARKED,
  TRAFFIC_FLAG_RIGHT_BLINKER,
  TRAFFIC_FLAG_TRAILER,
  TRAFFIC_KIND_PARKED_CAR,
  TRAFFIC_KIND_TRAILER,
  TRAFFIC_KIND_TRUCK,
} from '../../shared/host'
import {
  analyzeAssistScene,
  computeFcwLevel,
  computeHorizonY,
  evaluateLdw,
  evaluateRedLightBrakeHint,
  projectEgo,
  reverseTrajectory,
  shouldShowNavRibbon,
  targetDynamicCameraForSpeed,
  worldToEgo,
} from './assistLogic'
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

  it('filters cross-street signals and returns multi-direction signals while tracking primary turn intent in 3D assist', () => {
    const semaphores = [
      // Near-side perpendicular cross-street pole (facing East = 0.75 turns)
      { x: 6, y: 0, z: -18, heading: 0.75, state: 1, kind: 0, countdown: 5, duration: 44 },
      // Far-side approach protected left-turn pole (facing North = 0 turns)
      { x: 12.2, y: 0, z: -42, heading: 0, state: 1, kind: 1, countdown: 55, duration: 70 },
      // Far-side approach through pole (facing North = 0 turns)
      { x: 13.2, y: 0, z: -42, heading: 0, state: 3, kind: 0, countdown: 41, duration: 60 },
      // Far-side approach protected right-turn pole (facing North = 0 turns)
      { x: 14.2, y: 0, z: -42, heading: 0, state: 0, kind: 2, countdown: 8, duration: 30 },
    ]

    const straightScene = analyzeAssistScene(4, 0, 0, [], [], semaphores, null, 0, false, false)
    expect(straightScene.aheadSemaphore?.countdown).toBe(41)
    expect(straightScene.aheadSemaphores.map((s) => [s.direction, s.countdown])).toEqual([
      ['left', 55],
      ['straight', 41],
      ['right', 8],
    ])

    const leftScene = analyzeAssistScene(1, 0, 0, [], [], semaphores, null, 0, true, false)
    expect(leftScene.aheadSemaphore?.countdown).toBe(55)
    expect(leftScene.aheadSemaphores).toHaveLength(3)

    const rightScene = analyzeAssistScene(6, 0, 0, [], [], semaphores, null, 0, false, true)
    expect(rightScene.aheadSemaphore?.countdown).toBe(8)
    expect(rightScene.aheadSemaphore?.direction).toBe('right')
  })

  it('decodes authoritative TrafficVehicle flags & kinds accurately and excludes parked cars from blind spots', () => {
    const scene = analyzeAssistScene(
      0,
      0,
      0,
      [
        // Parked roadside car in left blind-spot zone: must be parked=true, leftBlinker=false, no blind spot alert
        {
          id: 21,
          x: -3.5,
          y: 0,
          z: 1,
          heading: 0,
          speed: 0,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: TRAFFIC_KIND_PARKED_CAR,
          flags: TRAFFIC_FLAG_PARKED,
        },
        // Moving trailer ahead signaling left & braking
        {
          id: 22,
          x: 0.2,
          y: 0,
          z: -32,
          heading: 0,
          speed: 18,
          accel: -1.5,
          width: 2.55,
          height: 4.0,
          length: 13.6,
          kind: TRAFFIC_KIND_TRAILER,
          flags: TRAFFIC_FLAG_BRAKING | TRAFFIC_FLAG_TRAILER | TRAFFIC_FLAG_LEFT_BLINKER,
        },
        // Moving car signaling right
        {
          id: 23,
          x: 3.7,
          y: 0,
          z: -2,
          heading: 0,
          speed: 22,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: TRAFFIC_FLAG_RIGHT_BLINKER,
        },
      ],
      [{ id: 7, x: 3.7, z: -20, heading: 0 }],
      [],
    )

    const parked = scene.vehicles.find((v) => v.id === 21)!
    expect(parked.parked).toBe(true)
    expect(parked.leftBlinker).toBe(false)
    expect(parked.headlights).toBe(false)
    expect(scene.leftBlindSpot).toBe(false)
    expect(scene.rightBlindSpot).toBe(true)

    const trailer = scene.vehicles.find((v) => v.id === 22)!
    expect(trailer.isTrailer).toBe(true)
    expect(trailer.braking).toBe(true)
    expect(trailer.leftBlinker).toBe(true)
    expect(trailer.rightBlinker).toBe(false)
    expect(scene.leadVehicle?.id).toBe(22)

    const rightCar = scene.vehicles.find((v) => v.id === 23)!
    expect(rightCar.rightBlinker).toBe(true)
    expect(rightCar.parked).toBe(false)

    const tmpTruck = scene.vehicles.find((v) => v.isPlayer)!
    expect(tmpTruck.kind).toBe(TRAFFIC_KIND_TRUCK)
  })

  it('evaluates FCW/TTC danger levels, LDW boundaries, red-light hints, and speed-adaptive camera', () => {
    expect(computeFcwLevel(24, 14, 15, false)).toBe('danger') // TTC = 1.5s
    expect(computeFcwLevel(24, 14, 28, false)).toBe('caution') // TTC = 2.8s
    expect(computeFcwLevel(24, 24, 30, false)).toBe('none')
    expect(computeFcwLevel(24, 14, 15, true)).toBe('caution') // player braking downgrades from danger unless <9.5m

    expect(evaluateLdw(true, 22, false, false, false, false, -1.55, 3.75)).toBe('left')
    expect(evaluateLdw(true, 22, true, false, false, false, -1.55, 3.75)).toBeNull() // signaling left clears
    expect(evaluateLdw(true, 10, false, false, false, false, -1.55, 3.75)).toBeNull() // below 55 km/h
    expect(evaluateLdw(true, 22, false, false, false, true, -1.55, 3.75)).toBeNull() // junction suppressed
    expect(evaluateLdw(false, 22, false, false, false, false, -1.55, 3.75)).toBeNull() // disabled

    expect(evaluateRedLightBrakeHint(1, 35, 16, false)).toBe(true)
    expect(evaluateRedLightBrakeHint(1, 35, 16, true)).toBe(false)
    expect(evaluateRedLightBrakeHint(3, 35, 16, false)).toBe(false)

    const slowCam = targetDynamicCameraForSpeed(5)
    const fastCam = targetDynamicCameraForSpeed(25)
    expect(fastCam.back).toBeGreaterThan(slowCam.back)
    expect(fastCam.pitch).toBeLessThan(slowCam.pitch)
  })

  it('suppresses navigation guide ribbon in depots/non-road areas, reverse gear, off-route, free roam, and at destination', () => {
    const base = {
      hasNavPath: true,
      isReversing: false,
      routeWeight: 1,
      routeEndS: Infinity,
      hasRealTiles: true,
      isOnRealRoad: true,
    }
    expect(shouldShowNavRibbon(base)).toBe(true)
    expect(shouldShowNavRibbon({ ...base, isOnRealRoad: false })).toBe(false) // yard / garage / service / parking
    expect(shouldShowNavRibbon({ ...base, isReversing: true })).toBe(false) // R gear
    expect(shouldShowNavRibbon({ ...base, hasNavPath: false })).toBe(false) // free roam
    expect(shouldShowNavRibbon({ ...base, routeWeight: 0.3 })).toBe(false) // off-route / facing wall
    expect(shouldShowNavRibbon({ ...base, routeEndS: 1.2 })).toBe(false) // arrived at route end
    expect(shouldShowNavRibbon({ ...base, routeEndS: 45 })).toBe(true) // approaching destination
    expect(shouldShowNavRibbon({ ...base, hasRealTiles: false, routeWeight: 0, preview: true })).toBe(true)
  })
})
