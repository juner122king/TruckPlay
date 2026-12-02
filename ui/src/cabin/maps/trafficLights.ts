import maplibregl from 'maplibre-gl'
import type { SemaphoreInfo, Telemetry } from '../../shared/host'
import { useLive } from '../state/store'
import {
  CORRIDOR_MIN_ZOOM,
  type CorridorRoute,
  FREE_MAX_FORWARD,
  FREE_MIN_LATERAL,
  hasActiveCorridorRoute,
  isPointInsideViewport,
  MAX_ELEVATION_DIFF,
  removeUnusedMarkers,
  ROUTE_MAX_FORWARD,
  ROUTE_VERTEX_OVERSHOOT,
  STOP_LINE_BEHIND,
  type UpcomingCorridor,
  upcomingRouteLine,
  type ViewportSize,
} from './corridor'
import { toLngLat } from './projection'

const MAX_MARKERS = 1

interface TrafficLightRenderState {
  connected: boolean
  stateClass: string
  urgent: boolean
  noTimer: boolean
  seconds: number
  hasProgress: boolean
  ratioText: string
  lng: number
  lat: number
}

const poolRenderState = new WeakMap<TrafficLightPool, TrafficLightRenderState>()

export type TrafficLightRoute = CorridorRoute

export interface TrafficLightElements {
  badge: HTMLDivElement
  pin?: HTMLDivElement
  timerBox: HTMLDivElement
  timer: HTMLSpanElement
  housing: HTMLDivElement
  progress?: HTMLSpanElement
}

export interface TrafficLightPool {
  markers: maplibregl.Marker[]
  elements: TrafficLightElements[]
}

/**
 * Creates a reusable pool of MapLibre DOM markers for traffic lights and countdown timers.
 */
export function createTrafficLightPool(): TrafficLightPool {
  const markers: maplibregl.Marker[] = []
  const elements: TrafficLightElements[] = []

  for (let i = 0; i < MAX_MARKERS; i++) {
    const badge = document.createElement('div')
    badge.className = 'traffic-light-badge'

    // Inner visual pin wrapper: MapLibre owns transform on the outer `badge` root element.
    const pin = document.createElement('div')
    pin.className = 'traffic-light-pin'

    // Left: slim 3-lamp vertical traffic light core (red, yellow, green)
    const housing = document.createElement('div')
    housing.className = 'traffic-light-housing'

    const lampRed = document.createElement('span')
    lampRed.className = 'traffic-lamp lamp-red'

    const lampYellow = document.createElement('span')
    lampYellow.className = 'traffic-lamp lamp-yellow'

    const lampGreen = document.createElement('span')
    lampGreen.className = 'traffic-lamp lamp-green'

    housing.appendChild(lampRed)
    housing.appendChild(lampYellow)
    housing.appendChild(lampGreen)

    // Right: integrated countdown readout
    const timerBox = document.createElement('div')
    timerBox.className = 'traffic-light-timer-box'

    const timer = document.createElement('span')
    timer.className = 'traffic-light-timer'
    timerBox.appendChild(timer)

    // Bottom: thin phase progress indicator
    const progress = document.createElement('span')
    progress.className = 'traffic-light-progress'

    pin.appendChild(housing)
    pin.appendChild(timerBox)
    pin.appendChild(progress)
    badge.appendChild(pin)

    const marker = new maplibregl.Marker({
      element: badge,
      anchor: 'bottom',
      offset: [0, -8],
      pitchAlignment: 'viewport',
      rotationAlignment: 'viewport',
    })

    markers.push(marker)
    elements.push({ badge, pin, timerBox, timer, housing, progress })
  }

  return { markers, elements }
}

const BADGE_DYNAMIC_CLASSES = [
  'traffic-green',
  'traffic-yellow',
  'traffic-red',
  'traffic-red-amber',
  'traffic-off',
  'urgent',
  'no-timer',
] as const

