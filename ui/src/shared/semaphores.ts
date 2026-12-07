import type { SemaphoreInfo } from './host'

/** Protected left-turn signal kind (matches `SEMAPHORE_KIND_LEFT_TURN` in `westplay-shared`). */
export const SEMAPHORE_KIND_LEFT_TURN = 1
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
  approachDir: [number, number]
}

/** Converts an SCS heading in turns `[0, 1)` (0 = north `-z`, increasing west `-x`) to a unit XZ direction vector. */
export function headingForward(heading: number): [number, number] {
  const rad = heading * 2 * Math.PI
  return [-Math.sin(rad), -Math.cos(rad)]
}

/**
 * Picks the winning signal from intersection candidates:
 * - Prefers forward-aligned far-side/approach poles over near-side opposing poles (with fallback for UK `_uk` prefabs).
 * - Anchors on the nearest pole's approach direction so cross-street poles past a turn never compete in the same cluster.
 * - Ranks by tight alignment, `wantLeft` vs `kind` match (`kind === 1` for protected left-turn arrows), and distance.
 */
export function selectBestLightCandidate<T extends LightCandidate>(candidates: readonly T[]): T | null {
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
  let best: T | null = null
  let bestAlignTier = 2
  let bestKindTier = 2
  let bestScore = Infinity

  for (const c of pool) {
    if (c.distance > minDist + LIGHT_CLUSTER_SPAN) continue
    if (ax * c.approachDir[0] + az * c.approachDir[1] < LIGHT_ALIGN_MIN) continue
    const alignTier = c.align >= LIGHT_ALIGN_TIGHT ? 0 : 1
    const isLeftTurn = c.semaphore.kind === SEMAPHORE_KIND_LEFT_TURN
    const kindTier = c.wantLeft ? (isLeftTurn ? 0 : 1) : isLeftTurn ? 1 : 0
    const score = c.distance + c.lateral * 0.25

    if (
      !best ||
      alignTier < bestAlignTier ||
      (alignTier === bestAlignTier && (kindTier < bestKindTier || (kindTier === bestKindTier && score < bestScore)))
    ) {
      best = c
      bestAlignTier = alignTier
      bestKindTier = kindTier
      bestScore = score
    }
  }

  return best
}
