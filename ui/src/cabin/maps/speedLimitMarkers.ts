import maplibregl from 'maplibre-gl'
import { roadSpeed } from '../../shared/format'
import { useLive } from '../state/store'
import { CORRIDOR_MIN_ZOOM, isPointInsideViewport, removeUnusedMarkers, type ViewportSize } from './corridor'
import { pointOnRouteSpan } from './guidanceDistance'
import { toLngLat } from './projection'
import {
  createSpeedLimitBaseline,
  resolveStableSpeedLimit,
  SPEED_LIMIT_MARKER_MAX_M,
  type SpeedLimitBaselineState,
  type SpeedLimitDirection,
  type UpcomingSpeedLimitCandidate,
  upcomingSpeedLimitsFor,
} from './upcomingSpeedLimit'

const MAX_MARKERS = 2

const DOWN_SVG =
  '<svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<path d="M8 2.8v9.4m0 0-3.4-3.4M8 12.2l3.4-3.4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'

const UP_SVG =
  '<svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<path d="M8 13.2V3.8m0 0-3.4 3.4M8 3.8l3.4 3.4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'

export interface SpeedLimitMarkerElements {
  badge: HTMLDivElement
  pin: HTMLDivElement
  dirIcon: HTMLSpanElement
  signBox: HTMLSpanElement
  limitText: HTMLSpanElement
}

export interface SpeedLimitMarkerPool {
  markers: maplibregl.Marker[]
  elements: SpeedLimitMarkerElements[]
}

interface MarkerRenderState {
  connected: boolean
  limit: number
  direction: SpeedLimitDirection
  overspeed: boolean
  american: boolean
  lng: number
  lat: number
}

const poolRenderState = new WeakMap<SpeedLimitMarkerPool, MarkerRenderState[]>()
const poolBaselineState = new WeakMap<SpeedLimitMarkerPool, SpeedLimitBaselineState>()

/** Creates a reusable pool of MapLibre DOM markers for upcoming route speed-limit changes. */
export function createSpeedLimitMarkerPool(): SpeedLimitMarkerPool {
  const markers: maplibregl.Marker[] = []
  const elements: SpeedLimitMarkerElements[] = []

  for (let i = 0; i < MAX_MARKERS; i++) {
    const badge = document.createElement('div')
    badge.className = 'speed-limit-badge'

    const pin = document.createElement('div')
    pin.className = 'speed-limit-pin'

    const dirIcon = document.createElement('span')
    dirIcon.className = 'speed-limit-pin-dir'
    dirIcon.innerHTML = DOWN_SVG

    const signBox = document.createElement('span')
    signBox.className = 'speed-limit-pin-sign'

    const limitText = document.createElement('span')
    limitText.className = 'speed-limit-pin-value'
    signBox.appendChild(limitText)

    pin.appendChild(dirIcon)
    pin.appendChild(signBox)
    badge.appendChild(pin)

    const marker = new maplibregl.Marker({
      element: badge,
      anchor: 'bottom',
      offset: [0, -8],
      pitchAlignment: 'viewport',
      rotationAlignment: 'viewport',
    })

    markers.push(marker)
    elements.push({ badge, pin, dirIcon, signBox, limitText })
  }

  return { markers, elements }
}

const BADGE_DYNAMIC_CLASSES = ['dir-down', 'dir-up', 'overspeed', 'american', 'three-digits'] as const

function setDirectionClass(
  el: HTMLElement,
  direction: SpeedLimitDirection,
  overspeed: boolean,
  american: boolean,
  limit: number,
) {
  // Preserve MapLibre's marker classes (`maplibregl-marker`, `maplibregl-marker-anchor-*`) so positioning and z-index stay intact.
  if (el.classList) {
    el.classList.remove(...BADGE_DYNAMIC_CLASSES)
    el.classList.add('speed-limit-badge', direction === 'down' ? 'dir-down' : 'dir-up')
    if (overspeed) el.classList.add('overspeed')
    if (american) el.classList.add('american')
    if (limit >= 100) el.classList.add('three-digits')
    return
  }
  const cls = [
    'speed-limit-badge',
    direction === 'down' ? 'dir-down' : 'dir-up',
    overspeed ? 'overspeed' : '',
    american ? 'american' : '',
    limit >= 100 ? 'three-digits' : '',
  ]
    .filter(Boolean)
    .join(' ')
  if (el.className !== cls) el.className = cls
}

