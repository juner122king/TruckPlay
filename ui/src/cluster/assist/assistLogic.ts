import {
  TRAFFIC_FLAG_BRAKING,
  TRAFFIC_FLAG_LEFT_BLINKER,
  TRAFFIC_FLAG_PARKED,
  TRAFFIC_FLAG_RIGHT_BLINKER,
  TRAFFIC_FLAG_TRAILER,
  TRAFFIC_KIND_PARKED_CAR,
  TRAFFIC_KIND_PARKED_TRAILER,
  TRAFFIC_KIND_TRAILER,
  TRAFFIC_KIND_TRUCK,
  type SemaphoreInfo,
  type TrafficVehicle,
} from '../../shared/host'
import {
  headingForward,
  LIGHT_ALIGN_MIN,
  LIGHT_MAX_LATERAL,
  type LightCandidate,
  selectIntersectionLights,
  semaphoreDirectionOf,
  type TrafficLightDirection,
} from '../../shared/semaphores'
import type { NearbyPlayerPoint } from '../state/clusterStore'
import {
  projectOntoRoadSpineInto,
  type RoadSpine,
  sampleRoadSpineInto,
  type SpineProjection,
  type SpineSample,
} from './roadSpine'

export interface EgoPoint {
  /** Metres to the right of the player's nose (negative = left). */
  right: number
  /** Metres ahead of the player's nose (negative = behind). */
  forward: number
}

export interface AssistVehicle {
  id: number
  right: number
  forward: number
  /** Relative yaw in radians (0 = aligned with player forward, left positive). */
  relYaw: number
  speed: number
  width: number
  height: number
  length: number
  /** `TRAFFIC_KIND_*`: 0=car, 1=van, 2=truck, 3=bus, 4=trailer, 5=parked_car, 6=parked_truck, 7=parked_trailer */
  kind: number
  braking: boolean
  leftBlinker: boolean
  rightBlinker: boolean
  headlights: boolean
  parked: boolean
  isTrailer: boolean
  isPlayer: boolean
  /** Arc-length distance along ego road spine (metres). */
  roadS?: number
  /** Signed lateral offset from ego road centerline (metres, positive = right). */
  roadLateral?: number
  /** Projected ground elevation (metres) so vehicles rest flush on sloped roads. */
  groundY?: number
}

export interface AssistSemaphore extends SemaphoreInfo, EgoPoint {
  direction: TrafficLightDirection
  groundY?: number
  roadS?: number
}

export interface AssistAnalysis {
  vehicles: AssistVehicle[]
  leadVehicle: AssistVehicle | null
  leftBlindSpot: boolean
  rightBlindSpot: boolean
  /** Primary ahead semaphore matching current turn intent (used for stop-line color and red-light braking hint). */
  aheadSemaphore: AssistSemaphore | null
  /** All distinct directional semaphores at the upcoming intersection, ordered left -> straight -> right (0..3 items). */
  aheadSemaphores: AssistSemaphore[]
}

export interface ProjectedPoint {
  x: number
  y: number
  scale: number
}

export type FcwLevel = 'none' | 'caution' | 'danger'

const TWO_PI = Math.PI * 2
export const CAM_BACK = 31.5
export const CAM_HEIGHT = 9.2
export const CAM_PITCH = 0.22 // widescreen twin-dial corridor angle: horizon ~35%, full trailer + blue apron framed
export const CAM_FOCAL_RATIO = 0.64
export const CAM_CENTER_Y_RATIO = 0.73
const VERTICAL_FILTER_M = 5.5

// Active dynamic camera parameters (updated smoothly per-frame by AssistCanvas based on ego speed)
let activeCamBack = CAM_BACK
let activeCamHeight = CAM_HEIGHT
let activeCosPitch = Math.cos(CAM_PITCH)
let activeSinPitch = Math.sin(CAM_PITCH)
let activeTanPitch = Math.tan(CAM_PITCH)

