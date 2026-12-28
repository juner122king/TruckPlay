import maplibregl from 'maplibre-gl'
import type { TrafficLightDirection } from '../../shared/semaphores'
import { useLive } from '../state/store'
import { CORRIDOR_MIN_ZOOM, isPointInsideViewport, removeUnusedMarkers, type ViewportSize } from './corridor'
import { toLngLat } from './projection'
import {
  type IntersectionTrafficSignal,
  type NearestTrafficLight,
  nearestTrafficLightAhead,
  type TrafficLightRoute,
  trafficLightStateClass,
  type UpcomingIntersectionLights,
  upcomingTrafficLightsAhead,
} from './trafficLightData'

export {
  type IntersectionTrafficSignal,
  type NearestTrafficLight,
  nearestTrafficLightAhead,
  type TrafficLightRoute,
  trafficLightStateClass,
  type UpcomingIntersectionLights,
  upcomingTrafficLightsAhead,
}

const MAX_MARKERS = 1
const MAX_CELLS = 3
const SVG_NS = 'http://www.w3.org/2000/svg'

const DIR_ARROW_PATH: Record<TrafficLightDirection, string> = {
  left: 'M11 13.5V7.5a2 2 0 0 0-2-2H4.2M6.8 2.8 3.6 5.5l3.2 2.7',
  straight: 'M8 13.5V3.4M4.8 6.4 8 3l3.2 3.4',
  right: 'M5 13.5V7.5a2 2 0 0 1 2-2h4.8M9.2 2.8l3.2 2.7-3.2 2.7',
}

interface CellRenderState {
  direction: TrafficLightDirection
  showDirection: boolean
  stateClass: string
  urgent: boolean
  seconds: number
}

interface TrafficLightRenderState {
  connected: boolean
  multi: boolean
  anyUrgent: boolean
  primaryStateClass: string
  cellsKey: string
  lng: number
  lat: number
}

const poolRenderState = new WeakMap<TrafficLightPool, TrafficLightRenderState>()

export interface TrafficLightCellElements {
  root: HTMLDivElement
  housing: HTMLDivElement
  meta: HTMLDivElement
  dirBox: HTMLSpanElement
  dirPath: SVGPathElement
  timer: HTMLSpanElement
}

export interface TrafficLightElements {
  badge: HTMLDivElement
  pin: HTMLDivElement
  cells: TrafficLightCellElements[]
}

export interface TrafficLightPool {
  markers: maplibregl.Marker[]
  elements: TrafficLightElements[]
}

function createDirectionCell(): TrafficLightCellElements {
  const root = document.createElement('div')
  root.className = 'traffic-light-cell'
  root.style.display = 'none'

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

  const meta = document.createElement('div')
  meta.className = 'traffic-light-meta'

  const dirBox = document.createElement('span')
  dirBox.className = 'traffic-light-dir'
  dirBox.setAttribute('aria-hidden', 'true')

  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'traffic-dir-svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  const dirPath = document.createElementNS(SVG_NS, 'path')
  dirPath.setAttribute('d', DIR_ARROW_PATH.straight)
  dirPath.setAttribute('fill', 'none')
  dirPath.setAttribute('stroke', 'currentColor')
  dirPath.setAttribute('stroke-width', '2.1')
  dirPath.setAttribute('stroke-linecap', 'round')
  dirPath.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(dirPath)
  dirBox.appendChild(svg)

  const timer = document.createElement('span')
  timer.className = 'traffic-light-timer'

  meta.appendChild(dirBox)
  meta.appendChild(timer)

  root.appendChild(housing)
  root.appendChild(meta)

  return { root, housing, meta, dirBox, dirPath, timer }
}