function updateBadgeClasses(badge: HTMLElement, stateClass: string, urgent: boolean, noTimer: boolean) {
  // Preserve MapLibre's marker classes (`maplibregl-marker`, `maplibregl-marker-anchor-*`) so positioning and z-index stay intact.
  if (badge.classList) {
    badge.classList.remove(...BADGE_DYNAMIC_CLASSES)
    badge.classList.add('traffic-light-badge', stateClass)
    if (urgent) badge.classList.add('urgent')
    if (noTimer) badge.classList.add('no-timer')
    return
  }
  badge.className = `traffic-light-badge ${stateClass}${urgent ? ' urgent' : ''}${noTimer ? ' no-timer' : ''}`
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

/**
 * Synchronizes traffic light markers on the map with the latest telemetry and game semaphores.
 * Strictly adheres to in-cabin navigation standards: displays only the single nearest traffic light
 * ahead in the vehicle's travel corridor at any given time.
 */
export function syncTrafficLights(
  map: maplibregl.Map,
  pool: TrafficLightPool,
  hidden = false,
  precomputed?: NearestTrafficLight | null,
  viewport?: ViewportSize,
) {
  const { semaphores, telemetry, route, routeNext } = useLive.getState()
  const zoom = map.getZoom()

  const clearPool = () => {
    const prev = poolRenderState.get(pool)
    if (prev && !prev.connected && pool.markers.length <= 1) return
    removeUnusedMarkers(pool.markers, 0)
    if (prev) prev.connected = false
  }

  if (hidden || zoom < CORRIDOR_MIN_ZOOM || semaphores.length === 0 || !telemetry) {
    clearPool()
    return
  }

  // Find the single upcoming traffic light ahead on the active route (or current driving corridor when free-driving)
  const nearest =
    precomputed !== undefined ? precomputed : nearestTrafficLightAhead(semaphores, telemetry, route, routeNext)
  if (!nearest) {
    clearPool()
    return
  }

  const s = nearest.semaphore
  if (!Number.isFinite(s.x) || !Number.isFinite(s.z)) {
    clearPool()
    return
  }

  const lngLat = toLngLat(s.x, s.z)
  if (!isPointInsideViewport(map, lngLat, 50, viewport)) {
    clearPool()
    return
  }

  const { badge, timerBox, timer, progress } = pool.elements[0]
  const marker = pool.markers[0]

  const stateClass = trafficLightStateClass(s.state)
  const seconds = Math.max(0, Math.ceil(s.countdown))
  const urgent = seconds > 0 && seconds <= 3
  const noTimer = seconds <= 0
  const hasProgress = seconds > 0 && Number.isFinite(s.duration) && s.duration > 0
  const ratioText = hasProgress ? Math.max(0, Math.min(1, s.countdown / s.duration)).toFixed(3) : '0.000'

  let prev = poolRenderState.get(pool)
  const connectedNow = marker.getElement().isConnected
  if (
    prev &&
    connectedNow &&
    prev.connected &&
    prev.stateClass === stateClass &&
    prev.urgent === urgent &&
    prev.noTimer === noTimer &&
    prev.seconds === seconds &&
    prev.hasProgress === hasProgress &&
    prev.ratioText === ratioText &&
    Math.abs(prev.lng - lngLat[0]) < 1e-7 &&
    Math.abs(prev.lat - lngLat[1]) < 1e-7
  ) {
    if (pool.markers.length > 1) removeUnusedMarkers(pool.markers, 1)
    return
  }

  if (!prev || prev.stateClass !== stateClass || prev.urgent !== urgent || prev.noTimer !== noTimer) {
    updateBadgeClasses(badge, stateClass, urgent, noTimer)
  }
  if (!prev || prev.seconds !== seconds || prev.noTimer !== noTimer) {
    if (seconds > 0) {
      timerBox.style.display = 'flex'
      timer.textContent = `${seconds}`
    } else {
      timerBox.style.display = 'none'
      timer.textContent = ''
    }
  }

  if (!prev || prev.hasProgress !== hasProgress || prev.ratioText !== ratioText) {
    badge.style?.setProperty?.('--signal-progress', ratioText)
    if (progress) {
      progress.style.display = hasProgress ? 'block' : 'none'
      progress.style.transform = `scaleX(${ratioText})`
    }
  }

  if (!prev || !connectedNow || Math.abs(prev.lng - lngLat[0]) >= 1e-7 || Math.abs(prev.lat - lngLat[1]) >= 1e-7) {
    marker.setLngLat(lngLat)
  }
  if (!connectedNow) {
    marker.addTo(map)
  }

  if (!prev) {
    prev = {
      connected: true,
      stateClass,
      urgent,
      noTimer,
      seconds,
      hasProgress,
      ratioText,
      lng: lngLat[0],
      lat: lngLat[1],
    }
    poolRenderState.set(pool, prev)
  } else {
    prev.connected = true
    prev.stateClass = stateClass
    prev.urgent = urgent
    prev.noTimer = noTimer
    prev.seconds = seconds
    prev.hasProgress = hasProgress
    prev.ratioText = ratioText
    prev.lng = lngLat[0]
    prev.lat = lngLat[1]
  }

  if (pool.markers.length > 1) {
    removeUnusedMarkers(pool.markers, 1)
  }
}

export interface NearestTrafficLight {
  semaphore: SemaphoreInfo
  distance: number
}

/** Protected left-turn signal kind (matches `SEMAPHORE_KIND_LEFT_TURN` in `westplay-shared`). */
const SEMAPHORE_KIND_LEFT_TURN = 1
/** Maximum lateral offset (metres) for wide multi-lane US far-side poles. */
const LIGHT_MAX_LATERAL = 22
/** Free-driving lateral cone slope for traffic lights: stays tight (8m) near 15m and opens to cover US far-side curb poles at 40..63m. */
const LIGHT_FREE_CONE_SLOPE = 0.35
/** Extra forward projection past a route turn vertex to catch US far-side traffic lights (metres). */
const LIGHT_TURN_FAR_SIDE_OVERSHOOT = 42
/** Minimum `|dot(roadDir, lightDir)|` (~41.4°) to accept a traffic light and reject perpendicular/45° cross-street poles. */
const LIGHT_ALIGN_MIN = 0.75
/** Tight alignment threshold (~25.8°) separating main lights from angled auxiliary lights on the same pole. */
const LIGHT_ALIGN_TIGHT = 0.9
/** Depth window (metres) used to cluster lights belonging to the same intersection. */
const LIGHT_CLUSTER_SPAN = 40
/** Maximum depth (metres) across a single intersection when preferring forward-aligned far-side poles over near-side opposing poles. */
const LIGHT_INTERSECTION_DEPTH = 65

interface LightCandidate {
  semaphore: SemaphoreInfo
  distance: number
  lateral: number
  align: number
  forwardAligned: boolean
  wantLeft: boolean
}

function headingForward(heading: number): [number, number] {
  const rad = heading * 2 * Math.PI
  return [-Math.sin(rad), -Math.cos(rad)]
}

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

/** Checks whether the upcoming route turns left from `approachDir` shortly past `atAlong`. */
function isLeftTurnAhead(
  line: readonly [number, number][],
  along: readonly number[],
  atAlong: number,
  ux: number,
  uz: number,
): boolean {
  const totalAlong = along[along.length - 1]
  if (totalAlong - atAlong < 10) return false
  const exitDir = routeDirectionAt(line, along, Math.min(totalAlong, atAlong + 40))
  if (!exitDir) return false
  const dot = ux * exitDir[0] + uz * exitDir[1]
  const cross = ux * exitDir[1] - uz * exitDir[0]
  // In Prism3D XZ plane (north = -z, west = -x): turning left has negative cross product.
  return dot < 0.5 && cross < -0.5
}

/** Checks whether the upcoming route bends sharply (> ~35°) within 30m past `vertexAlong`. */
function routeTurnsPastVertex(
  line: readonly [number, number][],
  along: readonly number[],
  vertexAlong: number,
  ux: number,
  uz: number,
): boolean {
  const totalAlong = along[along.length - 1]
  if (totalAlong - vertexAlong < 8) return false
  const aheadDir = routeDirectionAt(line, along, Math.min(totalAlong, vertexAlong + 28))
  if (!aheadDir) return false
  return ux * aheadDir[0] + uz * aheadDir[1] < 0.82
}

function selectBestLightCandidate(candidates: readonly LightCandidate[]): NearestTrafficLight | null {
  if (candidates.length === 0) return null

  const forwardCands: LightCandidate[] = []
  const oppositeCands: LightCandidate[] = []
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

  const minDist = pool === forwardCands ? minFwd : minOpp
  let best: LightCandidate | null = null
  let bestAlignTier = 2
  let bestKindTier = 2
  let bestScore = Infinity

  for (const c of pool) {
    if (c.distance > minDist + LIGHT_CLUSTER_SPAN) continue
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

  return best ? { semaphore: best.semaphore, distance: best.distance } : null
}

/**
 * Finds the single upcoming traffic light controlling the vehicle's current approach:
 * - Filters out perpendicular/angled cross-street poles by comparing `semaphore.heading` to the approach direction.
 * - Prefers forward-aligned poles over near-side opposing poles (critical for asymmetric ATS T-junctions),
 *   with automatic fallback to 180°-opposite poles for UK left-hand prefabs.
 * - Separates protected left-turn arrow signals (`kind === 1`) from through signals (`kind === 0`) using route
 *   turn intent (or left blinker when free-driving).
 * - Projects across route turn vertices to capture US far-side poles when turning at T-junctions.
 */
export function nearestTrafficLightAhead(
  semaphores: readonly SemaphoreInfo[],
  telemetry: Telemetry | null,
  route: TrafficLightRoute | null = null,
  routeNext = 0,
  precomputedUpcoming?: UpcomingCorridor | null,
): NearestTrafficLight | null {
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
        if (proj > segLen && forwardAligned && routeTurnsPastVertex(line, along, along[i], ux, uz)) {
          maxOvershoot = LIGHT_TURN_FAR_SIDE_OVERSHOOT
          isFarSideTurnExt = true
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

        const wantLeft = isLeftTurnAhead(line, along, routeDist, ux, uz)
        const cand: LightCandidate = {
          semaphore: s,
          distance: routeDist,
          lateral,
          align: absDot,
          forwardAligned,
          wantLeft,
        }

        if (
          !bestCand ||
          (cand.forwardAligned && !bestCand.forwardAligned) ||
          (cand.forwardAligned === bestCand.forwardAligned &&
            (cand.lateral < bestCand.lateral - 1.5 ||
              (Math.abs(cand.lateral - bestCand.lateral) <= 1.5 && cand.distance < bestCand.distance)))
        ) {
          bestCand = cand
        }
      }

      if (bestCand) {
        candidates.push(bestCand)
      }
    }

    return selectBestLightCandidate(candidates)
  }

  const wantLeft = Boolean(telemetry.leftBlinker && !telemetry.rightBlinker)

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
    })
  }

  return selectBestLightCandidate(candidates)
}
