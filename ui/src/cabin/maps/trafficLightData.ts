import type { SemaphoreInfo, Telemetry } from '../../shared/host'
import {
  headingForward,
  LIGHT_ALIGN_MIN,
  LIGHT_MAX_LATERAL,
  type LightCandidate,
  selectIntersectionLights,
  semaphoreDirectionOf,
  type TrafficLightDirection,
} from '../../shared/semaphores'
import {
  type CorridorRoute,
  FREE_MAX_FORWARD,
  FREE_MIN_LATERAL,
  hasActiveCorridorRoute,
  MAX_ELEVATION_DIFF,
  ROUTE_MAX_FORWARD,
  ROUTE_VERTEX_OVERSHOOT,
  STOP_LINE_BEHIND,
  type UpcomingCorridor,
  upcomingRouteLine,
} from './corridor'

export type TrafficLightRoute = CorridorRoute

export interface NearestTrafficLight {
  semaphore: SemaphoreInfo
  distance: number
}

export interface IntersectionTrafficSignal {
  direction: TrafficLightDirection
  semaphore: SemaphoreInfo
  distance: number
}

export interface UpcomingIntersectionLights {
  /** Distinct physical direction signals on the upcoming approach, ordered left -> straight -> right (1..3 items). */
  signals: IntersectionTrafficSignal[]
  /** Primary signal matching the vehicle's current turn intent (`wantLeft` / `wantRight` / straight). */
  primary: IntersectionTrafficSignal
  /** Representative distance (metres) to the upcoming intersection. */
  distance: number
  /** World `(x, z)` anchor point for placing the unified on-map intersection marker. */
  anchor: [number, number]
}

/**
 * Maps SCS Prism3D traffic semaphore actor state to UI CSS class:
 * In SCS Prism3D:
 * - 0: Yellow / Amber
 * - 1: Red
 * - 2: Red + Amber
 * - 3: Green
 * - 4+: Off / Inactive
 */
export function trafficLightStateClass(state: number): string {
  switch (state) {
    case 3:
      return 'traffic-green'
    case 0:
      return 'traffic-yellow'
    case 1:
      return 'traffic-red'
    case 2:
      return 'traffic-red-amber'
    default:
      return 'traffic-off'
  }
}

/** Free-driving lateral cone slope: rejects close perpendicular poles (<15m) while covering US far-side curb poles at 30..40m stop lines. */
const LIGHT_FREE_CONE_SLOPE = 0.6
/** Extra forward projection past a route turn vertex to catch US far-side traffic lights (metres). */
const LIGHT_TURN_FAR_SIDE_OVERSHOOT = 58
/** Maximum forward search along ego heading when stopped at an intersection entry right before a route turn (metres). */
const LIGHT_APPROACH_MAX_FORWARD = 72

const EGO_TURN_SAMPLE_DELTAS = [16, 28, 40, 55, 70] as const
const SEGMENT_TURN_SAMPLE_DELTAS = [16, 28, 40] as const

/** Unit direction of the route polyline at cumulative distance `targetAlong`. */
function routeDirectionAt(
  line: readonly [number, number][],
  along: readonly number[],
  targetAlong: number,
): [number, number] | null {
  if (line.length < 2) return null
  const clamped = Math.max(along[0], Math.min(along[along.length - 1], targetAlong))
  for (let i = 1; i < line.length; i++) {
    if (along[i] >= clamped || i === line.length - 1) {
      const segLen = along[i] - along[i - 1]
      if (segLen <= 1e-6) continue
      return [(line[i][0] - line[i - 1][0]) / segLen, (line[i][1] - line[i - 1][1]) / segLen]
    }
  }
  return null
}

interface RouteTurnInfo {
  turns: boolean
  left: boolean
  right: boolean
  turnAlong: number
}

/** Inspects the route ahead of `atAlong` across multiple lookahead distances for turns (> ~35°) and left/right turns. */
function routeTurnInfo(
  line: readonly [number, number][],
  along: readonly number[],
  atAlong: number,
  ux: number,
  uz: number,
  deltas: readonly number[] = EGO_TURN_SAMPLE_DELTAS,
): RouteTurnInfo {
  const totalAlong = along[along.length - 1]
  if (totalAlong - atAlong < 8) {
    return { turns: false, left: false, right: false, turnAlong: totalAlong }
  }
  let turns = false
  let left = false
  let right = false
  let turnAlong: number | null = null

  for (const delta of deltas) {
    const sample = Math.min(totalAlong, atAlong + delta)
    const dir = routeDirectionAt(line, along, sample)
    if (dir) {
      const dot = ux * dir[0] + uz * dir[1]
      const cross = ux * dir[1] - uz * dir[0]
      if (dot < 0.82) {
        turns = true
        if (turnAlong === null) turnAlong = sample
      }
      if (dot < 0.5 && cross < -0.5) {
        left = true
        if (turnAlong === null) turnAlong = sample
        break
      }
      if (dot < 0.5 && cross > 0.5) {
        right = true
        if (turnAlong === null) turnAlong = sample
        break
      }
    }
    if (sample >= totalAlong) break
  }

  return { turns, left, right, turnAlong: turnAlong ?? atAlong }
}