/**
 * Creates a reusable pool of MapLibre DOM markers for intersection traffic lights.
 * Each marker holds 3 reusable direction cells (`left`, `straight`, `right`) to avoid per-frame DOM creation.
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

    const cells: TrafficLightCellElements[] = []
    for (let c = 0; c < MAX_CELLS; c++) {
      const cell = createDirectionCell()
      cells.push(cell)
      pin.appendChild(cell.root)
    }

    badge.appendChild(pin)

    const marker = new maplibregl.Marker({
      element: badge,
      anchor: 'bottom',
      offset: [0, -8],
      pitchAlignment: 'viewport',
      rotationAlignment: 'viewport',
    })

    markers.push(marker)
    elements.push({ badge, pin, cells })
  }

  return { markers, elements }
}

const BADGE_DYNAMIC_CLASSES = [
  'traffic-green',
  'traffic-yellow',
  'traffic-red',
  'traffic-red-amber',
  'traffic-off',
  'is-multi',
  'urgent',
  'no-timer',
] as const

const CELL_DYNAMIC_CLASSES = [
  'traffic-green',
  'traffic-yellow',
  'traffic-red',
  'traffic-red-amber',
  'traffic-off',
  'dir-left',
  'dir-straight',
  'dir-right',
  'has-dir',
  'urgent',
  'no-timer',
] as const

function updateBadgeClasses(
  badge: HTMLElement,
  primaryStateClass: string,
  multi: boolean,
  anyUrgent: boolean,
  noTimer: boolean,
) {
  // Preserve MapLibre's marker classes (`maplibregl-marker`, `maplibregl-marker-anchor-*`) so positioning and z-index stay intact.
  if (badge.classList) {
    badge.classList.remove(...BADGE_DYNAMIC_CLASSES)
    badge.classList.add('traffic-light-badge')
    if (!multi) badge.classList.add(primaryStateClass)
    if (multi) badge.classList.add('is-multi')
    if (anyUrgent) badge.classList.add('urgent')
    if (!multi && noTimer) badge.classList.add('no-timer')
    return
  }
  const parts = ['traffic-light-badge']
  if (!multi) parts.push(primaryStateClass)
  if (multi) parts.push('is-multi')
  if (anyUrgent) parts.push('urgent')
  if (!multi && noTimer) parts.push('no-timer')
  badge.className = parts.join(' ')
}

function updateCell(cell: TrafficLightCellElements, state: CellRenderState) {
  const noTimer = state.seconds <= 0
  cell.root.style.display = 'inline-flex'
  if (cell.root.classList) {
    cell.root.classList.remove(...CELL_DYNAMIC_CLASSES)
    cell.root.classList.add('traffic-light-cell', state.stateClass, `dir-${state.direction}`)
    if (state.showDirection) cell.root.classList.add('has-dir')
    if (state.urgent) cell.root.classList.add('urgent')
    if (noTimer) cell.root.classList.add('no-timer')
  } else {
    cell.root.className = `traffic-light-cell ${state.stateClass} dir-${state.direction}${state.showDirection ? ' has-dir' : ''}${state.urgent ? ' urgent' : ''}${noTimer ? ' no-timer' : ''}`
  }

  cell.dirBox.style.display = state.showDirection ? 'inline-flex' : 'none'
  if (state.showDirection) {
    cell.dirPath.setAttribute?.('d', DIR_ARROW_PATH[state.direction])
  }

  if (!noTimer) {
    cell.timer.style.display = 'block'
    cell.timer.textContent = `${state.seconds}`
  } else {
    cell.timer.style.display = 'none'
    cell.timer.textContent = ''
  }

  cell.meta.style.display = state.showDirection || !noTimer ? 'flex' : 'none'
}

/**
 * Synchronizes the upcoming intersection's multi-direction traffic light marker on the map.
 * Displays 1 unified marker at the upcoming intersection with 1..3 side-by-side 3-lamp cells
 * (`left`, `straight`, `right`) matching the physical phases present on the approach.
 */
export function syncTrafficLights(
  map: maplibregl.Map,
  pool: TrafficLightPool,
  hidden = false,
  precomputed?: UpcomingIntersectionLights | null,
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

  const group =
    precomputed !== undefined ? precomputed : upcomingTrafficLightsAhead(semaphores, telemetry, route, routeNext)
  if (!group) {
    clearPool()
    return
  }

  const [anchorX, anchorZ] = group.anchor
  if (!Number.isFinite(anchorX) || !Number.isFinite(anchorZ)) {
    clearPool()
    return
  }

  const active = group.signals
    .filter((entry) => trafficLightStateClass(entry.semaphore.state) !== 'traffic-off')
    .slice(0, MAX_CELLS)
  if (active.length === 0) {
    clearPool()
    return
  }

  const lngLat = toLngLat(anchorX, anchorZ)
  if (!isPointInsideViewport(map, lngLat, 60, viewport)) {
    clearPool()
    return
  }

  const multi = active.length > 1
  const cellStates: CellRenderState[] = active.map((entry) => {
    const stateClass = trafficLightStateClass(entry.semaphore.state)
    const seconds = Math.max(0, Math.ceil(entry.semaphore.countdown))
    return {
      direction: entry.direction,
      showDirection: multi || entry.direction !== 'straight',
      stateClass,
      urgent: seconds > 0 && seconds <= 3,
      seconds,
    }
  })

  const anyUrgent = cellStates.some((c) => c.urgent)
  const primaryStateClass = cellStates[0].stateClass
  const singleNoTimer = !multi && cellStates[0].seconds <= 0
  const cellsKey = cellStates
    .map((c) => `${c.direction}:${c.showDirection ? 1 : 0}:${c.stateClass}:${c.seconds}:${c.urgent ? 1 : 0}`)
    .join('|')

  const { badge, cells } = pool.elements[0]
  const marker = pool.markers[0]

  let prev = poolRenderState.get(pool)
  const connectedNow = marker.getElement().isConnected
  if (
    prev &&
    connectedNow &&
    prev.connected &&
    prev.cellsKey === cellsKey &&
    prev.multi === multi &&
    prev.anyUrgent === anyUrgent &&
    prev.primaryStateClass === primaryStateClass &&
    Math.abs(prev.lng - lngLat[0]) < 1e-7 &&
    Math.abs(prev.lat - lngLat[1]) < 1e-7
  ) {
    if (pool.markers.length > 1) removeUnusedMarkers(pool.markers, 1)
    return
  }

  if (!prev || prev.cellsKey !== cellsKey || prev.multi !== multi || prev.anyUrgent !== anyUrgent) {
    updateBadgeClasses(badge, primaryStateClass, multi, anyUrgent, singleNoTimer)
    for (let i = 0; i < cells.length; i++) {
      if (i < cellStates.length) {
        updateCell(cells[i], cellStates[i])
      } else {
        cells[i].root.style.display = 'none'
      }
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
      multi,
      anyUrgent,
      primaryStateClass,
      cellsKey,
      lng: lngLat[0],
      lat: lngLat[1],
    }
    poolRenderState.set(pool, prev)
  } else {
    prev.connected = true
    prev.multi = multi
    prev.anyUrgent = anyUrgent
    prev.primaryStateClass = primaryStateClass
    prev.cellsKey = cellsKey
    prev.lng = lngLat[0]
    prev.lat = lngLat[1]
  }

  if (pool.markers.length > 1) {
    removeUnusedMarkers(pool.markers, 1)
  }
}