/** Sets speed-adaptive camera parameters for the current AssistCanvas frame. */
export function setDynamicCamera(camBack: number, camHeight: number, camPitch: number): void {
  activeCamBack = camBack
  activeCamHeight = camHeight
  activeCosPitch = Math.cos(camPitch)
  activeSinPitch = Math.sin(camPitch)
  activeTanPitch = Math.tan(camPitch)
}

/** Resets camera parameters back to baseline static defaults. */
export function resetDynamicCamera(): void {
  setDynamicCamera(CAM_BACK, CAM_HEIGHT, CAM_PITCH)
}

/** Computes speed-adaptive lookahead camera offsets (closer & steeper at low speed, extended horizon on motorways). */
export function targetDynamicCameraForSpeed(speedMs: number): { back: number; height: number; pitch: number } {
  const spd = Math.abs(speedMs || 0)
  // Smooth 0..1 blend from 10 m/s (36 km/h) to 25 m/s (90 km/h)
  const t = Math.max(0, Math.min(1, (spd - 10) / 15))
  return {
    back: CAM_BACK - 1.2 + t * 4.4,
    height: CAM_HEIGHT + 0.35 - t * 0.65,
    pitch: CAM_PITCH + 0.014 - t * 0.032,
  }
}

const projScratch: SpineProjection = { s: 0, lateral: 0, up: 0, tangentYaw: 0 }
const beforeSpineScratch: SpineSample = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }
const afterSpineScratch: SpineSample = { right: 0, up: 0, forward: 0, nx: 0, nz: 0, yaw: 0 }

/** Computes the screen-space Y coordinate of the true level horizon (`forward -> ∞, up = 0`). */
export function computeHorizonY(width: number, height: number): number {
  return height * CAM_CENTER_Y_RATIO - activeTanPitch * (width * CAM_FOCAL_RATIO)
}

/**
 * Converts SCS world coordinates `(wx, wz)` into the player's ego frame (`right`, `forward`).
 * SCS heading is in turns `[0, 1)`: 0 = north (`-z`), increasing counterclockwise (west = `0.25`, `-x`).
 */
export function worldToEgo(wx: number, wz: number, px: number, pz: number, headingTurns: number): EgoPoint {
  const rad = headingTurns * TWO_PI
  const sin = Math.sin(rad)
  const cos = Math.cos(rad)
  const fx = -sin
  const fz = -cos
  const rx = cos
  const rz = -sin
  const dx = wx - px
  const dz = wz - pz
  return {
    right: dx * rx + dz * rz,
    forward: dx * fx + dz * fz,
  }
}

export function normalizeAngle(rad: number): number {
  let a = rad % TWO_PI
  if (a > Math.PI) a -= TWO_PI
  if (a < -Math.PI) a += TWO_PI
  return a
}

/**
 * Zero-allocation pinhole 3D projection writing into caller-provided `out`.
 * Returns `false` when the point lies behind or too close to the camera plane.
 */
export function projectEgoInto(
  right: number,
  up: number,
  forward: number,
  width: number,
  height: number,
  out: ProjectedPoint,
): boolean {
  const depth = forward + activeCamBack
  if (depth <= 1.2) return false

  const yRel = up - activeCamHeight
  const zCam = depth * activeCosPitch - yRel * activeSinPitch
  if (zCam <= 0.8) return false

  const yCam = yRel * activeCosPitch + depth * activeSinPitch
  const scale = (width * CAM_FOCAL_RATIO) / zCam
  out.x = width * 0.5 + right * scale
  out.y = height * CAM_CENTER_Y_RATIO - yCam * scale
  out.scale = scale
  return true
}

/**
 * Simple pinhole 3D camera behind and above the player's cab looking ahead down the road.
 */
export function projectEgo(
  right: number,
  up: number,
  forward: number,
  width: number,
  height: number,
): ProjectedPoint | null {
  const out: ProjectedPoint = { x: 0, y: 0, scale: 0 }
  return projectEgoInto(right, up, forward, width, height, out) ? out : null
}

