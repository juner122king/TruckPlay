import { formatTripDistance, roadSpeed } from '../../shared/format'
import type { SpeedLimitChange, Telemetry } from '../../shared/host'
import { gameGuidanceDistancesOf, guidanceDistancesOf } from './guidanceDistance'
import type { Maneuver } from './guidance'
import type { Point, RouteNode } from './route'

/** Speed-adaptive TTC lookahead (14s), clamped between 350 m and 550 m in physical metres. */
export const SPEED_LIMIT_MIN_LOOKAHEAD_M = 350
export const SPEED_LIMIT_MAX_LOOKAHEAD_M = 550
export const SPEED_LIMIT_TTC_SECONDS = 14
/** Extra exit hysteresis (m) so a previously shown alert does not flicker at the lookahead boundary. */
export const SPEED_LIMIT_EXIT_HYSTERESIS_M = 70
/** Slightly longer horizon (m) for drawing compact route markers on the live map. */
export const SPEED_LIMIT_MARKER_MAX_M = 650
export const SPEED_LIMIT_PASSED_M = -5
export const SPEED_LIMIT_URGENT_M = 180

export type SpeedLimitDirection = 'down' | 'up'

export interface SpeedLimitRoute {
  nodes: readonly RouteNode[]
  distances: readonly number[]
  paths: ReadonlyMap<number, Point[]>
  shifts: ReadonlyMap<number, number>
  maneuvers: readonly Maneuver[]
  speedLimits?: readonly SpeedLimitChange[]
}

export interface UpcomingSpeedLimitCandidate {
  key: string
  change: SpeedLimitChange
  limit: number
  direction: SpeedLimitDirection
  physicalDistance: number
  gameDistance: number
  overspeed: boolean
  urgent: boolean
}

export interface SpeedLimitSnapshot {
  key: string
  limit: number
  direction: SpeedLimitDirection
  distanceText: string
  overspeed: boolean
  urgent: boolean
}

/** Validates and sorts host-provided `speedLimits` tuples into typed objects. */
export function validSpeedLimits(value: unknown, nodeCount: number): SpeedLimitChange[] {
  if (!Array.isArray(value) || nodeCount < 2) return []
  const out: SpeedLimitChange[] = []
  for (const item of value) {
    if (!Array.isArray(item) || item.length < 7) continue
    const [span, t, x, z, limitMps, nativeValue, nativeMph] = item
    if (
      !Number.isInteger(span) ||
      span < 0 ||
      span >= nodeCount - 1 ||
      typeof t !== 'number' ||
      !Number.isFinite(t) ||
      t < 0 ||
      t > 1 ||
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof z !== 'number' ||
      !Number.isFinite(z) ||
      typeof limitMps !== 'number' ||
      !Number.isFinite(limitMps) ||
      limitMps <= 0 ||
      typeof nativeValue !== 'number' ||
      !Number.isFinite(nativeValue) ||
      nativeValue <= 0 ||
      typeof nativeMph !== 'boolean'
    ) {
      continue
    }
    out.push({ span, t, x, z, limitMps, nativeValue: Math.round(nativeValue), nativeMph })
  }
  out.sort((a, b) => a.span - b.span || a.t - b.t)
  return out
}

function interpRemaining(distances: readonly number[], span: number, t: number): number | null {
  const start = distances[span]
  const end = distances[span + 1]
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  return start * (1 - t) + end * t
}

export function changeKey(change: SpeedLimitChange, displayLimit: number): string {
  return `${change.span}:${Math.round(change.t * 1000)}:${displayLimit}`
}

function lookaheadMetres(speedMps: number): number {
  const raw = Math.abs(speedMps) * SPEED_LIMIT_TTC_SECONDS
  return Math.min(SPEED_LIMIT_MAX_LOOKAHEAD_M, Math.max(SPEED_LIMIT_MIN_LOOKAHEAD_M, raw))
}

