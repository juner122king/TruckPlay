import { describe, expect, it } from 'vitest'
import {
  AUTO_ZOOM_IN_TAU_MS,
  AUTO_ZOOM_MIN_3D,
  AUTO_ZOOM_OUT_TAU_MS,
  BASE_FOLLOW_PITCH,
  bearingDelta,
  bearingOf,
  blendPadding,
  blendPose,
  cameraModeZoomAdjustment,
  type CameraPose,
  clampZoomOffset,
  cruiseExpansionFactor,
  damp,
  dampBearing,
  dashboardCameraFor,
  type DynamicCameraSettings,
  DynamicZoomController,
  easeInOut,
  effectiveZoomOffset,
  FIXED_FOLLOW_ZOOM,
  glideDurationFor,
  highwayFactorOf,
  isMapCameraMode,
  isMapUiSize,
  isMapZoomIntensity,
  JUNCTION_ZOOM_IN_TAU_MS,
  junctionDistanceRange,
  MANUAL_ZOOM_TAU_MS,
  MAP_CAMERA_MODES,
  mapUiScaleOf,
  navigationCameraFor,
  navSpeedZoom,
  navZoomOffsetFor,
  nextCameraMode,
  samePadding,
  samePose,
  type TruckSample,
  truckAt,
  viewportZoomAdjustment,
  visualCenterPadding,
  visualShiftXOf,
  zoomForSpeed,
  zoomOffsetFor,
  type ZoomStepInput,
} from './camera'
import { labelRange, metresBetween, pixelsPerMetre, toLngLat } from './projection'

const sample = (time: number, x: number, heading: number): TruckSample => ({ time, x, y: 0, z: 0, heading, speed: 10 })

describe('bearingOf', () => {
  it("turns the game's counter-clockwise turns into compass degrees", () => {
    expect(bearingOf(0)).toBe(0)
    expect(bearingOf(0.25)).toBe(270) // facing west
    expect(bearingOf(0.75)).toBe(90) // facing east
  })
})

describe('bearingDelta', () => {
  it('takes the short way round', () => {
    expect(bearingDelta(350, 10)).toBe(20)
    expect(bearingDelta(10, 350)).toBe(-20)
  })
})

describe('truckAt', () => {
  const samples = [sample(0, 0, 0.95), sample(50, 10, 0.05)]

  it('moves between samples, turning the short way', () => {
    const middle = truckAt(samples, 25)!
    expect(middle.x).toBe(5)
    expect(middle.heading).toBeCloseTo(0)
  })

  it('holds the last sample when time runs past it, and copes with none', () => {
    expect(truckAt(samples, 80)!.x).toBe(10)
    expect(truckAt([], 0)).toBeNull()
  })
})

describe('zoomForSpeed', () => {
  it('pulls out smoothly across truck speeds while staying above the 3D raised-road threshold (> 15.5)', () => {
    expect(zoomForSpeed(0)).toBe(17.2)
    expect(zoomForSpeed(15 / 3.6)).toBe(17.2)
    expect(zoomForSpeed(95 / 3.6)).toBeCloseTo(15.6)
    expect(zoomForSpeed(120 / 3.6)).toBeCloseTo(15.6)
    expect(zoomForSpeed(-4)).toBe(17.2)
    expect(zoomForSpeed(18)).toBeLessThan(zoomForSpeed(10))
    expect(zoomForSpeed(30)).toBeGreaterThan(15.5)
  })
})

describe('damping', () => {
  it('approaches the target without overshooting, the short way for bearings', () => {
    const next = damp(0, 100, 16, 100)
    expect(next).toBeGreaterThan(0)
    expect(next).toBeLessThan(100)
    const bearing = dampBearing(355, 5, 1e6, 100)
    expect(bearing).toBeCloseTo(5)
  })
})

describe('projection', () => {
  it('maps metres to degrees on the equator, z south', () => {
    const [lng, lat] = toLngLat(111_319.490_793_273_57, 111_319.490_793_273_57)
    expect(lng).toBeCloseTo(1)
    expect(lat).toBeCloseTo(-1)
    // 2^zoom * 512 pixels around the world.
    expect(pixelsPerMetre(0) * 40_075_016.686).toBeCloseTo(512, 1)
  })
})

describe('labels', () => {
  it('show within a range that shrinks as the map zooms in', () => {
    expect(metresBetween(toLngLat(0, 0), toLngLat(300, 400))).toBeCloseTo(500)
    expect(labelRange(16, 1000)).toBeCloseTo(2 * labelRange(17, 1000))
    // The driving view (zoom ~16, ~1000 px): a couple of kilometres, not the next city 12 km away.
    expect(labelRange(16, 1000)).toBeGreaterThan(1500)
    expect(labelRange(16, 1000)).toBeLessThan(3000)
  })
})