// Single-slot memoization cache keyed by input values & array references.
let cachedScene: {
  px: number
  py: number | undefined
  pz: number
  headingTurns: number
  traffic: TrafficVehicle[]
  nearbyPlayers: NearbyPlayerPoint[]
  semaphores: SemaphoreInfo[]
  spineHash: number
  wantLeft: boolean
  wantRight: boolean
  result: AssistAnalysis
} | null = null

function spineSignature(spine: RoadSpine | null | undefined): number {
  if (!spine || spine.length < 2) return 0
  const last = spine.length - 1
  const mid = last >> 1
  return (
    spine.curvature * 1e5 +
    spine.routeWeight * 1e3 +
    spine.cx[mid] * 17 +
    spine.cx[last] * 31 +
    spine.cy[mid] * 13 +
    spine.cy[last] * 29
  )
}

/**
 * Merges single-player AI traffic + TruckersMP nearby players into ego-frame vehicles, identifies the ACC lead
 * vehicle, computes left/right blind-spot warnings, and locates the closest ahead traffic signal.
 * When `roadSpine` is provided, lead-vehicle lock, blind-spot lanes, and vehicle ground elevation follow the
 * curved 3D road centerline instead of a straight ego axis.
 */
export function analyzeAssistScene(
  px: number,
  pz: number,
  headingTurns: number,
  traffic: TrafficVehicle[],
  nearbyPlayers: NearbyPlayerPoint[],
  semaphores: SemaphoreInfo[],
  roadSpine?: RoadSpine | null,
  py?: number,
  wantLeft = false,
  wantRight = false,
): AssistAnalysis {
  const sHash = spineSignature(roadSpine)
  if (
    cachedScene &&
    cachedScene.px === px &&
    cachedScene.py === py &&
    cachedScene.pz === pz &&
    cachedScene.headingTurns === headingTurns &&
    cachedScene.traffic === traffic &&
    cachedScene.nearbyPlayers === nearbyPlayers &&
    cachedScene.semaphores === semaphores &&
    cachedScene.spineHash === sHash &&
    cachedScene.wantLeft === wantLeft &&
    cachedScene.wantRight === wantRight
  ) {
    return cachedScene.result
  }

  // Precompute heading basis once for all vehicles, players, and semaphores.
  const rad = headingTurns * TWO_PI
  const sin = Math.sin(rad)
  const cos = Math.cos(rad)
  const fx = -sin
  const fz = -cos
  const rx = cos
  const rz = -sin

  const hasSpine = Boolean(roadSpine && roadSpine.length >= 2)
  const checkPy = typeof py === 'number' && Number.isFinite(py)
  const vehicles: AssistVehicle[] = []

  for (let i = 0; i < traffic.length; i++) {
    const v = traffic[i]
    if (checkPy && Number.isFinite(v.y) && Math.abs(v.y - py) > VERTICAL_FILTER_M) continue
    const dx = v.x - px
    const dz = v.z - pz
    const right = dx * rx + dz * rz
    const forward = dx * fx + dz * fz
    if (forward < -22 || forward > 185 || Math.abs(right) > 65) continue

    let roadS = forward
    let roadLateral = right
    let groundY = 0
    if (hasSpine && projectOntoRoadSpineInto(roadSpine!, right, forward, projScratch)) {
      roadS = projScratch.s
      roadLateral = projScratch.lateral
      groundY = projScratch.up
      if (Math.abs(roadLateral) > 28) continue
    } else if (Math.abs(right) > 30) {
      continue
    }

    const relYaw = normalizeAngle((v.heading - headingTurns) * TWO_PI)
    const parked = (v.flags & TRAFFIC_FLAG_PARKED) !== 0 || v.kind >= TRAFFIC_KIND_PARKED_CAR
    const isTrailer =
      (v.flags & TRAFFIC_FLAG_TRAILER) !== 0 ||
      v.kind === TRAFFIC_KIND_TRAILER ||
      v.kind === TRAFFIC_KIND_PARKED_TRAILER
    vehicles.push({
      id: v.id,
      right,
      forward,
      relYaw,
      speed: v.speed,
      width: v.width || 2.0,
      height: v.height || 1.6,
      length: v.length || 4.6,
      kind: v.kind,
      braking: (v.flags & TRAFFIC_FLAG_BRAKING) !== 0,
      leftBlinker: (v.flags & TRAFFIC_FLAG_LEFT_BLINKER) !== 0,
      rightBlinker: (v.flags & TRAFFIC_FLAG_RIGHT_BLINKER) !== 0,
      headlights: !parked,
      parked,
      isTrailer,
      isPlayer: false,
      roadS,
      roadLateral,
      groundY,
    })
  }

  for (let i = 0; i < nearbyPlayers.length; i++) {
    const p = nearbyPlayers[i]
    const dx = p.x - px
    const dz = p.z - pz
    const right = dx * rx + dz * rz
    const forward = dx * fx + dz * fz
    if (forward < -22 || forward > 185 || Math.abs(right) > 65) continue
    // Avoid duplicating a vehicle already close to an AI slot (squared distance avoids hypot).
    if (right * right + forward * forward < 2.25) continue

    let roadS = forward
    let roadLateral = right
    let groundY = 0
    if (hasSpine && projectOntoRoadSpineInto(roadSpine!, right, forward, projScratch)) {
      roadS = projScratch.s
      roadLateral = projScratch.lateral
      groundY = projScratch.up
      if (Math.abs(roadLateral) > 28) continue
    } else if (Math.abs(right) > 30) {
      continue
    }

    vehicles.push({
      id: 900_000 + p.id,
      right,
      forward,
      relYaw: normalizeAngle((p.heading - headingTurns) * TWO_PI),
      speed: 0,
      width: 2.55,
      height: 3.9,
      length: 7.2,
      kind: TRAFFIC_KIND_TRUCK,
      braking: false,
      leftBlinker: false,
      rightBlinker: false,
      headlights: true,
      parked: false,
      isTrailer: false,
      isPlayer: true,
      roadS,
      roadLateral,
      groundY,
    })
  }

  // Sort back-to-front (painter's order)
  vehicles.sort((a, b) => b.forward - a.forward)

  let leadVehicle: AssistVehicle | null = null
  let leadRoadS = Infinity
  let leftBlindSpot = false
  let rightBlindSpot = false

  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]
    let vS = v.roadS ?? v.forward
    let vLat = v.roadLateral ?? v.right
    let tangentYaw = 0
    if (hasSpine && projectOntoRoadSpineInto(roadSpine!, v.right, v.forward, projScratch)) {
      vS = projScratch.s
      vLat = projScratch.lateral
      tangentYaw = projScratch.tangentYaw
    }
    const sameDirection = Math.abs(normalizeAngle(v.relYaw - tangentYaw)) < Math.PI * 0.45
    // Parked roadside vehicles only trigger lead lock if directly blocking our lane ahead at close range
    const leadAllowed = !v.parked || (Math.abs(vLat) < 1.3 && vS < 42)
    if (leadAllowed && sameDirection && vS > 4 && vS < 105 && Math.abs(vLat) < 2.2) {
      if (!leadVehicle || vS < leadRoadS) {
        leadVehicle = v
        leadRoadS = vS
      }
    }
    // Parked roadside cars never trigger moving blind-spot warnings
    if (!v.parked && vS >= -16 && vS <= 7.5 && Math.abs(vLat) >= 1.9 && Math.abs(vLat) <= 6.2) {
      if (vLat < 0) leftBlindSpot = true
      else rightBlindSpot = true
    }
  }

  interface AssistLightCandidate extends LightCandidate {
    right: number
    forward: number
    groundY: number
  }
  const semCandidates: AssistLightCandidate[] = []
  for (let i = 0; i < semaphores.length; i++) {
    const s = semaphores[i]
    if (s.state > 3) continue
    if (!Number.isFinite(s.x) || !Number.isFinite(s.z) || !Number.isFinite(s.heading)) continue
    if (checkPy && Number.isFinite(s.y) && Math.abs(s.y - py) > 12) continue
    const dx = s.x - px
    const dz = s.z - pz
    const right = dx * rx + dz * rz
    const forward = dx * fx + dz * fz
    let semS = forward
    let semLat = right
    let groundY = 0
    let ux = fx
    let uz = fz
    if (hasSpine && projectOntoRoadSpineInto(roadSpine!, right, forward, projScratch)) {
      semS = projScratch.s
      semLat = projScratch.lateral
      groundY = projScratch.up
      ;[ux, uz] = headingForward(headingTurns + projScratch.tangentYaw / TWO_PI)
    }
    if (semS < 3 || semS > 95 || Math.abs(semLat) > LIGHT_MAX_LATERAL) continue
    const [sx, sz] = headingForward(s.heading)
    const dot = ux * sx + uz * sz
    const absDot = Math.abs(dot)
    if (absDot < LIGHT_ALIGN_MIN) continue
    let candWantLeft = wantLeft
    let candWantRight = wantRight
    if (hasSpine && roadSpine!.routeWeight > 0.5) {
      const maxS = roadSpine!.s[roadSpine!.length - 1]
      const beforeS = Math.max(0, semS - 25)
      const afterS = Math.min(maxS, semS + 35)
      if (
        afterS - beforeS >= 10 &&
        sampleRoadSpineInto(roadSpine!, beforeS, 0, beforeSpineScratch) &&
        sampleRoadSpineInto(roadSpine!, afterS, 0, afterSpineScratch)
      ) {
        const turnYaw = normalizeAngle(afterSpineScratch.yaw - beforeSpineScratch.yaw)
        if (turnYaw > 0.85) {
          candWantLeft = true
          candWantRight = false
        } else if (turnYaw < -0.85) {
          candWantLeft = false
          candWantRight = true
        }
      }
    }
    semCandidates.push({
      semaphore: s,
      distance: semS,
      lateral: Math.abs(semLat),
      align: absDot,
      forwardAligned: dot >= LIGHT_ALIGN_MIN,
      wantLeft: candWantLeft,
      wantRight: candWantRight,
      approachDir: [ux, uz],
      right,
      forward,
      groundY,
    })
  }
  const semGroup = selectIntersectionLights(semCandidates)
  const toAssistSem = (cand: AssistLightCandidate): AssistSemaphore => ({
    ...cand.semaphore,
    direction: semaphoreDirectionOf(cand.semaphore.kind),
    right: cand.right,
    forward: cand.forward,
    groundY: cand.groundY,
    roadS: cand.distance,
  })
  const aheadSemaphore = semGroup ? toAssistSem(semGroup.primary) : null
  const aheadSemaphores = semGroup ? semGroup.signals.map(toAssistSem) : []

  const result: AssistAnalysis = {
    vehicles,
    leadVehicle,
    leftBlindSpot,
    rightBlindSpot,
    aheadSemaphore,
    aheadSemaphores,
  }
  cachedScene = {
    px,
    py,
    pz,
    headingTurns,
    traffic,
    nearbyPlayers,
    semaphores,
    spineHash: sHash,
    wantLeft,
    wantRight,
    result,
  }
  return result
}