/**
 * Returns upcoming speed-limit transitions (both drops and increases) ahead of the truck along the active route
 * that genuinely differ from `telemetry.navigationSpeedLimit` (preventing false alerts on unit/rule differences).
 */
export function upcomingSpeedLimitsFor(
  route: SpeedLimitRoute | null,
  routeNext: number,
  telemetry: Pick<
    Telemetry,
    'x' | 'z' | 'heading' | 'speed' | 'navigationDistance' | 'navigationSpeedLimit' | 'localScale'
  > | null,
  mph: boolean,
  maxDistanceM = SPEED_LIMIT_MARKER_MAX_M,
  previousKey: string | null = null,
  maxCount = 2,
): UpcomingSpeedLimitCandidate[] {
  const changes = route?.speedLimits
  if (!route || !telemetry || !changes || changes.length === 0) return []
  if (!Number.isFinite(telemetry.navigationDistance) || telemetry.navigationDistance <= 0) return []

  const currentLimit = roadSpeed(telemetry.navigationSpeedLimit, mph)
  // Deduplicate cleanly against telemetry: only alert when we have a known legal speed baseline.
  if (currentLimit <= 0) return []

  const phys = guidanceDistancesOf({ route, routeNext, telemetry })
  const game = gameGuidanceDistancesOf({ route, routeNext, telemetry })
  if (!phys || !game) return []

  const currentSpeed = roadSpeed(telemetry.speed, mph)
  const minSpan = Math.max(0, routeNext - 1)
  const out: UpcomingSpeedLimitCandidate[] = []

  for (const change of changes) {
    if (change.span < minSpan) continue
    const physRem = interpRemaining(phys.distances, change.span, change.t)
    const gameRem = interpRemaining(game.distances, change.span, change.t)
    if (physRem === null || gameRem === null) continue

    const physicalDistance = phys.distanceLeft - physRem
    const gameDistance = Math.max(0, game.distanceLeft - gameRem)
    if (physicalDistance < SPEED_LIMIT_PASSED_M) continue

    const targetLimit = mph === change.nativeMph ? change.nativeValue : roadSpeed(change.limitMps, mph)
    if (targetLimit <= 0 || Math.abs(targetLimit - currentLimit) <= 1) continue

    const key = changeKey(change, targetLimit)
    const limitWindow = key === previousKey ? maxDistanceM + SPEED_LIMIT_EXIT_HYSTERESIS_M : maxDistanceM
    if (physicalDistance > limitWindow) continue

    const direction: SpeedLimitDirection = targetLimit < currentLimit ? 'down' : 'up'
    const overspeed = direction === 'down' && currentSpeed > targetLimit
    const urgent = overspeed && physicalDistance <= SPEED_LIMIT_URGENT_M

    out.push({
      key,
      change,
      limit: targetLimit,
      direction,
      physicalDistance,
      gameDistance,
      overspeed,
      urgent,
    })
    if (out.length >= maxCount) break
  }

  return out
}

/** Selects and quantizes the single nearest upcoming speed-limit transition for the top-left HUD pill. */
export function upcomingSpeedLimitFor(
  route: SpeedLimitRoute | null,
  routeNext: number,
  telemetry: Pick<
    Telemetry,
    'x' | 'z' | 'heading' | 'speed' | 'navigationDistance' | 'navigationSpeedLimit' | 'localScale'
  > | null,
  decimal: string,
  mph: boolean,
  previousKey: string | null = null,
): SpeedLimitSnapshot | null {
  if (!telemetry) return null
  const windowM = lookaheadMetres(telemetry.speed)
  const [nearest] = upcomingSpeedLimitsFor(route, routeNext, telemetry, mph, windowM, previousKey, 1)
  if (!nearest) return null

  return {
    key: nearest.key,
    limit: nearest.limit,
    direction: nearest.direction,
    distanceText: nearest.gameDistance >= 15 ? formatTripDistance(nearest.gameDistance, decimal, mph) : '',
    overspeed: nearest.overspeed,
    urgent: nearest.urgent,
  }
}