describe('recentring', () => {
  const from: CameraPose = { center: [0, 0], zoom: 13, bearing: 350, pitch: 52 }
  const to: CameraPose = { center: [2, 4], zoom: 17, bearing: 10, pitch: 52 }

  it('glides between poses, turning the short way', () => {
    expect(blendPose(from, to, 0)).toEqual(from)
    expect(blendPose(from, to, 1)).toEqual(to)
    const middle = blendPose(from, to, 0.5)
    expect(middle.center).toEqual([1, 2])
    expect(middle.zoom).toBe(15)
    expect(middle.bearing).toBeCloseTo(0)
  })

  it('eases in and out, and stays within its ends', () => {
    expect(easeInOut(0)).toBe(0)
    expect(easeInOut(1)).toBe(1)
    expect(easeInOut(0.5)).toBe(0.5)
    expect(easeInOut(0.1)).toBeLessThan(0.1)
    expect(easeInOut(-1)).toBe(0)
    expect(easeInOut(2)).toBe(1)
  })

  it('keeps the following zoom within reach of its speed zoom', () => {
    expect(clampZoomOffset(1)).toBe(1)
    expect(clampZoomOffset(9)).toBe(2)
    expect(clampZoomOffset(-9)).toBe(-4)
  })
})

describe('samePose', () => {
  const pose: CameraPose = { center: [0.2, -0.5], zoom: 15, bearing: 359.9995, pitch: 60 }

  it('ignores differences too small to see, the bearing across north included', () => {
    expect(samePose(pose, { ...pose, center: [0.2 + 5e-8, -0.5], bearing: 0.0002 })).toBe(true)
  })

  it('notices any that show', () => {
    expect(samePose(pose, { ...pose, center: [0.2 + 1e-6, -0.5] })).toBe(false)
    expect(samePose(pose, { ...pose, zoom: 15.001 })).toBe(false)
    expect(samePose(pose, { ...pose, bearing: 0.1 })).toBe(false)
  })
})

describe('zoomOffsetFor', () => {
  it('keeps a zoom chosen while browsing, as an offset from the speed zoom', () => {
    // Parked (speed zoom 17.2), zoomed in to 18.7: 1.5 closer, which stays 1.5 closer at any speed.
    expect(zoomOffsetFor(18.7, 0)).toBeCloseTo(1.5)
    expect(zoomForSpeed(25) + zoomOffsetFor(18.7, 0)).toBeCloseTo(zoomForSpeed(25) + 1.5)
    // No further than the camera may be pulled in or out.
    expect(zoomOffsetFor(30, 0)).toBe(2)
    expect(zoomOffsetFor(5, 0)).toBe(-4)
  })
})

