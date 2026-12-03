/**
 * Turn-by-turn: the host identifies maneuvers from the game's junctions. Displayed countdowns use
 * game-scaled metres (matching the trip pill, game GPS and odometer), while spatial triggers such as
 * lane hysteresis, dynamic junction zoom and consecutive-turn proximity use physical metres from
 * guidanceDistance.ts.
 */

export type TurnKind =
  | 'straight'
  | 'slight-left'
  | 'left'
  | 'sharp-left'
  | 'slight-right'
  | 'right'
  | 'sharp-right'
  | 'u-turn'
  | 'keep-left'
  | 'keep-right'
  | 'exit-left'
  | 'exit-right'
  | 'roundabout'

/** A turn of the route, at the junction entered at its node `node`: how far it turns (degrees, right
 * positive), and a roundabout's exit. */
export interface Maneuver {
  node: number
  turn: TurnKind
  angle: number
  exit: number | null
}

/** What to do next: a turn, an intermediate waypoint stop, or arrive at the final destination. */
export type Step =
  { kind: 'turn'; maneuver: Maneuver } | { kind: 'stop'; node: number; number: number } | { kind: 'arrive' }

export interface Guidance {
  step: Step
  /** How far to it, metres (in the caller's distance frame: game-scaled for card display, physical for camera). */
  distance: number
  /** What comes right after it, when it's that close behind (the game's "…and then"). */
  then: Step | null
}

/** A second step this close behind the first (physical metres when geometry is available) is shown with it. */
export const THEN_WITHIN = 400

const ARRIVE: Step = { kind: 'arrive' }

/**
 * The guidance along a route (`distances`: each node's distance left to the destination; `maneuvers` in
 * route order) for a truck before its node `next`, with `distanceLeft` to go; `null` without a route. A
 * turn stays next until the truck is through its junction (it's "now" while inside).
 *
 * When `gapDistances` / `gapDistanceLeft` are supplied (e.g. physical metres along the route geometry),
 * the `then` ("…and then") proximity check uses them independently of the displayed `distances` frame.
 */
export function guidanceOf(
  distances: readonly number[],
  maneuvers: readonly Maneuver[],
  next: number,
  distanceLeft: number,
  gapDistances: readonly number[] = distances,
  gapDistanceLeft: number = distanceLeft,
  stops: readonly number[] = [],
): Guidance | null {
  if (!Number.isFinite(distanceLeft) || distanceLeft <= 0 || distances.length === 0) return null
  const events: { node: number; priority: number; step: Step }[] = []
  for (const maneuver of maneuvers) {
    if (maneuver.node >= next - 1) {
      events.push({ node: maneuver.node, priority: 0, step: { kind: 'turn', maneuver } })
    }
  }
  for (let i = 0; i < stops.length; i++) {
    const node = stops[i]
    if (node >= next && node < distances.length) {
      events.push({ node, priority: 1, step: { kind: 'stop', node, number: i + 1 } })
    }
  }
  events.sort((a, b) => a.node - b.node || a.priority - b.priority)
  const to = (node: number) => Math.max(0, distanceLeft - (distances[node] ?? 0))
  const [first, second] = events
  if (!first) return { step: ARRIVE, distance: distanceLeft, then: null }
  const distance = to(first.node)
  const afterStep: Step = second ? second.step : ARRIVE
  let gap: number
  if (
    (gapDistances === distances && gapDistanceLeft === distanceLeft) ||
    !Number.isFinite(gapDistanceLeft) ||
    gapDistances.length === 0
  ) {
    const afterDistance = second ? to(second.node) : distanceLeft
    gap = afterDistance - distance
  } else {
    const firstGap = Math.max(0, gapDistanceLeft - (gapDistances[first.node] ?? 0))
    const afterGap = second ? Math.max(0, gapDistanceLeft - (gapDistances[second.node] ?? 0)) : gapDistanceLeft
    gap = afterGap - firstGap
  }
  return {
    step: first.step,
    distance,
    then: gap <= THEN_WITHIN ? afterStep : null,
  }
}

/** Within this, metres, a step is "now". */
export const NOW_WITHIN = 30

/**
 * The guidance along `route` as a line for the log: the turn taken as the next, at which node and that node's own
 * distance left, the node ahead (`next`), the game's distance left (`distanceLeft`), and what's shown.
 */
export function guidanceLine(
  route: { id: number; distances: readonly number[]; maneuvers: readonly Maneuver[] },
  next: number,
  distanceLeft: number,
): string {
  const guidance = guidanceOf(route.distances, route.maneuvers, next, distanceLeft)
  const count = `route ${route.id}: ${route.distances.length} nodes, ${route.maneuvers.length} turns`
  const at = `node ahead ${next}, distance left ${Math.round(distanceLeft)} m (the game's telemetry)`
  if (!guidance) return `${count}; ${at}; no guidance shown`
  const step = guidance.step
  const own = (node: number) => Math.round(route.distances[node] ?? -1)
  const turn =
    step.kind === 'turn'
      ? `${step.maneuver.turn} at node ${step.maneuver.node} (its own distance left ${own(step.maneuver.node)} m)`
      : step.kind === 'stop'
        ? `stop #${step.number} at node ${step.node} (its own distance left ${own(step.node)} m)`
        : 'arriving'
  const shown = guidance.distance < NOW_WITHIN ? 'now' : `${Math.round(guidance.distance)} m`
  return `${count}; ${at}; next: ${turn}; shown: ${shown}`
}