/**
 * Evaluates Forward Collision Warning (FCW) severity using Time-To-Collision (TTC) and closing speed.
 * Returns `'danger'` (L3 red), `'caution'` (L2 amber), or `'none'`.
 */
export function computeFcwLevel(
  egoSpeedMs: number,
  leadSpeedMs: number,
  gapMetres: number,
  playerBraking: boolean,
): FcwLevel {
  if (!Number.isFinite(egoSpeedMs) || !Number.isFinite(gapMetres) || gapMetres <= 0 || egoSpeedMs < 4.2) {
    return 'none'
  }
  const closing = egoSpeedMs - Math.max(0, Number.isFinite(leadSpeedMs) ? leadSpeedMs : 0)
  if (closing <= 1.2) {
    // Even without fast closing, warn if tailgating tightly at highway speed
    if (egoSpeedMs > 16 && gapMetres < 11) return 'caution'
    return 'none'
  }
  const ttc = gapMetres / closing
  if ((!playerBraking && ttc < 2.0) || (gapMetres < 9.5 && closing > 2.5)) {
    return 'danger'
  }
  if (ttc < 3.6 || (gapMetres < 16 && closing > 1.8)) {
    return 'caution'
  }
  return 'none'
}

/**
 * Evaluates Lane Departure Warning (LDW) side when drifting across a lane line at highway speed (>= 55 km/h)
 * without activating the corresponding turn signal and outside junctions/roundabouts.
 */