describe('navigationCameraFor', () => {
  const standard: DynamicCameraSettings = { autoZoom: true, intensity: 'standard', junctionZoom: true }
  const kmh = (v: number) => v / 3.6

  it('validates zoom intensity presets', () => {
    expect(isMapZoomIntensity('gentle')).toBe(true)
    expect(isMapZoomIntensity('standard')).toBe(true)
    expect(isMapZoomIntensity('dynamic')).toBe(true)
    expect(isMapZoomIntensity('extreme')).toBe(false)
    expect(isMapZoomIntensity(null)).toBe(false)
  })

  it('validates UI size presets and returns expected scale factors', () => {
    expect(isMapUiSize('compact')).toBe(false)
    expect(isMapUiSize('standard')).toBe(true)
    expect(isMapUiSize('large')).toBe(true)
    expect(isMapUiSize('xlarge')).toBe(true)
    expect(isMapUiSize('huge')).toBe(false)
    expect(isMapUiSize(undefined)).toBe(false)
    expect(mapUiScaleOf('standard')).toBe(1)
    expect(mapUiScaleOf('large')).toBe(1.15)
    expect(mapUiScaleOf('xlarge')).toBe(1.3)
  })

  it('locks to fixed zoom and default tilt when dynamic speed view is turned off', () => {
    const off: DynamicCameraSettings = { autoZoom: false, intensity: 'dynamic', junctionZoom: true }
    const turn = {
      step: { kind: 'turn' as const, maneuver: { node: 1, turn: 'right' as const, angle: 90, exit: null } },
      distance: 40,
    }
    expect(navigationCameraFor(0, off, null)).toEqual({ zoom: FIXED_FOLLOW_ZOOM, pitch: BASE_FOLLOW_PITCH })
    expect(navigationCameraFor(kmh(120), off, turn)).toEqual({ zoom: FIXED_FOLLOW_ZOOM, pitch: BASE_FOLLOW_PITCH })
    expect(navSpeedZoom(kmh(100), off)).toBe(FIXED_FOLLOW_ZOOM)
  })

  it('zooms out and tilts toward the horizon monotonically as speed rises across intensities', () => {
    const gentleLow = navigationCameraFor(kmh(10), { ...standard, intensity: 'gentle' })
    const gentleHigh = navigationCameraFor(kmh(120), { ...standard, intensity: 'gentle' })
    const stdLow = navigationCameraFor(kmh(10), standard)
    const stdMid = navigationCameraFor(kmh(70), standard)
    const stdHigh = navigationCameraFor(kmh(120), standard)
    const dynLow = navigationCameraFor(kmh(10), { ...standard, intensity: 'dynamic' })
    const dynHigh = navigationCameraFor(kmh(120), { ...standard, intensity: 'dynamic' })

    expect(stdLow.zoom).toBeGreaterThan(stdMid.zoom)
    expect(stdMid.zoom).toBeGreaterThan(stdHigh.zoom)
    expect(stdLow.pitch).toBeLessThan(stdMid.pitch)
    expect(stdMid.pitch).toBeLessThan(stdHigh.pitch)

    // Wider intensities span a broader zoom & pitch range.
    expect(dynLow.zoom - dynHigh.zoom).toBeGreaterThan(stdLow.zoom - stdHigh.zoom)
    expect(stdLow.zoom - stdHigh.zoom).toBeGreaterThan(gentleLow.zoom - gentleHigh.zoom)
    expect(dynHigh.pitch - dynLow.pitch).toBeGreaterThan(stdHigh.pitch - stdLow.pitch)
    expect(stdHigh.pitch - stdLow.pitch).toBeGreaterThan(gentleHigh.pitch - gentleLow.pitch)
  })

  it('handles reversing and non-finite speeds safely', () => {
    expect(navigationCameraFor(-3, standard)).toEqual(navigationCameraFor(3, standard))
    expect(navigationCameraFor(Number.NaN, standard)).toEqual(navigationCameraFor(0, standard))
    expect(navigationCameraFor(Number.POSITIVE_INFINITY, standard)).toEqual(navigationCameraFor(0, standard))
  })

  it('pulls closer and lowers tilt when approaching turns, roundabouts, exits, or arrival', () => {
    const rightTurn = { kind: 'turn' as const, maneuver: { node: 2, turn: 'right' as const, angle: 90, exit: null } }
    const cruise = navigationCameraFor(kmh(100), standard, { step: rightTurn, distance: 500 })
    const approaching = navigationCameraFor(kmh(100), standard, { step: rightTurn, distance: 180 })
    const inside = navigationCameraFor(kmh(100), standard, { step: rightTurn, distance: 30 })

    expect(approaching.zoom).toBeGreaterThan(cruise.zoom)
    expect(inside.zoom).toBeGreaterThan(approaching.zoom)
    expect(approaching.pitch).toBeLessThan(cruise.pitch)
    expect(inside.pitch).toBeLessThan(approaching.pitch)

    // Arrival uses two-stage framing: broad preview at 220m, overhead yard close-up at 25m.
    const arrivePreview = navigationCameraFor(kmh(80), standard, { step: { kind: 'arrive' }, distance: 220 })
    const arriveYard = navigationCameraFor(kmh(40), standard, { step: { kind: 'arrive' }, distance: 25 })
    expect(arrivePreview.zoom).toBeLessThan(arriveYard.zoom)
    expect(arriveYard.zoom).toBeCloseTo(inside.zoom, 1)
    expect(arriveYard.pitch).toBeLessThan(inside.pitch)

    // Straight hints never trigger junction zoom-in (and keep cruise expansion unobstructed).
    const straight = { kind: 'turn' as const, maneuver: { node: 2, turn: 'straight' as const, angle: 0, exit: null } }
    const straightCruise = navigationCameraFor(kmh(100), standard, { step: straight, distance: 20 })
    expect(straightCruise.zoom).toBeLessThan(approaching.zoom)

    // Gentle forks pull in softer than exits, roundabouts, and sharp 90° turns.
    const keepLeft = {
      kind: 'turn' as const,
      maneuver: { node: 2, turn: 'keep-left' as const, angle: -20, exit: null },
    }
    const exitRight = {
      kind: 'turn' as const,
      maneuver: { node: 2, turn: 'exit-right' as const, angle: 35, exit: null },
    }
    const fork = navigationCameraFor(kmh(100), standard, { step: keepLeft, distance: 30 })
    const exit = navigationCameraFor(kmh(100), standard, { step: exitRight, distance: 30 })
    expect(fork.zoom).toBeGreaterThan(cruise.zoom)
    expect(fork.zoom).toBeLessThan(exit.zoom)
    expect(exit.zoom).toBeLessThan(inside.zoom)

    // Turning junctionZoom off disables turn pull-in while keeping speed & cruise zoom.
    expect(
      navigationCameraFor(kmh(100), { ...standard, junctionZoom: false }, { step: rightTurn, distance: 30 }),
    ).toEqual(cruise)
  })

  it('expands wider on open highways with distant turns and stays >= AUTO_ZOOM_MIN_3D in 3D chase', () => {
    const farTurn = {
      step: { kind: 'turn' as const, maneuver: { node: 9, turn: 'right' as const, angle: 90, exit: null } },
      distance: 2000,
    }
    const nearTurn = {
      step: { kind: 'turn' as const, maneuver: { node: 9, turn: 'right' as const, angle: 90, exit: null } },
      distance: 600,
    }
    const cityRoad = { localScale: 3, speedLimit: kmh(50) }
    const highwayRoad = { localScale: 19, speedLimit: kmh(90) }

    expect(highwayFactorOf(cityRoad, kmh(50))).toBeCloseTo(0)
    expect(highwayFactorOf(highwayRoad, kmh(85))).toBeCloseTo(1)
    expect(cruiseExpansionFactor(kmh(85), highwayRoad, farTurn)).toBeGreaterThan(0.9)
    expect(cruiseExpansionFactor(kmh(85), highwayRoad, nearTurn)).toBe(0)
    expect(cruiseExpansionFactor(kmh(60), cityRoad, farTurn)).toBe(0)

    const city55 = navigationCameraFor(kmh(55), standard, farTurn, { road: cityRoad })
    const hwy55 = navigationCameraFor(kmh(55), standard, farTurn, { road: highwayRoad })
    const hwy85Far = navigationCameraFor(kmh(85), standard, farTurn, { road: highwayRoad })
    const hwy85Near = navigationCameraFor(kmh(85), standard, nearTurn, { road: highwayRoad })

    expect(hwy55.zoom).toBeLessThan(city55.zoom)
    expect(hwy85Far.zoom).toBeLessThan(hwy85Near.zoom)
    expect(hwy85Far.pitch).toBeGreaterThan(hwy85Near.pitch)

    const dynMax = navigationCameraFor(kmh(130), { ...standard, intensity: 'dynamic' }, farTurn, {
      road: highwayRoad,
    })
    expect(dynMax.zoom).toBeGreaterThanOrEqual(AUTO_ZOOM_MIN_3D)
  })

  it('scales TTC junction lookahead distance with speed and turn kind', () => {
    const cityRange = junctionDistanceRange(kmh(30), 'right')
    const hwyRange = junctionDistanceRange(kmh(110), 'right')
    const exitRange = junctionDistanceRange(kmh(110), 'exit-right')
    expect(cityRange.startM).toBe(140)
    expect(hwyRange.startM).toBeGreaterThan(340)
    expect(exitRange.startM).toBeGreaterThan(hwyRange.startM)
    expect(hwyRange.fullM).toBeGreaterThan(cityRange.fullM)
  })

  it('compensates 2D modes, compact screens, and manual zoom offsets cleanly', () => {
    expect(cameraModeZoomAdjustment('3d-heading', kmh(90))).toBe(0)
    const adj2dHead = cameraModeZoomAdjustment('2d-heading', kmh(90))
    const adj2dNorth = cameraModeZoomAdjustment('2d-north', kmh(90))
    expect(adj2dHead).toBeLessThan(0)
    expect(adj2dNorth).toBeLessThan(adj2dHead)
    expect(Math.abs(cameraModeZoomAdjustment('2d-north', kmh(90), 1))).toBeLessThan(Math.abs(adj2dNorth))

    // Standard 1280x720 has zero compensation whether cards are shown or hidden (no UI toggle jump).
    expect(viewportZoomAdjustment({ width: 1280, height: 720, leftOcc: 136, rightOcc: 24 })).toBe(0)
    expect(viewportZoomAdjustment({ width: 1280, height: 720, leftOcc: 446, rightOcc: 110 })).toBe(0)
    // Compact 1280x480 widens smoothly to preserve forward sightline.
    const compactAdj = viewportZoomAdjustment({ width: 1280, height: 480, leftOcc: 380, rightOcc: 90 })
    expect(compactAdj).toBeLessThan(-0.3)
    expect(compactAdj).toBeGreaterThan(-0.5)
    expect(dashboardCameraFor(kmh(80), { width: 1280, height: 480, leftOcc: 0, rightOcc: 0 }).zoom).toBeLessThan(
      dashboardCameraFor(kmh(80), { width: 1280, height: 720, leftOcc: 0, rightOcc: 0 }).zoom,
    )

    // Manual negative zoom offset softens strongly near junctions and restores at 0 weight.
    expect(effectiveZoomOffset(-2.4, 0)).toBeCloseTo(-2.4)
    expect(effectiveZoomOffset(-2.4, 1)).toBeCloseTo(-0.6)
    expect(effectiveZoomOffset(1.5, 1)).toBeCloseTo(0.975)

    // Adaptive glide duration scales smoothly for large zoom jumps (e.g. route overview -> departure).
    expect(glideDurationFor({ zoom: 16 }, { zoom: 17 })).toBe(900)
    expect(glideDurationFor({ zoom: 10 }, { zoom: 17 })).toBe(1300)
  })

  it('computes manual zoom offset relative to speed/mode/viewport baseline', () => {
    const ctx = { road: { localScale: 19, speedLimit: kmh(90) }, cameraMode: '2d-north' as const }
    const base = navSpeedZoom(kmh(90), standard, ctx)
    expect(navZoomOffsetFor(base - 1.2, kmh(90), standard, ctx)).toBeCloseTo(-1.2)
    expect(navZoomOffsetFor(30, 0, standard)).toBe(2)
    expect(navZoomOffsetFor(5, 0, standard)).toBe(-4)
  })
})

