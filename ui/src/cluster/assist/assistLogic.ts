import type { SemaphoreInfo, TrafficVehicle } from '../../shared/host'
import type { NearbyPlayerPoint } from '../state/clusterStore'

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
  /** Relative yaw in radians (0 = aligned with player forward). */
  relYaw: number
  speed: number
  width: number
  height: number
  length: number
  /** 0=car, 1=truck, 2=bus, 3=trailer, 4=police, 5=van */
  kind: number
  braking: boolean
  leftBlinker: boolean
  rightBlinker: boolean
  headlights: boolean
  parked: boolean
  isPlayer: boolean
}

export interface AssistAnalysis {
  vehicles: AssistVehicle[]
  leadVehicle: AssistVehicle | null
  leftBlindSpot: boolean
  rightBlindSpot: boolean
  aheadSemaphore: (SemaphoreInfo & EgoPoint) | null
}

export interface ProjectedPoint {
  x: number
  y: number
  scale: number
}

const TWO_PI = Math.PI * 2
const CAM_BACK = 14.5
const CAM_HEIGHT = 6.8
const CAM_PITCH = 0.24 // looking gently downward onto the road
const COS_PITCH = Math.cos(CAM_PITCH)
const SIN_PITCH = Math.sin(CAM_PITCH)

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
  const depth = forward + CAM_BACK
  if (depth <= 1.2) return false

  const yRel = up - CAM_HEIGHT
  const zCam = depth * COS_PITCH - yRel * SIN_PITCH
  if (zCam <= 0.8) return false

  const yCam = yRel * COS_PITCH + depth * SIN_PITCH
  const scale = (width * 0.62) / zCam
  out.x = width * 0.5 + right * scale
  out.y = height * 0.34 - yCam * scale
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
  pz: number
  headingTurns: number
  traffic: TrafficVehicle[]
  nearbyPlayers: NearbyPlayerPoint[]
  semaphores: SemaphoreInfo[]
  result: AssistAnalysis
} | null = null

/**
 * Merges single-player AI traffic + TruckersMP nearby players into ego-frame vehicles, identifies the ACC lead
 * vehicle, computes left/right blind-spot warnings, and locates the closest ahead traffic signal.
 * Memoized by input coordinates & array references to avoid redundant work across 60fps canvas frames.
 */
export function analyzeAssistScene(
  px: number,
  pz: number,
  headingTurns: number,
  traffic: TrafficVehicle[],
  nearbyPlayers: NearbyPlayerPoint[],
  semaphores: SemaphoreInfo[],
): AssistAnalysis {
  if (
    cachedScene &&
    cachedScene.px === px &&
    cachedScene.pz === pz &&
    cachedScene.headingTurns === headingTurns &&
    cachedScene.traffic === traffic &&
    cachedScene.nearbyPlayers === nearbyPlayers &&
    cachedScene.semaphores === semaphores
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

  const vehicles: AssistVehicle[] = []

  for (let i = 0; i < traffic.length; i++) {
    const v = traffic[i]
    const dx = v.x - px
    const dz = v.z - pz
    const right = dx * rx + dz * rz
    const forward = dx * fx + dz * fz
    if (forward < -22 || forward > 155 || Math.abs(right) > 30) continue
    const relYaw = normalizeAngle((v.heading - headingTurns) * TWO_PI)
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
      braking: (v.flags & 1) !== 0,
      leftBlinker: (v.flags & 2) !== 0,
      rightBlinker: (v.flags & 4) !== 0,
      headlights: (v.flags & 8) !== 0,
      parked: (v.flags & 16) !== 0,
      isPlayer: false,
    })
  }

  for (let i = 0; i < nearbyPlayers.length; i++) {
    const p = nearbyPlayers[i]
    const dx = p.x - px
    const dz = p.z - pz
    const right = dx * rx + dz * rz
    const forward = dx * fx + dz * fz
    if (forward < -22 || forward > 155 || Math.abs(right) > 30) continue
    // Avoid duplicating a vehicle already close to an AI slot (squared distance avoids hypot).
    if (right * right + forward * forward < 2.25) continue
    vehicles.push({
      id: 900_000 + p.id,
      right,
      forward,
      relYaw: normalizeAngle((p.heading - headingTurns) * TWO_PI),
      speed: 0,
      width: 2.55,
      height: 3.9,
      length: 7.2,
      kind: 1,
      braking: false,
      leftBlinker: false,
      rightBlinker: false,
      headlights: true,
      parked: false,
      isPlayer: true,
    })
  }

  // Sort back-to-front (painter's order)
  vehicles.sort((a, b) => b.forward - a.forward)

  let leadVehicle: AssistVehicle | null = null
  let leftBlindSpot = false
  let rightBlindSpot = false

  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]
    const sameDirection = Math.abs(v.relYaw) < Math.PI * 0.45
    if (sameDirection && v.forward > 4 && v.forward < 105 && Math.abs(v.right) < 2.2) {
      if (!leadVehicle || v.forward < leadVehicle.forward) {
        leadVehicle = v
      }
    }
    if (v.forward >= -16 && v.forward <= 7.5 && Math.abs(v.right) >= 1.9 && Math.abs(v.right) <= 6.2) {
      if (v.right < 0) leftBlindSpot = true
      else rightBlindSpot = true
    }
  }

  let aheadSemaphore: (SemaphoreInfo & EgoPoint) | null = null
  for (let i = 0; i < semaphores.length; i++) {
    const s = semaphores[i]
    if (s.state === 4) continue
    const dx = s.x - px
    const dz = s.z - pz
    const right = dx * rx + dz * rz
    const forward = dx * fx + dz * fz
    if (forward < 3 || forward > 95 || Math.abs(right) > 16) continue
    if (!aheadSemaphore || forward < aheadSemaphore.forward) {
      aheadSemaphore = { ...s, right, forward }
    }
  }

  const result: AssistAnalysis = { vehicles, leadVehicle, leftBlindSpot, rightBlindSpot, aheadSemaphore }
  cachedScene = { px, pz, headingTurns, traffic, nearbyPlayers, semaphores, result }
  return result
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
