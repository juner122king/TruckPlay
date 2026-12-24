import maplibregl from 'maplibre-gl'
import { roadSpeed } from '../../shared/format'
import { useLive } from '../state/store'
import { CORRIDOR_MIN_ZOOM, isPointInsideViewport, removeUnusedMarkers, type ViewportSize } from './corridor'
import { toLngLat } from './projection'
import {
  ensureSpeedCameras,
  getLoadedSpeedCameras,
  loadSpeedCameras,
  type NearestSpeedCamera,
  nearestSpeedCameraAhead,
  type SpeedCamera,
  useSpeedCameras,
} from './speedCameraData'

export {
  ensureSpeedCameras,
  getLoadedSpeedCameras,
  loadSpeedCameras,
  type NearestSpeedCamera,
  nearestSpeedCameraAhead,
  type SpeedCamera,
  useSpeedCameras,
}

const MAX_MARKERS = 1

const CAMERA_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M4.5 9.5A2 2 0 0 1 6.5 7.5h7a2 2 0 0 1 2 2v1.2l3.3-2a.8.8 0 0 1 1.2.7v5.2a.8.8 0 0 1-1.2.7l-3.3-2v1.2a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-5Z" fill="currentColor"/>' +
  '<circle cx="10" cy="12" r="2.1" fill="#181b20"/>' +
  '<path d="M10 17.5v3M7 20.5h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
  '</svg>'

export interface SpeedCameraElements {
  badge: HTMLDivElement
  pin: HTMLDivElement
  limitBox: HTMLDivElement
  limitText: HTMLSpanElement
}

export interface SpeedCameraPool {
  markers: maplibregl.Marker[]
  elements: SpeedCameraElements[]
}

/** Creates a reusable pool of MapLibre DOM markers for fixed speed cameras. */
export function createSpeedCameraPool(): SpeedCameraPool {
  const markers: maplibregl.Marker[] = []
  const elements: SpeedCameraElements[] = []

  for (let i = 0; i < MAX_MARKERS; i++) {
    const badge = document.createElement('div')
    badge.className = 'speed-camera-badge'

    const pin = document.createElement('div')
    pin.className = 'speed-camera-pin'

    const icon = document.createElement('div')
    icon.className = 'speed-camera-icon'
    icon.innerHTML = CAMERA_SVG

    const limitBox = document.createElement('div')
    limitBox.className = 'speed-camera-limit-box'

    const limitText = document.createElement('span')
    limitText.className = 'speed-camera-limit'
    limitBox.appendChild(limitText)

    pin.appendChild(icon)
    pin.appendChild(limitBox)
    badge.appendChild(pin)

    const marker = new maplibregl.Marker({
      element: badge,
      anchor: 'bottom',
      offset: [0, -8],
      pitchAlignment: 'viewport',
      rotationAlignment: 'viewport',
    })

    markers.push(marker)
    elements.push({ badge, pin, limitBox, limitText })
  }

  return { markers, elements }
}

interface SpeedCameraRenderState {
  connected: boolean
  limit: number
  overspeed: boolean
  lng: number
  lat: number
}

const cameraPoolRenderState = new WeakMap<SpeedCameraPool, SpeedCameraRenderState>()

/**
 * Synchronizes speed camera markers on the map using the same display rules as traffic lights:
 * displays only the single nearest speed camera ahead in the driving corridor when `zoom >= 13.5` and not hidden.
 */
export function syncSpeedCameras(
  map: maplibregl.Map,
  pool: SpeedCameraPool,
  cameras: readonly SpeedCamera[],
  hidden = false,
  precomputed?: NearestSpeedCamera | null,
  viewport?: ViewportSize,
) {
  const { telemetry, route, routeNext, mph } = useLive.getState()
  const zoom = map.getZoom()

  const clearPool = () => {
    const prev = cameraPoolRenderState.get(pool)
    if (prev && !prev.connected && pool.markers.length <= 1) return
    removeUnusedMarkers(pool.markers, 0)
    if (prev) prev.connected = false
  }

  if (hidden || zoom < CORRIDOR_MIN_ZOOM || cameras.length === 0 || !telemetry) {
    clearPool()
    return
  }

  const nearest =
    precomputed !== undefined ? precomputed : nearestSpeedCameraAhead(cameras, telemetry, route, routeNext)
  if (!nearest) {
    clearPool()
    return
  }

  const c = nearest.camera
  if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) {
    clearPool()
    return
  }

  const lngLat = toLngLat(c.x, c.z)
  if (!isPointInsideViewport(map, lngLat, 50, viewport)) {
    clearPool()
    return
  }

  const { badge, limitBox, limitText } = pool.elements[0]
  const marker = pool.markers[0]

  const limit = roadSpeed(telemetry.navigationSpeedLimit, mph)
  const speed = roadSpeed(telemetry.speed, mph)
  const overspeed = limit > 0 && speed > limit

  let prev = cameraPoolRenderState.get(pool)
  const connectedNow = marker.getElement().isConnected
  if (
    prev &&
    connectedNow &&
    prev.connected &&
    prev.limit === limit &&
    prev.overspeed === overspeed &&
    Math.abs(prev.lng - lngLat[0]) < 1e-7 &&
    Math.abs(prev.lat - lngLat[1]) < 1e-7
  ) {
    if (pool.markers.length > 1) removeUnusedMarkers(pool.markers, 1)
    return
  }

  if (!prev || prev.overspeed !== overspeed || prev.limit <= 0 !== limit <= 0) {
    if (badge.classList) {
      badge.classList.toggle('overspeed', overspeed)
      badge.classList.toggle('no-limit', limit <= 0)
    } else {
      badge.className = `speed-camera-badge${overspeed ? ' overspeed' : ''}${limit <= 0 ? ' no-limit' : ''}`
    }
  }

  if (!prev || prev.limit !== limit) {
    if (limit > 0) {
      limitBox.style.display = 'flex'
      limitText.textContent = `${limit}`
    } else {
      limitBox.style.display = 'none'
      limitText.textContent = ''
    }
  }

  if (!prev || !connectedNow || Math.abs(prev.lng - lngLat[0]) >= 1e-7 || Math.abs(prev.lat - lngLat[1]) >= 1e-7) {
    marker.setLngLat(lngLat)
  }
  if (!connectedNow) {
    marker.addTo(map)
  }

  if (!prev) {
    prev = { connected: true, limit, overspeed, lng: lngLat[0], lat: lngLat[1] }
    cameraPoolRenderState.set(pool, prev)
  } else {
    prev.connected = true
    prev.limit = limit
    prev.overspeed = overspeed
    prev.lng = lngLat[0]
    prev.lat = lngLat[1]
  }

  if (pool.markers.length > 1) {
    removeUnusedMarkers(pool.markers, 1)
  }
}
