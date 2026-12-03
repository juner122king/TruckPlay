import { isInHost, type PlannedRoute, postToHost, type RouteAction, type RouteAnswer } from '../../shared/host'

/**
 * Changes the game's own GPS route (Maps' search): the host passes the request to the game plugin, which
 * gives the game's navigator its new waypoints as the game's map does (crates/plugin/src/navigation.rs), and
 * the game's answer comes back. Outside the host (a browser preview) there is no game: `noAnswer`.
 */

let nextId = 1
const waiting = new Map<number, (answer: RouteAnswer) => void>()

/** Asks the game to change its route: at `node` (a map node's uid, hex) to go there or add a stop. */
export function changeRoute(action: RouteAction, node?: string): Promise<RouteAnswer> {
  if (!isInHost()) return Promise.resolve('noAnswer')
  const id = nextId++
  postToHost({ type: 'route', id, action, node })
  return new Promise((resolve) => waiting.set(id, resolve))
}

/** Replaces the game's ordered waypoints: on a job, the intermediate stops before the locked job destination;
 * off a job, the complete target sequence whose last item is the destination (empty ends the route). */
export function setRouteStops(nodes: readonly string[]): Promise<RouteAnswer> {
  if (!isInHost()) return Promise.resolve('noAnswer')
  const id = nextId++
  postToHost({ type: 'route', id, action: 'setStops', nodes: [...nodes] })
  return new Promise((resolve) => waiting.set(id, resolve))
}

/** The host's `routeAnswer`: settles the request it answers. */
export function receiveRouteAnswer(id: number, answer: RouteAnswer): void {
  waiting.get(id)?.(answer)
  waiting.delete(id)
}

const planning = new Map<number, (routes: PlannedRoute[]) => void>()
const following = new Map<number, (followed: { follows: boolean; answer: string }) => void>()

/**
 * WestPlay's own routes to `node` (a map node's uid, hex; or to `also`, if a route comes to that last) from where
 * the truck is (crates/host planner.rs), to offer before Go, with the request's `id` for following one. None
 * outside the host, or where the map has no road graph (built by an older WestPlay): then Go goes straight to
 * the game.
 */
export function planRoutes(node: string, also?: string): Promise<{ id: number; routes: PlannedRoute[] }> {
  if (!isInHost()) return Promise.resolve({ id: 0, routes: [] })
  const id = nextId++
  postToHost({ type: 'routes', id, node, also })
  return new Promise((resolve) => {
    planning.set(id, (routes) => resolve({ id, routes }))
    // No answer in time (no map, the host busy): none offered.
    setTimeout(() => planning.get(id)?.([]), 8000)
  })
}

/** Hands route `index` of request `id` to the game's GPS: whether the game follows it. */
export function followRoute(id: number, index: number): Promise<{ follows: boolean; answer: string }> {
  if (!isInHost()) return Promise.resolve({ follows: false, answer: 'noAnswer' })
  postToHost({ type: 'follow', id, index })
  return new Promise((resolve) => {
    following.set(id, resolve)
    setTimeout(() => following.get(id)?.({ follows: false, answer: 'noAnswer' }), 30_000)
  })
}

/** The host's `routes`: settles the request it answers. */
export function receiveRoutes(id: number, routes: PlannedRoute[]): void {
  planning.get(id)?.(routes)
  planning.delete(id)
}

/** The host's `followed`: settles the hand-over it answers. */
export function receiveFollowed(id: number, follows: boolean, answer: string): void {
  following.get(id)?.({ follows, answer })
  following.delete(id)
}

const detouring = new Map<number, (seconds: (number | null)[]) => void>()

/** What stopping at each of `nodes` (map node uids, hex) adds to the trip the game's route makes (seconds on
 * the map's ground; `null`: not known). None outside the host. */
export function askDetours(nodes: string[]): Promise<(number | null)[]> {
  if (!isInHost() || nodes.length === 0) return Promise.resolve(nodes.map(() => null))
  const id = nextId++
  postToHost({ type: 'detours', id, nodes })
  return new Promise((resolve) => {
    detouring.set(id, resolve)
    setTimeout(() => detouring.get(id)?.(nodes.map(() => null)), 6000)
  })
}

/** The host's `detours`: settles the request it answers. */
export function receiveDetours(id: number, seconds: (number | null)[]): void {
  detouring.get(id)?.(seconds)
  detouring.delete(id)
}

export interface RoutePreviewResult {
  line: [number, number][]
  length: number
  seconds: number
  gameLength?: number
  gameSeconds?: number
}

const previewing = new Map<number, (result: RoutePreviewResult) => void>()

/**
 * Asks WestPlay's offline road-graph planner (crates/host planner.rs) to preview a chained route through
 * ordered target nodes without modifying the game's active GPS. Returns an empty line outside the host
 * or when no road graph is available.
 */
export function previewRouteStops(
  nodes: readonly string[],
  positions?: readonly [number, number][],
): Promise<RoutePreviewResult> {
  if (!isInHost() || nodes.length === 0) return Promise.resolve({ line: [], length: 0, seconds: 0 })
  const id = nextId++
  postToHost({
    type: 'previewStops',
    id,
    nodes: [...nodes],
    positions: positions ? positions.map(([x, z]) => [x, z]) : undefined,
  })
  return new Promise((resolve) => {
    previewing.set(id, resolve)
    setTimeout(() => {
      if (previewing.has(id)) {
        previewing.delete(id)
        resolve({ line: [], length: 0, seconds: 0 })
      }
    }, 6000)
  })
}

/** The host's `routePreview`: settles the preview request it answers. */
export function receiveRoutePreview(id: number, result: RoutePreviewResult): void {
  previewing.get(id)?.(result)
  previewing.delete(id)
}

const roadDistancing = new Map<number, (distances: ([number, number, number] | [number, number] | null)[]) => void>()

/**
 * Asks WestPlay's offline road-graph planner (crates/host planner.rs) for fastest-path
 * `[gameLengthM, gameSeconds, physLengthM]` tuples from the truck to each target map node UID (hex)
 * in a single batch Dijkstra pass. Returns an empty array outside the host or when no road graph is available.
 */
export function askRoadDistances(
  nodes: readonly string[],
): Promise<([number, number, number] | [number, number] | null)[]> {
  if (!isInHost() || nodes.length === 0) return Promise.resolve([])
  const id = nextId++
  postToHost({ type: 'roadDistances', id, nodes: [...nodes] })
  return new Promise((resolve) => {
    roadDistancing.set(id, resolve)
    setTimeout(() => {
      if (roadDistancing.has(id)) {
        roadDistancing.delete(id)
        resolve([])
      }
    }, 6000)
  })
}

/** The host's `roadDistances`: settles the batch road-distance request it answers. */
export function receiveRoadDistances(
  id: number,
  distances: ([number, number, number] | [number, number] | null)[],
): void {
  roadDistancing.get(id)?.(distances)
  roadDistancing.delete(id)
}