export function evaluateLdw(
  enabled: boolean,
  egoSpeedMs: number,
  leftBlinker: boolean,
  rightBlinker: boolean,
  hazard: boolean,
  inJunction: boolean,
  laneCenterOffsetM: number | null,
  laneWidthM = 3.75,
): 'left' | 'right' | null {
  if (!enabled || hazard || inJunction || egoSpeedMs < 15.2 || laneCenterOffsetM === null) return null
  if (!Number.isFinite(laneCenterOffsetM) || laneWidthM < 2.6) return null
  const halfLane = laneWidthM * 0.5
  const absOff = Math.abs(laneCenterOffsetM)
  // Trigger only in the encroachment band (34%..66% of lane width off center) so deliberate completed changes clear
  if (absOff < halfLane * 0.68 || absOff > halfLane * 1.25) return null
  if (laneCenterOffsetM < 0 && !leftBlinker) return 'left'
  if (laneCenterOffsetM > 0 && !rightBlinker) return 'right'
  return null
}

/**
 * Returns true when approaching a red signal at speed with short stopping distance and no active braking.
 */
export function evaluateRedLightBrakeHint(
  semaphoreState: number | null | undefined,
  distanceM: number | null | undefined,
  egoSpeedMs: number,
  playerBraking: boolean,
): boolean {
  if (semaphoreState !== 1 || playerBraking || distanceM == null || !Number.isFinite(distanceM)) return false
  return distanceM > 4 && distanceM < 58 && egoSpeedMs > 10.5
}

