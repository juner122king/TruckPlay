import type { SemaphoreInfo } from './host'

/** Standard through / general signal kind (matches `SEMAPHORE_KIND_STANDARD` in `westplay-shared`). */
export const SEMAPHORE_KIND_STANDARD = 0
/** Protected left-turn signal kind (matches `SEMAPHORE_KIND_LEFT_TURN` in `westplay-shared`). */
export const SEMAPHORE_KIND_LEFT_TURN = 1
/** Protected right-turn signal kind (matches `SEMAPHORE_KIND_RIGHT_TURN` in `westplay-shared`). */
export const SEMAPHORE_KIND_RIGHT_TURN = 2

export type TrafficLightDirection = 'left' | 'straight' | 'right'

/** Maps a bridge `SemaphoreInfo.kind` code to its logical intersection direction slot. */
export function semaphoreDirectionOf(kind?: number): TrafficLightDirection {
  if (kind === SEMAPHORE_KIND_LEFT_TURN) return 'left'
  if (kind === SEMAPHORE_KIND_RIGHT_TURN) return 'right'
  return 'straight'
}

/** Maximum lateral offset (metres) for wide multi-lane US far-side poles. */
export const LIGHT_MAX_LATERAL = 22
/** Minimum `|dot(roadDir, lightDir)|` (~41.4°) to accept a traffic light and reject perpendicular/45° cross-street poles. */
export const LIGHT_ALIGN_MIN = 0.75
/** Tight alignment threshold (~25.8°) separating main lights from angled auxiliary lights on the same pole. */
export const LIGHT_ALIGN_TIGHT = 0.9
/** Depth window (metres) used to cluster lights belonging to the same intersection. */
export const LIGHT_CLUSTER_SPAN = 40
/** Maximum depth (metres) across a single intersection when preferring forward-aligned far-side poles over near-side opposing poles. */
export const LIGHT_INTERSECTION_DEPTH = 85

export interface LightCandidate {
  semaphore: SemaphoreInfo
  distance: number
  lateral: number
  align: number
  forwardAligned: boolean
  wantLeft: boolean
  wantRight?: boolean
  approachDir: [number, number]
}

export interface IntersectionLightSelection<T extends LightCandidate> {
  /** Distinct physical direction signals on the upcoming approach, ordered left -> straight -> right (1..3 items). */
  signals: T[]
  /** Primary signal matching the vehicle's current turn intent, used for braking hints and single-slot fallback. */
  primary: T
}

/** Converts an SCS heading in turns `[0, 1)` (0 = north `-z`, increasing west `-x`) to a unit XZ direction vector. */
export function headingForward(heading: number): [number, number] {
  const rad = heading * 2 * Math.PI
  return [-Math.sin(rad), -Math.cos(rad)]
}

function candidateKindTier(c: LightCandidate): number {
  const dir = semaphoreDirectionOf(c.semaphore.kind)
  if (c.wantLeft) return dir === 'left' ? 0 : dir === 'straight' ? 1 : 2
  if (c.wantRight) return dir === 'right' ? 0 : dir === 'straight' ? 1 : 2
  return dir === 'straight' ? 0 : 1
}

/**
 * Selects the upcoming intersection's approach signal group:
 * - Prefers forward-aligned far-side/approach poles over near-side opposing poles (with fallback for UK `_uk` prefabs).
 * - Anchors on the nearest pole's approach direction so cross-street poles past a turn never compete in the same cluster.
 * - Picks the best candidate per physical direction (`left`, `straight`, `right`) present in the approach cluster,
 *   plus the `primary` signal matching turn intent.
 */