function finalizeIntersectionLights(candidates: readonly LightCandidate[]): UpcomingIntersectionLights | null {
  const selected = selectIntersectionLights(candidates)
  if (!selected) return null

  const signals: IntersectionTrafficSignal[] = selected.signals.map((c) => ({
    direction: semaphoreDirectionOf(c.semaphore.kind),
    semaphore: c.semaphore,
    distance: c.distance,
  }))
  const primary: IntersectionTrafficSignal = {
    direction: semaphoreDirectionOf(selected.primary.semaphore.kind),
    semaphore: selected.primary.semaphore,
    distance: selected.primary.distance,
  }

  let sumX = 0
  let sumZ = 0
  for (const entry of signals) {
    sumX += entry.semaphore.x
    sumZ += entry.semaphore.z
  }
  const count = signals.length

  return {
    signals,
    primary,
    distance: primary.distance,
    anchor: [sumX / count, sumZ / count],
  }
}

/**
 * Finds all distinct directional traffic lights controlling the vehicle's upcoming intersection approach:
 * - Filters out perpendicular/angled cross-street poles by comparing `semaphore.heading` to the approach direction.
 * - Prefers forward-aligned poles over near-side opposing poles (critical for asymmetric ATS T-junctions),
 *   with automatic fallback to 180°-opposite poles for UK left-hand prefabs.
 * - Groups distinct physical directions (`left`, `straight`, `right`) present on the approach while also
 *   identifying `primary` via route turn intent (or blinkers when free-driving).
 * - Projects across route turn vertices and stop-line ego approach rays to capture US far-side poles when turning.
 */