/**
 * Synchronizes compact speed-limit-change markers directly along the upcoming navigation route when
 * `zoom >= CORRIDOR_MIN_ZOOM` and not in Route Overview.
 */
export function syncSpeedLimitMarkers(
  map: maplibregl.Map,
  pool: SpeedLimitMarkerPool,
  hidden = false,
  viewport?: ViewportSize,
  precomputed?: readonly UpcomingSpeedLimitCandidate[] | null,
) {
  const { telemetry, route, routeNext, mph, game, truckersmpGame } = useLive.getState()
  const zoom = map.getZoom()
  const states = poolRenderState.get(pool) ?? []
  if (!poolRenderState.has(pool)) poolRenderState.set(pool, states)
  let baselineState = poolBaselineState.get(pool)
  if (!baselineState) {
    baselineState = createSpeedLimitBaseline()
    poolBaselineState.set(pool, baselineState)
  }

  const clearFrom = (index: number) => {
    let anyConnected = pool.markers.length > index
    for (let i = index; i < states.length; i++) {
      if (states[i]?.connected) {
        anyConnected = true
        states[i].connected = false
      }
    }
    if (anyConnected) removeUnusedMarkers(pool.markers, index)
  }

  if (hidden || zoom < CORRIDOR_MIN_ZOOM || !telemetry || !route?.speedLimits?.length) {
    if (!telemetry || !route?.speedLimits?.length) {
      resolveStableSpeedLimit(baselineState, null, 0, null, Date.now())
    }
    clearFrom(0)
    return
  }

  const activeTargetLimit = states[0]?.connected ? states[0].limit : null
  const baseline = resolveStableSpeedLimit(
    baselineState,
    route.id,
    roadSpeed(telemetry.navigationSpeedLimit, mph),
    activeTargetLimit,
    Date.now(),
  )

  const candidates =
    precomputed !== undefined && precomputed !== null
      ? precomputed
      : upcomingSpeedLimitsFor(route, routeNext, telemetry, mph, SPEED_LIMIT_MARKER_MAX_M, null, MAX_MARKERS, baseline)

  if (candidates.length === 0) {
    clearFrom(0)
    return
  }

  const american = (game ?? truckersmpGame) === 'ats'
  let used = 0

  for (let i = 0; i < candidates.length && used < MAX_MARKERS; i++) {
    const item = candidates[i]
    const routePoint = pointOnRouteSpan(route, item.change.span, item.change.t)
    const x = routePoint ? routePoint[0] : item.change.x
    const z = routePoint ? routePoint[1] : item.change.z
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue
    const lngLat = toLngLat(x, z)
    if (!isPointInsideViewport(map, lngLat, 50, viewport)) continue

    const marker = pool.markers[used]
    const { badge, dirIcon, limitText } = pool.elements[used]
    const connectedNow = marker.getElement().isConnected
    const prev = states[used]

    if (
      prev &&
      connectedNow &&
      prev.connected &&
      prev.limit === item.limit &&
      prev.direction === item.direction &&
      prev.overspeed === item.overspeed &&
      prev.american === american &&
      Math.abs(prev.lng - lngLat[0]) < 1e-7 &&
      Math.abs(prev.lat - lngLat[1]) < 1e-7
    ) {
      used++
      continue
    }

    if (
      !prev ||
      prev.direction !== item.direction ||
      prev.overspeed !== item.overspeed ||
      prev.american !== american ||
      prev.limit >= 100 !== item.limit >= 100
    ) {
      setDirectionClass(badge, item.direction, item.overspeed, american, item.limit)
    }

    if (!prev || prev.direction !== item.direction) {
      dirIcon.innerHTML = item.direction === 'down' ? DOWN_SVG : UP_SVG
    }

    if (!prev || prev.limit !== item.limit) {
      limitText.textContent = `${item.limit}`
    }

    if (!prev || !connectedNow || Math.abs(prev.lng - lngLat[0]) >= 1e-7 || Math.abs(prev.lat - lngLat[1]) >= 1e-7) {
      marker.setLngLat(lngLat)
    }
    if (!connectedNow) {
      marker.addTo(map)
    }

    states[used] = {
      connected: true,
      limit: item.limit,
      direction: item.direction,
      overspeed: item.overspeed,
      american,
      lng: lngLat[0],
      lat: lngLat[1],
    }
    used++
  }

  clearFrom(used)
}