export function selectIntersectionLights<T extends LightCandidate>(
  candidates: readonly T[],
): IntersectionLightSelection<T> | null {
  if (candidates.length === 0) return null

  const forwardCands: T[] = []
  const oppositeCands: T[] = []
  let minFwd = Infinity
  let minOpp = Infinity

  for (const c of candidates) {
    if (c.forwardAligned) {
      forwardCands.push(c)
      if (c.distance < minFwd) minFwd = c.distance
    } else {
      oppositeCands.push(c)
      if (c.distance < minOpp) minOpp = c.distance
    }
  }

  // Prefer forward-aligned lights at the upcoming intersection (standard ATS far-side & EU right-hand traffic),
  // falling back to 180°-opposite poles only when no forward-aligned pole exists at that intersection
  // (e.g., UK left-hand `_uk` prefabs or legacy 180°-rotated custom prefabs).
  const pool = forwardCands.length > 0 && minFwd <= minOpp + LIGHT_INTERSECTION_DEPTH ? forwardCands : oppositeCands
  if (pool.length === 0) return null

  let anchor: T | null = null
  for (const c of pool) {
    if (
      !anchor ||
      c.distance < anchor.distance - 1e-3 ||
      (Math.abs(c.distance - anchor.distance) <= 1e-3 &&
        ((c.align >= LIGHT_ALIGN_TIGHT && anchor.align < LIGHT_ALIGN_TIGHT) ||
          (c.align >= LIGHT_ALIGN_TIGHT === anchor.align >= LIGHT_ALIGN_TIGHT && c.lateral < anchor.lateral)))
    ) {
      anchor = c
    }
  }
  if (!anchor) return null

  const minDist = anchor.distance
  const [ax, az] = anchor.approachDir

  let bestLeft: T | null = null
  let bestLeftAlign = 2
  let bestLeftScore = Infinity

  let bestStraight: T | null = null
  let bestStraightAlign = 2
  let bestStraightScore = Infinity

  let bestRight: T | null = null
  let bestRightAlign = 2
  let bestRightScore = Infinity

  let primary: T | null = null
  let primaryAlign = 2
  let primaryKind = 3
  let primaryScore = Infinity

  for (const c of pool) {
    if (c.distance > minDist + LIGHT_CLUSTER_SPAN) continue
    if (ax * c.approachDir[0] + az * c.approachDir[1] < LIGHT_ALIGN_MIN) continue

    const alignTier = c.align >= LIGHT_ALIGN_TIGHT ? 0 : 1
    const score = c.distance + c.lateral * 0.25
    const dir = semaphoreDirectionOf(c.semaphore.kind)

    if (dir === 'left') {
      if (!bestLeft || alignTier < bestLeftAlign || (alignTier === bestLeftAlign && score < bestLeftScore)) {
        bestLeft = c
        bestLeftAlign = alignTier
        bestLeftScore = score
      }
    } else if (dir === 'right') {
      if (!bestRight || alignTier < bestRightAlign || (alignTier === bestRightAlign && score < bestRightScore)) {
        bestRight = c
        bestRightAlign = alignTier
        bestRightScore = score
      }
    } else {
      if (
        !bestStraight ||
        alignTier < bestStraightAlign ||
        (alignTier === bestStraightAlign && score < bestStraightScore)
      ) {
        bestStraight = c
        bestStraightAlign = alignTier
        bestStraightScore = score
      }
    }

    const kindTier = candidateKindTier(c)
    if (
      !primary ||
      alignTier < primaryAlign ||
      (alignTier === primaryAlign && (kindTier < primaryKind || (kindTier === primaryKind && score < primaryScore)))
    ) {
      primary = c
      primaryAlign = alignTier
      primaryKind = kindTier
      primaryScore = score
    }
  }

  if (!primary) return null

  const signals: T[] = []
  if (bestLeft) signals.push(bestLeft)
  if (bestStraight) signals.push(bestStraight)
  if (bestRight) signals.push(bestRight)

  return { signals, primary }
}

/**
 * Picks the single winning primary signal from intersection candidates.
 */
export function selectBestLightCandidate<T extends LightCandidate>(candidates: readonly T[]): T | null {
  return selectIntersectionLights(candidates)?.primary ?? null
}