export function upcomingTrafficLightsAhead(
  semaphores: readonly SemaphoreInfo[],
  telemetry: Telemetry | null,
  route: TrafficLightRoute | null = null,
  routeNext = 0,
  precomputedUpcoming?: UpcomingCorridor | null,
): UpcomingIntersectionLights | null {
  if (!telemetry || semaphores.length === 0) return null
  const { x: tx, z: tz, heading } = telemetry
  if (!Number.isFinite(tx) || !Number.isFinite(tz) || !Number.isFinite(heading)) return null

  const [fx, fz] = headingForward(heading)
  const candidates: LightCandidate[] = []

  if (hasActiveCorridorRoute(telemetry, route)) {
    const upcoming =
      precomputedUpcoming !== undefined
        ? precomputedUpcoming
        : upcomingRouteLine(route, routeNext, [tx, tz], [fx, fz], ROUTE_MAX_FORWARD)
    if (!upcoming) return null
    const { line, along } = upcoming

    const egoTurn = routeTurnInfo(line, along, 0, fx, fz, EGO_TURN_SAMPLE_DELTAS)
    const initDir = routeDirectionAt(line, along, Math.min(along[along.length - 1], 4))
    const egoOnApproach = Boolean(initDir && fx * initDir[0] + fz * initDir[1] >= 0.65)

    for (const s of semaphores) {
      if (s.state > 3) continue
      if (!Number.isFinite(s.x) || !Number.isFinite(s.z) || !Number.isFinite(s.heading)) continue
      if (Number.isFinite(telemetry.y) && Number.isFinite(s.y) && Math.abs(s.y - telemetry.y) > MAX_ELEVATION_DIFF) {
        continue
      }

      const [sx, sz] = headingForward(s.heading)
      const dxTruck = s.x - tx
      const dzTruck = s.z - tz
      const forwardFromTruck = dxTruck * fx + dzTruck * fz

      let bestCand: LightCandidate | null = null

      // Capture far-side approach poles straight ahead of the truck nose when stopped inside a prefab turn entry.
      if (egoTurn.turns && egoOnApproach) {
        const dotEgo = fx * sx + fz * sz
        if (
          dotEgo >= LIGHT_ALIGN_MIN &&
          forwardFromTruck >= -STOP_LINE_BEHIND &&
          forwardFromTruck <= LIGHT_APPROACH_MAX_FORWARD
        ) {
          const lateralEgo = Math.abs(dxTruck * -fz + dzTruck * fx)
          if (lateralEgo <= LIGHT_MAX_LATERAL) {
            bestCand = {
              semaphore: s,
              distance: Math.min(Math.max(0, forwardFromTruck), Math.max(0, egoTurn.turnAlong - 8)),
              lateral: lateralEgo,
              align: dotEgo,
              forwardAligned: true,
              wantLeft: egoTurn.left,
              wantRight: egoTurn.right,
              approachDir: [fx, fz],
            }
          }
        }
      }

      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]
        const b = line[i]
        const segLen = along[i] - along[i - 1]
        if (segLen <= 1e-6) continue

        const ux = (b[0] - a[0]) / segLen
        const uz = (b[1] - a[1]) / segLen
        const dot = ux * sx + uz * sz
        const absDot = Math.abs(dot)
        if (absDot < LIGHT_ALIGN_MIN) continue

        const forwardAligned = dot >= LIGHT_ALIGN_MIN
        const proj = (s.x - a[0]) * ux + (s.z - a[1]) * uz
        const minProj = i === 1 ? -STOP_LINE_BEHIND : 0

        let overshoot = 0
        if (proj < minProj) {
          overshoot = minProj - proj
        } else if (proj > segLen) {
          overshoot = proj - segLen
        }

        let maxOvershoot = ROUTE_VERTEX_OVERSHOOT
        let isFarSideTurnExt = false
        let pastTurn: RouteTurnInfo | null = null
        if (proj > segLen && forwardAligned) {
          pastTurn = routeTurnInfo(line, along, along[i], ux, uz, EGO_TURN_SAMPLE_DELTAS)
          if (pastTurn.turns) {
            maxOvershoot = LIGHT_TURN_FAR_SIDE_OVERSHOOT
            isFarSideTurnExt = true
          }
        }
        if (overshoot > maxOvershoot) continue

        const clamped = Math.max(minProj, Math.min(segLen, proj))
        const lateral = isFarSideTurnExt
          ? Math.abs((s.x - a[0]) * -uz + (s.z - a[1]) * ux)
          : Math.hypot(s.x - (a[0] + ux * clamped), s.z - (a[1] + uz * clamped))
        if (lateral > LIGHT_MAX_LATERAL) continue

        const routeDist = along[i - 1] + clamped
        if (routeDist < -STOP_LINE_BEHIND || routeDist > ROUTE_MAX_FORWARD) continue
        if (routeDist < 25 && forwardFromTruck < -STOP_LINE_BEHIND) continue

        const turnInfo = isFarSideTurnExt
          ? pastTurn!
          : routeTurnInfo(line, along, routeDist, ux, uz, SEGMENT_TURN_SAMPLE_DELTAS)
        const cand: LightCandidate = {
          semaphore: s,
          distance: routeDist,
          lateral,
          align: absDot,
          forwardAligned,
          wantLeft: turnInfo.left,
          wantRight: turnInfo.right,
          approachDir: [ux, uz],
        }

        if (
          !bestCand ||
          (cand.forwardAligned && !bestCand.forwardAligned) ||
          (cand.forwardAligned === bestCand.forwardAligned &&
            (cand.distance < bestCand.distance - 5 ||
              (Math.abs(cand.distance - bestCand.distance) <= 5 &&
                (cand.lateral < bestCand.lateral - 1.5 ||
                  (Math.abs(cand.lateral - bestCand.lateral) <= 1.5 && cand.distance < bestCand.distance)))))
        ) {
          bestCand = cand
        }
      }

      if (bestCand) {
        candidates.push(bestCand)
      }
    }

    return finalizeIntersectionLights(candidates)
  }

  const wantLeft = Boolean(telemetry.leftBlinker && !telemetry.rightBlinker)
  const wantRight = Boolean(telemetry.rightBlinker && !telemetry.leftBlinker)

  for (const s of semaphores) {
    if (s.state > 3) continue
    if (!Number.isFinite(s.x) || !Number.isFinite(s.z) || !Number.isFinite(s.heading)) continue
    if (Number.isFinite(telemetry.y) && Number.isFinite(s.y) && Math.abs(s.y - telemetry.y) > MAX_ELEVATION_DIFF) {
      continue
    }

    const dx = s.x - tx
    const dz = s.z - tz
    const forward = dx * fx + dz * fz
    if (forward < -STOP_LINE_BEHIND || forward > FREE_MAX_FORWARD) continue

    const lateral = Math.abs(dx * -fz + dz * fx)
    const maxLateral = Math.min(
      LIGHT_MAX_LATERAL,
      Math.max(FREE_MIN_LATERAL, Math.max(0, forward) * LIGHT_FREE_CONE_SLOPE),
    )
    if (lateral > maxLateral) continue

    const [sx, sz] = headingForward(s.heading)
    const dot = fx * sx + fz * sz
    const absDot = Math.abs(dot)
    if (absDot < LIGHT_ALIGN_MIN) continue

    candidates.push({
      semaphore: s,
      distance: forward,
      lateral,
      align: absDot,
      forwardAligned: dot >= LIGHT_ALIGN_MIN,
      wantLeft,
      wantRight,
      approachDir: [fx, fz],
    })
  }

  return finalizeIntersectionLights(candidates)
}

/** Finds the single primary upcoming traffic light controlling the vehicle's current approach. */
export function nearestTrafficLightAhead(
  semaphores: readonly SemaphoreInfo[],
  telemetry: Telemetry | null,
  route: TrafficLightRoute | null = null,
  routeNext = 0,
  precomputedUpcoming?: UpcomingCorridor | null,
): NearestTrafficLight | null {
  const group = upcomingTrafficLightsAhead(semaphores, telemetry, route, routeNext, precomputedUpcoming)
  return group ? { semaphore: group.primary.semaphore, distance: group.primary.distance } : null
}