/**
 * Determines whether the blue 3D navigation guide ribbon should be shown.
 * Suppresses the ribbon in non-road areas (depots/yards, garages, repair shops, rest/fuel/parking areas),
 * when off-route or misaligned with the route, when no navigation route is active, and when reversing.
 */
export function shouldShowNavRibbon(params: {
  hasNavPath: boolean
  isReversing: boolean
  routeWeight: number
  routeEndS: number
  hasRealTiles: boolean
  isOnRealRoad: boolean
  preview?: boolean
}): boolean {
  const { hasNavPath, isReversing, routeWeight, routeEndS, hasRealTiles, isOnRealRoad, preview = false } = params
  if (!hasNavPath || isReversing) return false
  if (preview) return true
  if (hasRealTiles && !isOnRealRoad) return false
  if (routeWeight < 0.55) return false
  if (Number.isFinite(routeEndS) && routeEndS < 2.0) return false
  return true
}

/** Generates reverse-gear curved wheel trajectory polylines (left & right wheel tracks). */
export function reverseTrajectory(steering: number): { left: EgoPoint[]; right: EgoPoint[] } {
  const halfTrack = 1.28
  const curvature = -steering * 0.055
  const left: EgoPoint[] = []
  const right: EgoPoint[] = []
  for (let i = 0; i <= 14; i++) {
    const dist = i * 1.15
    const xCenter = 0.5 * curvature * dist * dist
    const tangent = curvature * dist
    const nx = Math.cos(Math.atan(tangent))
    left.push({ right: xCenter - halfTrack * nx, forward: -3.2 - dist })
    right.push({ right: xCenter + halfTrack * nx, forward: -3.2 - dist })
  }
  return { left, right }
}