describe('visualCenterPadding', () => {
  it('centers the vehicle in the unobstructed road corridor during active full-screen navigation', () => {
    // 1280x720: left cards end at 446px, weighted right corner inset is 110px
    const pad = visualCenterPadding({
      width: 1280,
      height: 720,
      leftOcc: 446,
      rightOcc: 110,
      northUp: false,
      puckFromTop: 0.66,
    })
    expect(pad.left).toBeCloseTo(336)
    expect(pad.right).toBe(0)
    expect(pad.bottom).toBe(0)
    expect(pad.top).toBeCloseTo(720 * 0.32)
    // Resulting vehicle screen x = 640 + 168 = 808px (midway between 446 and 1170)
    expect(640 + visualShiftXOf(pad)).toBeCloseTo(808)
  })

  it('centers the vehicle in the content area beside the sidebar when free-driving', () => {
    const pad = visualCenterPadding({
      width: 1280,
      height: 720,
      leftOcc: 136,
      rightOcc: 24,
      northUp: false,
    })
    expect(pad.left).toBeCloseTo(112)
    expect(pad.right).toBe(0)
    expect(640 + visualShiftXOf(pad)).toBeCloseTo(696)
  })

  it('zeros vertical offset in north-up mode while preserving horizontal visual center', () => {
    const pad = visualCenterPadding({
      width: 1280,
      height: 720,
      leftOcc: 446,
      rightOcc: 110,
      northUp: true,
    })
    expect(pad.top).toBe(0)
    expect(pad.bottom).toBe(0)
    expect(pad.left).toBeCloseTo(336)
  })

  it('clamps horizontal padding on narrow screens so the truck never crowds the right edge', () => {
    const pad = visualCenterPadding({
      width: 640,
      height: 480,
      leftOcc: 420,
      rightOcc: 80,
      northUp: false,
    })
    expect(pad.left).toBeCloseTo(640 * 0.34)
    expect(320 + visualShiftXOf(pad)).toBeLessThanOrEqual(640 * 0.67 + 0.01)
  })

  it('blends and compares all four padding sides cleanly', () => {
    const a = { top: 0, bottom: 0, left: 0, right: 0 }
    const b = { top: 200, bottom: 0, left: 300, right: 0 }
    expect(blendPadding(a, b, 0.5)).toEqual({ top: 100, bottom: 0, left: 150, right: 0 })
    expect(samePadding({ top: 200.01, bottom: 0, left: 299.98, right: 0 }, b)).toBe(true)
    expect(samePadding({ top: 200, bottom: 0, left: 290, right: 0 }, b)).toBe(false)
  })
})

