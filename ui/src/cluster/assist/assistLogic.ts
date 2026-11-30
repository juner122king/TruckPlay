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

/**
 * Converts SCS world coordinates `(wx, wz)` into the player's ego frame (`right`, `forward`).
 * SCS heading is in turns `[0, 1)`: 0 = north (`-z`), increasing counterclockwise (west = `0.25`, `-x`).
 */
export function worldToEgo(
  wx: number,
  wz: number,
  px: number,
  pz: number,
  headingTurns: number,
): EgoPoint {
  const rad = headingTurns * Math.PI * 2
  const fx = -Math.sin(rad)
  const fz = -Math.cos(rad)
  const rx = Math.cos(rad)
  const rz = -Math.sin(rad)
  const dx = wx - px
  const dz = wz - pz
  return {
    right: dx * rx + dz * rz,
    forward: dx * fx + dz * fz,
  }
}

export function normalizeAngle(rad: number): number {
  let a = rad % (Math.PI * 2)
  if (a > Math.PI) a -= Math.PI * 2
  if (a < -Math.PI) a += Math.PI * 2
  return a
}

export interface ProjectedPoint {
  x: number
  y: number
  scale: number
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
  const camBack = 14.5
  const camHeight = 6.8
  const pitch = 0.24 // looking gently downward onto the road
  const depth = forward + camBack
  if (depth <= 1.2) return null

  const cosP = Math.cos(pitch)
  const sinP = Math.sin(pitch)
  const yRel = up - camHeight
  const zCam = depth * cosP - yRel * sinP
  const yCam = yRel * cosP + depth * sinP
  if (zCam <= 0.8) return null

  const focal = width * 0.62
  const scale = focal / zCam
  const cx = width * 0.5
  const horizonY = height * 0.34
  return {
    x: cx + right * scale,
    y: horizonY - yCam * scale,
    scale,
  }
}

/**
 * Merges single-player AI traffic + TruckersMP nearby players into ego-frame vehicles, identifies the ACC lead
 * vehicle, computes left/right blind-spot warnings, and locates the closest ahead traffic signal.
 */
export function analyzeAssistScene(
  px: number,
  pz: number,
  headingTurns: number,
  traffic: TrafficVehicle[],
  nearbyPlayers: NearbyPlayerPoint[],
  semaphores: SemaphoreInfo[],
): AssistAnalysis {
  const vehicles: AssistVehicle[] = []

  for (const v of traffic) {
    const ego = worldToEgo(v.x, v.z, px, pz, headingTurns)
    if (ego.forward < -22 || ego.forward > 155 || Math.abs(ego.right) > 30) continue
    const relYaw = normalizeAngle((v.heading - headingTurns) * Math.PI * 2)
    vehicles.push({
      id: v.id,
      right: ego.right,
      forward: ego.forward,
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

  for (const p of nearbyPlayers) {
    const ego = worldToEgo(p.x, p.z, px, pz, headingTurns)
    if (ego.forward < -22 || ego.forward > 155 || Math.abs(ego.right) > 30) continue
    // Avoid duplicating a vehicle already close to an AI slot
    if (Math.hypot(ego.right, ego.forward) < 1.5) continue
    vehicles.push({
      id: 900_000 + p.id,
      right: ego.right,
      forward: ego.forward,
      relYaw: normalizeAngle((p.heading - headingTurns) * Math.PI * 2),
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

  for (const v of vehicles) {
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
  for (const s of semaphores) {
    if (s.state === 4) continue
    const ego = worldToEgo(s.x, s.z, px, pz, headingTurns)
    if (ego.forward < 3 || ego.forward > 95 || Math.abs(ego.right) > 16) continue
    if (!aheadSemaphore || ego.forward < aheadSemaphore.forward) {
      aheadSemaphore = { ...s, ...ego }
    }
  }

  return { vehicles, leadVehicle, leftBlindSpot, rightBlindSpot, aheadSemaphore }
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