describe('MapCameraMode cycling', () => {
  it('validates camera modes and cycles through 3d-heading -> 2d-heading -> 2d-north -> 3d-heading', () => {
    for (const mode of MAP_CAMERA_MODES) expect(isMapCameraMode(mode)).toBe(true)
    expect(isMapCameraMode('bird-eye')).toBe(false)
    expect(nextCameraMode('3d-heading')).toBe('2d-heading')
    expect(nextCameraMode('2d-heading')).toBe('2d-north')
    expect(nextCameraMode('2d-north')).toBe('3d-heading')
  })
})

describe('DynamicZoomController', () => {
  const standard: DynamicCameraSettings = { autoZoom: true, intensity: 'standard', junctionZoom: true }
  const kmh = (v: number) => v / 3.6
  const stdViewport = { width: 1280, height: 720, leftOcc: 380, rightOcc: 90 }
  const hwyRoad = { localScale: 19, speedLimit: kmh(90) }
  const cityRoad = { localScale: 3, speedLimit: kmh(50) }

  function baseInput(overrides: Partial<ZoomStepInput> = {}): ZoomStepInput {
    return {
      now: 0,
      dt: 50,
      speed: 0,
      gear: 1,
      parkingBrake: false,
      bearing: 0,
      position: [0, 0],
      currentZoom: 16,
      interactive: true,
      settings: standard,
      cameraMode: '3d-heading',
      routeId: null,
      routeStopCount: 0,
      nextStopDistance: null,
      guidance: null,
      road: hwyRoad,
      viewport: stdViewport,
      zoomOffset: 0,
      ...overrides,
    }
  }

  it('frames yard exits on departure when a new route starts while stationary, holds while parked, and releases on rollout', () => {
    const ctrl = new DynamicZoomController()
    const firstTurn = {
      step: { kind: 'turn' as const, maneuver: { node: 2, turn: 'right' as const, angle: 90, exit: null } },
      distance: 120,
    }
    // Parked with no route initially
    const parked = ctrl.step(baseInput({ now: 0, speed: 0, parkingBrake: true, road: cityRoad }))
    // New route accepted while parked -> wider departure orientation & flatter pitch
    const depStart = ctrl.step(
      baseInput({ now: 100, dt: 100, speed: 0, parkingBrake: true, routeId: 10, guidance: firstTurn, road: cityRoad }),
    )
    expect(depStart.phase).toBe('departure')
    expect(depStart.targetZoom).toBeLessThan(parked.targetZoom - 0.4)
    expect(depStart.targetPitch).toBeLessThan(parked.targetPitch)

    // Waiting parked for 20s does NOT expire departure orientation.
    let afterWait = depStart
    for (let t = 200; t <= 20_000; t += 200) {
      afterWait = ctrl.step(
        baseInput({ now: t, dt: 200, speed: 0, parkingBrake: true, routeId: 10, guidance: firstTurn, road: cityRoad }),
      )
    }
    expect(afterWait.phase).toBe('departure')
    expect(afterWait.targetZoom).toBeCloseTo(depStart.targetZoom, 2)

    // Rolling out > 45m / accelerating >= 22 km/h releases departure smoothly.
    let launched = afterWait
    for (let i = 1; i <= 30; i++) {
      launched = ctrl.step(
        baseInput({
          now: 20_000 + i * 150,
          dt: 150,
          speed: kmh(30),
          position: [0, -60 - i * 3],
          routeId: 10,
          guidance: { ...firstTurn, distance: 600 },
          road: cityRoad,
        }),
      )
    }
    expect(launched.phase).toBe('cruise')

    // Mid-highway reroute at 85 km/h never triggers departure orientation.
    const hwyCtrl = new DynamicZoomController()
    hwyCtrl.step(baseInput({ now: 0, speed: kmh(85), routeId: 1, road: hwyRoad }))
    const rerouted = hwyCtrl.step(baseInput({ now: 100, dt: 100, speed: kmh(85), routeId: 2, road: hwyRoad }))
    expect(rerouted.phase).toBe('cruise')
  })

  it('prevents zoom pumping on brief highway braking and suppresses small cruise speed ripples via deadband', () => {
    const ctrl = new DynamicZoomController()
    const farTurn = {
      step: { kind: 'turn' as const, maneuver: { node: 5, turn: 'right' as const, angle: 90, exit: null } },
      distance: 3000,
    }
    const cruise = ctrl.step(baseInput({ now: 0, speed: kmh(85), routeId: 1, guidance: farTurn }))

    // Cruise control wobble ±3 km/h stays completely locked inside deadband.
    let maxWobble = 0
    for (let i = 1; i <= 20; i++) {
      const wobbleSpeed = kmh(85 + (i % 2 === 0 ? 3 : -3))
      const out = ctrl.step(
        baseInput({
          now: i * 100,
          dt: 100,
          speed: wobbleSpeed,
          routeId: 1,
          guidance: farTurn,
          currentZoom: cruise.targetZoom,
        }),
      )
      maxWobble = Math.max(maxWobble, Math.abs(out.targetZoom - cruise.targetZoom))
    }
    expect(maxWobble).toBe(0)

    // Brief 1.5s braking to 70 km/h then back to 85 km/h produces minimal zoom pumping (< 0.08).
    let peakDuringBrake = cruise.targetZoom
    for (let t = 2100; t <= 3600; t += 100) {
      const out = ctrl.step(
        baseInput({ now: t, dt: 100, speed: kmh(70), routeId: 1, guidance: farTurn, currentZoom: cruise.targetZoom }),
      )
      peakDuringBrake = Math.max(peakDuringBrake, out.targetZoom)
      expect(out.zoomTauMs).toBe(AUTO_ZOOM_IN_TAU_MS)
    }
    expect(peakDuringBrake - cruise.targetZoom).toBeLessThan(0.08)
  })

  it('ratchets monotonically when braking into a junction, holds post-turn and across consecutive turns, and freezes zoom-out while cornering', () => {
    const ctrl = new DynamicZoomController()
    const turn = { kind: 'turn' as const, maneuver: { node: 4, turn: 'right' as const, angle: 90, exit: null } }
    const nextTurn = { kind: 'turn' as const, maneuver: { node: 5, turn: 'left' as const, angle: -90, exit: null } }
    const farTurn = { kind: 'turn' as const, maneuver: { node: 9, turn: 'right' as const, angle: 90, exit: null } }

    // Approach at 95 km/h from highway cruise zoom (14.7), 250m away -> engaged inside TTC window & zooming IN fast.
    const at250 = ctrl.step(
      baseInput({ now: 0, speed: kmh(95), routeId: 1, currentZoom: 14.7, guidance: { step: turn, distance: 250 } }),
    )
    expect(at250.focusWeight).toBeGreaterThan(0)
    expect(at250.zoomTauMs).toBe(JUNCTION_ZOOM_IN_TAU_MS)

    // Brake hard to 45 km/h at 210m -> must NOT drop focusWeight or zoom back out.
    const braked210 = ctrl.step(
      baseInput({
        now: 200,
        dt: 200,
        speed: kmh(45),
        routeId: 1,
        guidance: { step: turn, distance: 210, then: nextTurn },
      }),
    )
    expect(braked210.focusWeight).toBeGreaterThanOrEqual(at250.focusWeight)
    expect(braked210.targetZoom).toBeGreaterThanOrEqual(at250.targetZoom)

    // Reach junction apex (30m) with consecutive `then` turn, then pass node while still turning (yawRate ~25°/s).
    const apex = ctrl.step(
      baseInput({
        now: 400,
        dt: 200,
        speed: kmh(40),
        bearing: 0,
        routeId: 1,
        guidance: { step: turn, distance: 30, then: nextTurn },
      }),
    )
    expect(apex.focusWeight).toBeGreaterThan(0.9)

    // Immediately after clearing node while turning around the corner, post-turn hold keeps zoom steady for > 2s.
    let afterTurn = apex
    for (let i = 1; i <= 10; i++) {
      afterTurn = ctrl.step(
        baseInput({
          now: 400 + i * 200,
          dt: 200,
          speed: kmh(55),
          bearing: (i * 5) % 360,
          routeId: 1,
          guidance: { step: farTurn, distance: 4000 },
          currentZoom: apex.targetZoom,
        }),
      )
    }
    expect(afterTurn.phase).toBe('post-turn')
    expect(afterTurn.focusWeight).toBeGreaterThan(0.8)

    // Straighten out for several seconds -> smoothly expands back out with AUTO_ZOOM_OUT_TAU_MS.
    let expanded = afterTurn
    for (let i = 1; i <= 40; i++) {
      expanded = ctrl.step(
        baseInput({
          now: 2400 + i * 200,
          dt: 200,
          speed: kmh(85),
          bearing: 50,
          routeId: 1,
          guidance: { step: farTurn, distance: 4000 },
          currentZoom: apex.targetZoom,
        }),
      )
    }
    expect(expanded.phase).toBe('cruise')
    expect(expanded.targetZoom).toBeLessThan(apex.targetZoom - 2)
    expect(expanded.zoomTauMs).toBe(AUTO_ZOOM_OUT_TAU_MS)

    // Free-drive active cornering guard: accelerating while turning sharply (~30°/s) freezes zoom-out vs straight accel.
    const curveCtrl = new DynamicZoomController()
    const straightCtrl = new DynamicZoomController()
    curveCtrl.step(baseInput({ now: 0, speed: kmh(35), bearing: 0, road: cityRoad }))
    straightCtrl.step(baseInput({ now: 0, speed: kmh(35), bearing: 0, road: cityRoad }))
    let curveAt300 = curveCtrl.step(baseInput({ now: 100, dt: 100, speed: kmh(70), bearing: 3, road: hwyRoad }))
    let straightOut = straightCtrl.step(baseInput({ now: 100, dt: 100, speed: kmh(70), bearing: 0, road: hwyRoad }))
    for (let i = 2; i <= 15; i++) {
      const cur = curveCtrl.step(baseInput({ now: i * 100, dt: 100, speed: kmh(70), bearing: i * 3, road: hwyRoad }))
      straightOut = straightCtrl.step(baseInput({ now: i * 100, dt: 100, speed: kmh(70), bearing: 0, road: hwyRoad }))
      if (i === 4) curveAt300 = cur
      if (i > 4) expect(cur.targetZoom).toBe(curveAt300.targetZoom)
    }
    expect(curveAt300.targetZoom).toBeGreaterThan(straightOut.targetZoom + 0.5)
  })

  it('prevents arrival GPS-clear bounce with arrival-settled hold, handles intermediate stops, and holds overhead view while reversing', () => {
    const ctrl = new DynamicZoomController()
    // Approach final destination to 30m inside yard.
    const inYard = ctrl.step(
      baseInput({
        now: 0,
        speed: kmh(20),
        position: [100, 100],
        routeId: 7,
        guidance: { step: { kind: 'arrive' }, distance: 30 },
        road: cityRoad,
      }),
    )
    expect(inYard.phase).toBe('arrival-yard')

    // Game announces arrival and clears route/GPS immediately -> stays in arrival-settled yard view (no bounce!).
    const arrived = ctrl.step(
      baseInput({
        now: 200,
        dt: 200,
        speed: kmh(22),
        position: [105, 100],
        routeId: null,
        guidance: null,
        road: cityRoad,
        zoomOffset: -2,
      }),
    )
    expect(arrived.phase).toBe('arrival-settled')
    expect(arrived.targetZoom).toBeGreaterThan(16.8)
    expect(arrived.targetPitch).toBeLessThanOrEqual(36)

    // Reversing into loading bay & shifting R -> D briefly keeps steady overhead maneuvering view.
    const reversing = ctrl.step(
      baseInput({
        now: 600,
        dt: 200,
        speed: -2,
        gear: -1,
        position: [103, 100],
        routeId: null,
        guidance: null,
        road: cityRoad,
      }),
    )
    expect(reversing.targetPitch).toBeLessThanOrEqual(36)
    const forwardNudge = ctrl.step(
      baseInput({
        now: 1100,
        dt: 200,
        speed: 1.5,
        gear: 1,
        position: [104, 100],
        routeId: null,
        guidance: null,
        road: cityRoad,
      }),
    )
    expect(forwardNudge.targetPitch).toBeLessThanOrEqual(36)

    // Driving > 100m away at 35 km/h releases arrival-settled smoothly.
    let leftYard = forwardNudge
    for (let i = 1; i <= 40; i++) {
      leftYard = ctrl.step(
        baseInput({
          now: 1200 + i * 200,
          dt: 200,
          speed: kmh(35),
          position: [105 + 120 + i * 5, 100],
          routeId: null,
          guidance: null,
          road: cityRoad,
        }),
      )
    }
    expect(leftYard.phase).toBe('cruise')

    // Cancelling a route far from destination (> 140m) does NOT trigger arrival-settled.
    const cancelCtrl = new DynamicZoomController()
    cancelCtrl.step(
      baseInput({
        now: 0,
        speed: kmh(80),
        routeId: 8,
        guidance: { step: { kind: 'arrive' }, distance: 900 },
      }),
    )
    const cancelled = cancelCtrl.step(baseInput({ now: 200, dt: 200, speed: kmh(80), routeId: null, guidance: null }))
    expect(cancelled.phase).toBe('cruise')

    // Reaching an intermediate stop (< 90m) triggers brief stop-hold without jumping out.
    const stopCtrl = new DynamicZoomController()
    stopCtrl.step(
      baseInput({
        now: 0,
        speed: kmh(25),
        position: [0, 0],
        routeId: 9,
        routeStopCount: 1,
        nextStopDistance: 30,
        guidance: { step: { kind: 'arrive' }, distance: 5000 },
      }),
    )
    const atStop = stopCtrl.step(
      baseInput({
        now: 200,
        dt: 200,
        speed: kmh(10),
        position: [10, 0],
        routeId: 9,
        routeStopCount: 0,
        nextStopDistance: null,
        guidance: { step: { kind: 'arrive' }, distance: 5000 },
      }),
    )
    expect(atStop.phase).toBe('stop-hold')
  })

  it('responds snappily to manual zoom (~250ms), attenuates negative offset near junctions, and improves Dashboard smoothing', () => {
    const ctrl = new DynamicZoomController()
    const farTurn = {
      step: { kind: 'turn' as const, maneuver: { node: 5, turn: 'right' as const, angle: 90, exit: null } },
      distance: 3000,
    }
    const base = ctrl.step(baseInput({ now: 0, speed: kmh(85), routeId: 1, guidance: farTurn, zoomOffset: 0 }))
    ctrl.notifyManualZoom(100)
    const manual = ctrl.step(
      baseInput({
        now: 120,
        dt: 20,
        speed: kmh(85),
        routeId: 1,
        guidance: farTurn,
        zoomOffset: -1,
        currentZoom: base.targetZoom,
      }),
    )
    expect(manual.zoomTauMs).toBe(MANUAL_ZOOM_TAU_MS)
    // Verify exponential damping with MANUAL_ZOOM_TAU_MS settles > 80% within 250ms.
    expect(1 - Math.exp(-250 / manual.zoomTauMs)).toBeGreaterThan(0.8)

    // With manual offset -2, approaching a junction softens the offset so junction stays clearly visible.
    const nearTurn = ctrl.step(
      baseInput({
        now: 1200,
        dt: 100,
        speed: kmh(60),
        routeId: 1,
        guidance: { step: { kind: 'turn', maneuver: { node: 5, turn: 'right', angle: 90, exit: null } }, distance: 30 },
        zoomOffset: -2,
      }),
    )
    expect(nearTurn.targetZoom).toBeGreaterThan(17.1)

    // Teleport (> 500m) resets holds cleanly and reseeds speed without cold-start glitch.
    const teleported = ctrl.step(
      baseInput({ now: 1300, dt: 50, speed: kmh(90), position: [5000, 0], routeId: 1, guidance: farTurn }),
    )
    expect(teleported.phase).toBe('cruise')
    expect(teleported.filteredSpeed).toBeCloseTo(kmh(90), 1)

    // Dashboard mode shares anti-breathing filter and snappy manual zoom.
    const dashCtrl = new DynamicZoomController()
    const dashCruise = dashCtrl.step(baseInput({ now: 0, interactive: false, speed: kmh(90) }))
    const dashBrake = dashCtrl.step(baseInput({ now: 500, dt: 100, interactive: false, speed: kmh(72) }))
    expect(Math.abs(dashBrake.targetZoom - dashCruise.targetZoom)).toBeLessThan(0.05)
    dashCtrl.notifyManualZoom(600)
    const dashManual = dashCtrl.step(baseInput({ now: 620, dt: 20, interactive: false, speed: kmh(90), zoomOffset: 1 }))
    expect(dashManual.zoomTauMs).toBe(MANUAL_ZOOM_TAU_MS)
  })
})
