import { idleDisposal } from '../../shared/idleResources'
import maplibregl, { type GeoJSONSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-csp-worker.js?url'
import { displayClock, LEAST_PACE, LITE_PACE, mapFrameDue } from './frameCap'
import { create as createStore } from 'zustand'
import { formatTripDistance } from '../../shared/format'
import { postToHost, type Telemetry } from '../../shared/host'
import type { Appearance } from '../state/appearance'
import { recordRenderedFrame } from '../state/frameMeter'
import { type LiveState, useCabin, useLive } from '../state/store'
import { textScale } from '../state/textSize'
import {
  AUTO_RECENTRE_MS,
  BASE_FOLLOW_PITCH,
  bearingOf,
  blendPadding,
  blendPose,
  type CameraPadding,
  type CameraPose,
  clampZoomOffset,
  damp,
  dampBearing,
  type DynamicCameraSettings,
  DynamicZoomController,
  easeInOut,
  FOLLOW_DELAY_MS,
  glideDurationFor,
  type MapCameraMode,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  navigationCameraFor,
  navSpeedZoom,
  navZoomOffsetFor,
  nextCameraMode,
  type RoadContext,
  samePadding,
  samePose,
  type TruckSample,
  truckAt,
  type ViewportMetrics,
  visualCenterPadding,
  zoomForSpeed,
  zoomOffsetFor,
} from './camera'
import {
  effectiveNavigationDistance,
  gameGuidanceDistancesOf,
  guidanceDistancesOf,
  physicalGuidanceFor,
} from './guidanceDistance'
import { buildingFilter, type Canopy, canopiesOver } from './buildings'
import { type LabelBox, placeLabels, prioritizeRouteLabels, singleLineLabel } from './labels'
import { ensurePlaces, getLoadedPlaces } from './places'
import { languageOf, stringsFor } from '../state/strings'
import {
  CITY_LABEL_OVERVIEW_SIZE,
  CITY_LABEL_SIZE,
  NO_ENTRY_ICON,
  ROUTE_ARROW_ICON,
  cityLabelIconName,
  drawCityLabel,
  drawNoEntry,
  drawPlaceIcon,
  drawRouteArrow,
  measureCityLabel,
  parseCityLabelIcon,
  parsePlaceIcon,
} from './placeIcons'
import { PlaceIconCache } from './placeIconCache'
import { type BuildingMeshes, buildingMeshes } from './buildingMeshes'
import { type RaisedRoads, raisedRoads } from './raisedRoads'
import {
  createSpeedCameraPool,
  ensureSpeedCameras,
  getLoadedSpeedCameras,
  syncSpeedCameras,
  type SpeedCameraPool,
} from './speedCameras'
import { createTrafficLightPool, syncTrafficLights, type TrafficLightPool } from './trafficLights'
import { createSpeedLimitMarkerPool, type SpeedLimitMarkerPool, syncSpeedLimitMarkers } from './speedLimitMarkers'
import { corridorMatchesFor } from './navigationSnapshot'
import { cameraBounds, type MapData } from './mapData'
import { loadView, type SavedView, saveView } from './mapView'
import { indexPlacesByNode, rawTargetsOf, resolveTargetPlaceMeta } from './routeTargets'
import {
  createOverviewSession,
  type EndpointPillPlacement,
  layoutEndpointPills,
  resolveOverviewEndpointLabels,
  routeBounds,
  sampleRoutePoints,
} from './routeOverview'
import { fromLngLat, labelRange, metresBetween, pixelsPerMetre, toLngLat } from './projection'
import {
  approachLine,
  cutRaised,
  headLine,
  heightOnSpan,
  type Heights,
  type Point,
  routeAhead,
  type Progress,
  progressOf,
  type RaisedLine,
  restLine,
  routeHeights,
  routeSpans,
  snapToRoute,
  type Spans,
} from './route'
import {
  BUILDING_FLAT_LAYER,
  BUILDING_LAYER,
  BUILDING_RISE_ZOOMS,
  CITY_LABEL_MAX_ZOOM,
  CITY_LABELS_SOURCE,
  DEFAULT_NAMED_PLACE_FILTER,
  DEFAULT_PLACE_FILTER,
  MAP_SOURCE,
  SURFACE_SOURCE,
  mapStyle,
  OFFERED_SOURCE,
  OVERVIEW_PLACE_FILTER,
  OVERVIEW_PLACE_ICON_PADDING,
  OVERVIEW_PREVIEW_SOURCE,
  OVERVIEW_SIGN_FAR_ICON_PADDING,
  OVERVIEW_SIGN_ICON_PADDING,
  PLACE_ICON_PADDING,
  PLAYERS_SOURCE,
  paintFor,
  placeImagesFor,
  ROUTE_HEAD_SOURCE,
  ROUTE_SOURCE,
  SIGN_FAR_ICON_PADDING,
  SIGN_FAR_LAYER,
  SIGN_ICON_PADDING,
  SIGN_NEAR_LAYER,
  TRAFFIC_SOURCE,
} from './style'
import { corridorOf, type TrafficStretch, trafficAlong } from './traffic'
import { setMapView, setRouteAhead, useTruckersMp } from './truckersmp'
import { type Area, type OtherPlayer, trackAt } from './truckersmpFeed'
import { addSeaProtocol } from './seaTiles'

/**
 * The one live map of the page. It's made once and moved between the screens that show it (the
 * Dashboard's map tile, the Maps app), so opening either is instant: no new WebGL context, no parsing
 * the map again, and the camera carries on where it was.
 *
 * It follows the truck. In the Maps app the player can also move it (holding the interaction key): drag
 * to pan, right-drag to turn, the wheel or the zoom buttons to zoom. Moving it leaves the truck behind
 * (browsing) until the recentre button, or a while without touching it, glides it back; zooming while
 * following only brings the following camera closer or further.
 */

// MapLibre's worker as its own file: the copy inlined in its main bundle never starts once Vite has
// pre-bundled it.
maplibregl.setWorkerUrl(workerUrl)

/** The driving view's tilt, degrees. */
const PITCH = BASE_FOLLOW_PITCH
/** The truck sits this far down the map (share of its height above it), leaving the road ahead in view. */
const PUCK_FROM_TOP = 0.66
/** How quickly the map turns after the truck (ms): slow enough to feel calm, quick enough to keep up. */
const BEARING_TAU_MS = 450
/** How smoothly the camera shifts horizontally/vertically as HUD overlays appear or resize, ms. */
const PADDING_TAU_MS = 280
/** Double-tap window on the recenter button to also reset manual zoom offset, ms. */
const RECENTRE_DOUBLE_TAP_MS = 450
/** Minimum manual zoom offset magnitude treated as an active user zoom override. */
const CUSTOM_ZOOM_THRESHOLD = 0.05
const SAMPLES_KEPT = 8
/** Single-line localized-first city label sizing and spacing (px), plus overview declutter parameters. */
const LABEL_SIZE = CITY_LABEL_SIZE
const LABEL_GAP = 28
const LABEL_MAX = 18
const OVERVIEW_LABEL_SIZE = CITY_LABEL_OVERVIEW_SIZE
const OVERVIEW_LABEL_GAP = 34
const OVERVIEW_LABEL_MAX = 16
const MAX_CITY_LABEL_ICONS = 120
/** World-metre corridor around the active route whose cities are prioritized in Overview mode. */
const OVERVIEW_ROUTE_CORRIDOR_METRES = 5_000
/** Screen radius (px) within which a base-map city label duplicating an endpoint pill is suppressed. */
const OVERVIEW_ENDPOINT_DEDUP_PX = 120
const OVERVIEW_HIDDEN_LAYERS = ['no-entry', 'players'] as const
const OVERVIEW_PLACE_LAYERS = ['places', 'places-badges'] as const
const OVERVIEW_SIGN_LAYERS = [
  [SIGN_FAR_LAYER, SIGN_FAR_ICON_PADDING, OVERVIEW_SIGN_FAR_ICON_PADDING],
  [SIGN_NEAR_LAYER, SIGN_ICON_PADDING, OVERVIEW_SIGN_ICON_PADDING],
] as const
/** Opacity for icon-only POI badges in Overview mode so they stay legible yet quiet behind the route. */
const OVERVIEW_PLACE_BADGE_OPACITY = 0.45
/** How much the player's text size scales the map's names (state/textSize.ts). */
const nameScale = () => textScale(useCabin.getState().textSize)
/** How long the text size stays put before the map's names follow it, ms. */
const TEXT_SIZE_SETTLE_MS = 350
/** Stops the map following the text size (the map's own, let go of when this module is replaced in
 * development: the store outlives it). */
let stopTextSize: (() => void) | undefined
/** Releases window-level gesture listeners when the map is disposed or replaced. */
let stopInteractions: (() => void) | undefined
/** Zoom levels per wheel notch (120 units). */
const WHEEL_ZOOM = 0.5
const MIN_ZOOM = MIN_CAMERA_ZOOM
const MAX_ZOOM = MAX_CAMERA_ZOOM
/** How far the truck moves along the route before the route's head is drawn again from it, metres. */
const ROUTE_HEAD_STEP = 1.0
/** Spatial grid cell size (world metres) used to index city labels for O(1) viewport queries. */
const LABEL_CELL_METRES = 20_000

type Mode = 'follow' | 'browse' | 'return'

interface EndpointAnchor {
  marker: maplibregl.Marker
  element: HTMLDivElement
  textEl: HTMLSpanElement
  shown: boolean
  placement: EndpointPillPlacement
  text: string
  city: string | null
  lngLat: [number, number] | null
}

function createEndpointAnchor(kind: 'origin' | 'destination' | 'stop'): EndpointAnchor {
  const element = document.createElement('div')
  element.className = `map-endpoint-pill is-${kind}`
  const dot = document.createElement('span')
  dot.className = 'map-endpoint-dot'
  dot.setAttribute('aria-hidden', 'true')
  const textEl = document.createElement('span')
  textEl.className = 'map-endpoint-text'
  element.append(dot, textEl)
  const marker = new maplibregl.Marker({
    element,
    pitchAlignment: 'viewport',
    rotationAlignment: 'viewport',
  })
  return { marker, element, textEl, shown: false, placement: 'hidden', text: '', city: null, lngLat: null }
}

interface LiveMap {
  data: MapData
  map: maplibregl.Map
  /** The map's own container, moved into whichever screen shows it. */
  element: HTMLDivElement
  puck: maplibregl.Marker
  puckCompass: HTMLDivElement
  puckCompassLast: { truckBearing: number; mapBearing: number } | null
  puckCompassLang: string
  /** The roads at their real heights, on a map with them, and how high over the map the puck is drawn, m. */
  raised: RaisedRoads | null
  /** The buildings in their real shapes, on a map with them. */
  meshes: BuildingMeshes | null
  puckHeight: number
  /** The end of the route. */
  destination: maplibregl.Marker
  /** Map-canvas address anchors for origin and destination, mounted only during active route overview. */
  originAnchor: EndpointAnchor
  destAnchor: EndpointAnchor
  /** Map-canvas callout pill for the next upcoming waypoint during active navigation. */
  nextStopAnchor: EndpointAnchor
  nextStopResolveKey: string
  nextStopTitle: string | null
  endpointResolveKey: string
  endpointResolved: {
    origin: { text: string; city: string | null } | null
    destination: { text: string; city: string | null } | null
  }
  overviewRouteSample: { key: string; points: Point[] } | null
  stops: { key: string; stateKey: string; nodes: number[]; markers: maplibregl.Marker[] }
  /** The route drawn (`route`, as the store has it), as spans, with the span the rest of it is drawn after
   * and where its head was last drawn from (`null`: not drawn yet). */
  routeShown: {
    route: LiveState['route']
    spans: Spans
    restAfter: number | null
    headFrom: Point | null
    headAt?: number
    /** How high its points are drawn, as of which of `raised`'s tiles, and its stretches over the flat map. */
    heights: Heights
    heightsFor: number | null
    restRaised: RaisedLine[]
    headRaised: RaisedLine[]
  } | null
  /** Where the truck is along the route this frame (`null`: no route). */
  progress: Progress | null
  /** The canopies the truck is under, left out of the raised buildings (their ids, joined), and when they
   * were last looked for. */
  canopies: { hidden: string; at: number; lastX: number; lastZ: number; tilesDirty: boolean }
  /** Cached DOM overlay rectangles in overview mode so `showLabels` never forces layout inside rAF. */
  uiObstacles: { boxes: LabelBox[]; dirty: boolean; timer: ReturnType<typeof setTimeout> | null }
  /** True after one settled frame has been rendered while parked/paused, allowing rAF to stop completely. */
  idleSettled: boolean
  /** Single-line city names, most important first; measured lazily and rendered via MapLibre's `city-labels` layer. */
  labels: {
    text: string
    native: string
    at: [number, number]
    world: [number, number]
    width: number | null
    height: number | null
  }[]
  /** Spatial cell index for city labels (keyed by `cx,cz` in `LABEL_CELL_METRES` cells). */
  labelGrid: Map<string, number[]>
  /** Last GeoJSON signature pushed to `CITY_LABELS_SOURCE` to skip redundant worker re-tiling. */
  cityLabelsKey: string
  /** Lazily measures a label's CSS pixel box once it enters the candidate range. */
  measureLabel: (label: { text: string }) => { width: number; height: number }
  /** Cached container CSS pixel dimensions maintained via ResizeObserver to avoid per-frame layout reads. */
  containerSize: { width: number; height: number }
  resizeObserver: ResizeObserver | null
  /** Last applied puck and destination marker transforms to avoid redundant DOM mutations when stationary. */
  puckLast: { lng: number; lat: number; bearing: number; liftX: number; liftY: number } | null
  destLiftLast: { x: number; y: number } | null
  stopLiftsLast: ({ x: number; y: number } | null)[]
  /** Bounded tracker for dynamically generated `place-*` icons so MapLibre's sprite atlas stays bounded. */
  placeIcons: PlaceIconCache
  /** Separate bounded cache for dynamically generated `city-label-*` sprites. */
  cityLabelIcons: PlaceIconCache
  /** Traffic light markers with real-time countdown timers. */
  trafficLights: TrafficLightPool
  /** Fixed speed camera markers ahead in the driving corridor. */
  speedCameras: SpeedCameraPool
  /** Upcoming route speed-limit change markers. */
  speedLimitMarkers: SpeedLimitMarkerPool
  /** The appearance the page wants, and the one the map is painted in (they differ until it's restyled). */
  wanted: Appearance
  painted: Appearance
  /** The owned garages' cities the place icons show as the player's (`null`: not applied yet). */
  garagesShown: string | null
  /** TruckersMP's other players: how many were last drawn, when, and when the part of the map shown was last
   * told the reader. */
  playersShown: number
  playersDrawn: number
  viewTold: number
  /** Under TruckersMP, driving a route: the route ahead (its traffic shown on it), when it was last worked
   * out, and the read of the trucks along it last shown (`null`: to show anew). */
  ahead: Point[] | null
  aheadTold: number
  aheadShown: readonly OtherPlayer[] | null
  /** The following camera's damped bearing, zoom, tilt and visual-center padding. */
  camera: { bearing: number; zoom: number; pitch: number; padding: CameraPadding } | null
  mode: Mode
  /** Whether the screen showing it lets the player move it (the Maps app). */
  interactive: boolean
  /** A mouse button is held on the map: a drag may be starting, which moving the camera would cancel. */
  pressed: boolean
  /** When the player last moved the map, ms. */
  touched: number
  /** When `moveCamera()` last actually changed the map's pose/zoom/padding, ms. */
  lastCameraMovedAt: number
  /** Showing the routes offered before Go (Directions): the map stays on them, not back on the truck. */
  overview: boolean
  /** Current-route overview is separate from offered-route preview. */
  routeOverviewZoom: number | null
  overviewNeedsFit: boolean
  /** Active staged waypoint route preview in Overview (`null`: showing live game route). */
  overviewPreview: OverviewRoutePreview | null
  /** Whether the destination marker is currently positioned/hidden by `overviewPreview`. */
  destPreviewActive: boolean
  /** Picks one of the routes offered, by its index, as its line on the map is tapped (`null`: none offered). */
  offeredPick: ((index: number) => void) | null
  /** How far the player zoomed the following camera from its speed zoom. */
  zoomOffset: number
  /** The zoom when browsing began: a different zoom when it ends is one the player chose, and kept. */
  browsedFrom: number
  /** Stateful journey-aware zoom/pitch controller (departure, cruise, TTC junctions, arrival, anti-breathing). */
  zoomController: DynamicZoomController
  /** Last click timestamp on the right-dock recenter button (for double-tap zoom reset). */
  lastRecentreClickAt: number
  /** The glide back onto the truck: where it set off from, its padding, when it started, and its duration. */
  glide: { from: CameraPose; fromPadding: CameraPadding; started: number; duration: number } | null
  /** Active driving perspective in the Maps app: 3D heading-up, 2D heading-up, or 2D north-up. */
  cameraMode: MapCameraMode
  /** The view the place names were last placed for (`null`: place them again), and when (ms). */
  labelsPlacedFor: string | null
  labelsPlacedAt: number
  /** The view as last kept (mapView.ts), whether it changed since last persisted, and when it was last looked at. */
  kept: string
  keptAt: number
  viewDirty: boolean
}

/** Staged waypoint preview displayed in Route Overview before the user confirms changes to the game's GPS. */
export interface OverviewRoutePreview {
  /** Road-following or fallback connector points `[x, z]` in game metres (empty when all stops removed). */
  line: readonly Point[]
  /** True when `line` is a straight-line fallback while awaiting or lacking offline road-graph routing. */
  dashed: boolean
  /** Ordered intermediate stop world positions `[x, z]` for numbered pins `1..N`. */
  stops: readonly Point[]
  /** Final destination world position `[x, z]` for the red flag pin (`null` when all stops removed). */
  destination: Point | null
}

/** Whether the map is browsing away from the truck, showing route overview (timed or locked), has a manual zoom offset, or its driving camera mode. */
export const useMapBrowsing = createStore<{
  browsing: boolean
  routeOverview: boolean
  routeOverviewLocked: boolean
  northUp: boolean
  cameraMode: MapCameraMode
  customZoom: boolean
}>()(() => ({
  browsing: false,
  routeOverview: false,
  routeOverviewLocked: false,
  northUp: false,
  cameraMode: '3d-heading',
  customZoom: false,
}))

/** Those following the map's bearing (the compass), told each time it turns. */
const bearingListeners = new Set<(bearing: number) => void>()

function tellBearing(bearing: number) {
  for (const listener of bearingListeners) listener(bearing)
}

/** Follows the map's bearing (degrees clockwise from north): told it now, and each time the map turns.
 * Returns the function that stops it. */
export function followBearing(listener: (bearing: number) => void): () => void {
  bearingListeners.add(listener)
  listener(live?.map.getBearing() ?? 0)
  return () => bearingListeners.delete(listener)
}

/** Quantized zoom subscribers (e.g. live map scale bar): notified only when zoom moves by >= 0.05 levels. */
const zoomListeners = new Set<(zoom: number) => void>()
let lastZoomBucket = -1

function tellZoom(zoom: number) {
  const bucket = Math.round(zoom * 20)
  if (bucket === lastZoomBucket) return
  lastZoomBucket = bucket
  for (const listener of zoomListeners) listener(zoom)
}

/** Follows the map's zoom level (quantized to 0.05-step buckets). Returns the unsubscribe function. */
export function followZoom(listener: (zoom: number) => void): () => void {
  zoomListeners.add(listener)
  listener(live?.map.getZoom() ?? 15)
  return () => zoomListeners.delete(listener)
}

function cardinalLabelsFor(language: string | null): readonly [string, string, string, string] {
  return language?.toLowerCase().startsWith('zh') ? ['北', '东', '南', '西'] : ['N', 'E', 'S', 'W']
}

function syncPuckCompassLabels(target: LiveMap) {
  const liveState = useLive.getState()
  const lang = liveState.chosenLanguage ?? liveState.gameLanguage ?? ''
  if (lang === target.puckCompassLang) return
  target.puckCompassLang = lang
  const labels = cardinalLabelsFor(lang)
  const nodes = target.puckCompass.querySelectorAll<HTMLElement>('.map-puck-cardinal')
  nodes.forEach((node, index) => {
    node.textContent = labels[index] ?? ''
  })
}

function syncPuckCompassRotation(target: LiveMap, truckBearing: number, mapBearing: number) {
  const prev = target.puckCompassLast
  if (prev && Math.abs(prev.truckBearing - truckBearing) < 0.4 && Math.abs(prev.mapBearing - mapBearing) < 0.4) {
    return
  }
  target.puckCompass.style.transform = `rotate(${(-truckBearing).toFixed(1)}deg)`
  target.puckCompass.style.setProperty('--compass-upright', `${mapBearing.toFixed(1)}deg`)
  target.puckCompassLast = { truckBearing, mapBearing }
}

let live: LiveMap | null = null
/** Cached horizontal visual occlusion widths pushed by `MapView` (0 DOM layout reads in the 70 FPS loop). */
let visualInsets: { left: number; right: number } = { left: 0, right: 0 }

/** Updates the unobstructed viewport's left/right occlusion widths (in container CSS pixels) for visual centering. */
export function setLiveMapVisualInsets(left: number, right: number): void {
  visualInsets = {
    left: Number.isFinite(left) ? Math.max(0, left) : 0,
    right: Number.isFinite(right) ? Math.max(0, right) : 0,
  }
  wakeLoop()
}
const currentOverview = createOverviewSession(
  (routeOverview) => {
    useMapBrowsing.setState({ routeOverview })
    if (!live) return
    syncOverviewDeclutter(live)
    if (routeOverview) {
      live.map.dragRotate.disable()
      live.map.touchZoomRotate.disableRotation()
      if (live.map.getBearing() !== 0 || live.map.getPitch() !== 0) {
        live.map.easeTo({ bearing: 0, pitch: 0, duration: reducedMotion() ? 0 : 300 })
      }
    } else if (live.interactive && !live.overview) {
      live.map.dragRotate.enable()
      live.map.touchZoomRotate.enableRotation()
    }
  },
  () => recentreLiveMap(),
  (routeOverviewLocked) => useMapBrowsing.setState({ routeOverviewLocked }),
)
let reducedMotionQuery: MediaQueryList | null = null
let prefersReducedMotion = false
let stopReducedMotion: (() => void) | null = null

function reducedMotion(): boolean {
  if (reducedMotionQuery === null && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (query) {
      reducedMotionQuery = query
      prefersReducedMotion = query.matches
      const onChange = (event: MediaQueryListEvent) => {
        prefersReducedMotion = event.matches
      }
      if (typeof query.addEventListener === 'function') {
        query.addEventListener('change', onChange)
        stopReducedMotion = () => query.removeEventListener('change', onChange)
      } else if (typeof query.addListener === 'function') {
        query.addListener(onChange)
        stopReducedMotion = () => query.removeListener(onChange)
      }
    }
  }
  return prefersReducedMotion
}

/** The truck's recent positions, kept from the first map onwards so the camera never starts cold. */
const samples: TruckSample[] = []
let stopSamples: (() => void) | undefined

function collectSamples() {
  if (stopSamples) return
  const add = (telemetry: Telemetry) => {
    samples.push({
      time: performance.now(),
      x: telemetry.x,
      y: telemetry.y,
      z: telemetry.z,
      heading: telemetry.heading,
      speed: telemetry.speed,
    })
    if (samples.length > SAMPLES_KEPT) samples.shift()
  }
  // Where the truck is now: the host only sends telemetry when it changes, so a parked truck may send
  // nothing more for a long while.
  const current = useLive.getState().telemetry
  if (current) add(current)
  stopSamples = useLive.subscribe((state, previous) => {
    if (state.telemetry && state.telemetry !== previous.telemetry) add(state.telemetry)
  })
}

function create(data: MapData, appearance: Appearance): LiveMap {
  const element = document.createElement('div')
  element.className = 'road-map'
  addSeaProtocol(maplibregl)
  const initialLite = useCabin.getState().liteMode
  const map = new maplibregl.Map({
    container: element,
    style: mapStyle(appearance, data),
    center: data.centre,
    zoom: 15,
    pitch: PITCH,
    maxPitch: 70,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    maxBounds: cameraBounds(data),
    maxTileCacheSize: initialLite ? 24 : 64,
    maxTileCacheZoomLevels: 2,
    pixelRatio: Math.min(initialLite ? 1.0 : 1.5, window.devicePixelRatio || 1),
    // Gestures are switched on only where the map can be moved (setInteractive).
    interactive: false,
    // Turning (right-drag) keeps the tilt.
    pitchWithRotate: false,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { antialias: !initialLite },
  })
  map.on('render', () => recordRenderedFrame())

  // Measured lazily when in range and rendered into MapLibre's top-priority `city-labels` symbol layer
  // so road shields and POI icons automatically avoid city names without DOM reflows.
  const fontFamily = getComputedStyle(document.body).fontFamily
  const measureLabel = ({ text }: { text: string }) => {
    const { width, height } = measureCityLabel(text, 'default', fontFamily, nameScale())
    return { width, height }
  }
  const sortedLabels = [...data.labels].sort((a, b) => b.population - a.population)
  const labelGrid = new Map<string, number[]>()
  const labels = sortedLabels.map((label, index) => {
    const world = fromLngLat(label.at[0], label.at[1])
    const cellKey = `${Math.floor(world[0] / LABEL_CELL_METRES)},${Math.floor(world[1] / LABEL_CELL_METRES)}`
    let bucket = labelGrid.get(cellKey)
    if (!bucket) {
      bucket = []
      labelGrid.set(cellKey, bucket)
    }
    bucket.push(index)
    return {
      text: singleLineLabel(label.name, label.localized),
      native: label.name,
      at: label.at,
      world,
      width: null as number | null,
      height: null as number | null,
    }
  })

  const initialLang = useLive.getState().chosenLanguage ?? useLive.getState().gameLanguage ?? ''
  const [northLabel, eastLabel, southLabel, westLabel] = cardinalLabelsFor(initialLang)
  const puckElement = document.createElement('div')
  puckElement.className = 'map-puck'
  const puckCompass = document.createElement('div')
  puckCompass.className = 'map-puck-compass'
  puckCompass.setAttribute('aria-hidden', 'true')
  puckCompass.innerHTML =
    `<span class="map-puck-cardinal cardinal-n">${northLabel}</span>` +
    `<span class="map-puck-cardinal cardinal-e">${eastLabel}</span>` +
    `<span class="map-puck-cardinal cardinal-s">${southLabel}</span>` +
    `<span class="map-puck-cardinal cardinal-w">${westLabel}</span>`
  const puckArrow = document.createElement('div')
  puckArrow.className = 'map-puck-arrow'
  puckArrow.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6 18.8 19.6l-6.8-3.4-6.8 3.4Z" fill="currentColor"/></svg>'
  puckElement.append(puckCompass, puckArrow)
  const puck = new maplibregl.Marker({ element: puckElement, pitchAlignment: 'viewport', rotationAlignment: 'map' })
  const destinationElement = document.createElement('div')
  destinationElement.className = 'map-destination'
  destinationElement.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 21V4.2c3.6-1.9 6.6 1.6 11 0v8.6c-4.4 1.6-7.4-1.9-11 0" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>'
  const destination = new maplibregl.Marker({
    element: destinationElement,
    pitchAlignment: 'viewport',
    rotationAlignment: 'viewport',
  })

  const raised = data.raised ? raisedRoads(map, data.raised, () => created.painted) : null
  raised?.setShown(useCabin.getState().mapRoads)
  raised?.setLite(initialLite)
  const meshes = data.meshes ? buildingMeshes(map, data.meshes, () => created.painted) : null
  meshes?.setShown(useCabin.getState().mapBuildings)
  meshes?.setLite(initialLite)
  ensureSpeedCameras(data.speedCameras)
  ensurePlaces(data.places)
  const originAnchor = createEndpointAnchor('origin')
  const destAnchor = createEndpointAnchor('destination')
  const nextStopAnchor = createEndpointAnchor('stop')
  const placeIcons = new PlaceIconCache()
  const cityLabelIcons = new PlaceIconCache(MAX_CITY_LABEL_ICONS)
  const containerSize = { width: element.clientWidth, height: element.clientHeight }
  let resizeObserver: ResizeObserver | null = null
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (box) {
        containerSize.width = box.width
        containerSize.height = box.height
      }
      if (live === created) {
        created.uiObstacles.dirty = true
        if (currentOverview.active() || created.overview) scheduleUiObstaclesRefresh(created)
        wakeLoop()
      }
    })
    resizeObserver.observe(element)
  }
  const created: LiveMap = {
    data,
    map,
    element,
    raised,
    meshes,
    puckHeight: 0,
    puck,
    puckCompass,
    puckCompassLast: null,
    puckCompassLang: initialLang,
    destination,
    originAnchor,
    destAnchor,
    nextStopAnchor,
    nextStopResolveKey: '',
    nextStopTitle: null,
    endpointResolveKey: '',
    endpointResolved: { origin: null, destination: null },
    overviewRouteSample: null,
    stops: { key: '', stateKey: '', nodes: [], markers: [] },
    routeShown: null,
    progress: null,
    canopies: { hidden: '', at: -Infinity, lastX: Number.NaN, lastZ: Number.NaN, tilesDirty: true },
    uiObstacles: { boxes: [], dirty: true, timer: null },
    idleSettled: false,
    labels,
    labelGrid,
    cityLabelsKey: '',
    measureLabel,
    containerSize,
    resizeObserver,
    puckLast: null,
    destLiftLast: null,
    stopLiftsLast: [],
    placeIcons,
    cityLabelIcons,
    trafficLights: createTrafficLightPool(),
    speedCameras: createSpeedCameraPool(),
    speedLimitMarkers: createSpeedLimitMarkerPool(),
    wanted: appearance,
    painted: appearance,
    garagesShown: null,
    playersShown: 0,
    playersDrawn: 0,
    viewTold: 0,
    ahead: null,
    aheadTold: 0,
    aheadShown: null,
    camera: null,
    mode: 'follow',
    interactive: false,
    pressed: false,
    touched: 0,
    lastCameraMovedAt: 0,
    overview: false,
    routeOverviewZoom: null,
    overviewNeedsFit: false,
    overviewPreview: null,
    destPreviewActive: false,
    offeredPick: null,
    zoomOffset: 0,
    browsedFrom: 0,
    zoomController: new DynamicZoomController(),
    lastRecentreClickAt: -Infinity,
    glide: null,
    cameraMode: '3d-heading',
    labelsPlacedFor: null,
    labelsPlacedAt: -Infinity,
    kept: '',
    keptAt: 0,
    viewDirty: false,
  }
  // Place icons are drawn lazily when the map first needs each (placeIcons.ts), bounded by `placeIcons`
  // LRU eviction so multi-hour drives never bloat MapLibre's WebGL sprite atlas.
  map.on('styleimagemissing', ({ id }: { id: string }) => {
    const pixelRatio = window.devicePixelRatio || 1
    if (id === NO_ENTRY_ICON && !map.hasImage(id)) {
      map.addImage(id, drawNoEntry(pixelRatio), { pixelRatio })
      return
    }
    if (id === ROUTE_ARROW_ICON && !map.hasImage(id)) {
      map.addImage(id, drawRouteArrow(pixelRatio), { pixelRatio })
      return
    }
    const cityLabel = parseCityLabelIcon(id)
    if (cityLabel && !map.hasImage(id)) {
      map.addImage(
        id,
        drawCityLabel(
          cityLabel.text,
          cityLabel.variant,
          cityLabel.appearance,
          pixelRatio,
          fontFamily,
          cityLabel.textScale,
        ),
        { pixelRatio },
      )
      cityLabelIcons.track(id, map)
      return
    }
    const icon = parsePlaceIcon(id)
    if (!icon || map.hasImage(id)) return
    map.addImage(id, drawPlaceIcon(icon.kind, icon.name, created.painted, pixelRatio, fontFamily, nameScale()), {
      pixelRatio,
    })
    placeIcons.track(id, map)
  })
  document.fonts.ready
    .then(() => {
      if (live !== created) return
      invalidateLabelSprites(created, true)
      wakeLoop()
    })
    .catch(() => {})
  // React to map settings, performance mode, and text size changes.
  let resized: ReturnType<typeof setTimeout> | undefined
  stopTextSize?.()
  const unsubscribeTextSize = useCabin.subscribe((state, before) => {
    if (state.mapBuildings !== before.mapBuildings) {
      showBuildings(map)
      meshes?.setShown(state.mapBuildings)
      created.canopies.tilesDirty = true
      wakeLoop()
    }
    if (state.mapRoads !== before.mapRoads) {
      raised?.setShown(state.mapRoads)
      wakeLoop()
    }
    if (state.liteMode !== before.liteMode) {
      meshes?.setLite(state.liteMode)
      raised?.setLite(state.liteMode)
      map.setPixelRatio(Math.min(state.liteMode ? 1.0 : 1.5, window.devicePixelRatio || 1))
      wakeLoop()
    }
    if (state.truckScreen !== before.truckScreen) syncLoopState()
    if (state.textSize === before.textSize) return
    clearTimeout(resized)
    resized = setTimeout(() => {
      invalidateLabelSprites(created, true)
      wakeLoop()
    }, TEXT_SIZE_SETTLE_MS)
  })
  const unsubscribeLiveWake = useLive.subscribe((state, before) => {
    if (state.gameShown !== before.gameShown) {
      syncLoopState()
      return
    }
    const tel = state.telemetry
    const prevTel = before.telemetry
    const telMoved =
      tel !== prevTel &&
      (!tel ||
        !prevTel ||
        tel.paused !== prevTel.paused ||
        Math.abs(tel.speed) >= 0.05 ||
        Math.abs(tel.x - prevTel.x) > 0.02 ||
        Math.abs(tel.z - prevTel.z) > 0.02 ||
        Math.abs(tel.heading - prevTel.heading) > 0.0005 ||
        tel.navigationDistance !== prevTel.navigationDistance)
    if (
      telMoved ||
      state.route !== before.route ||
      state.routeNext !== before.routeNext ||
      state.routeStops !== before.routeStops ||
      state.routeTargets !== before.routeTargets ||
      state.ownedGarages !== before.ownedGarages ||
      state.nearby !== before.nearby ||
      state.semaphores !== before.semaphores ||
      state.job !== before.job ||
      state.chosenLanguage !== before.chosenLanguage ||
      state.gameLanguage !== before.gameLanguage
    ) {
      wakeLoop()
    }
  })
  const unsubscribeTruckersMpWake = useTruckersMp.subscribe((state, before) => {
    if (state.tracks !== before.tracks || state.aheadAlong !== before.aheadAlong) wakeLoop()
  })
  stopTextSize = () => {
    clearTimeout(resized)
    unsubscribeTextSize()
    unsubscribeLiveWake()
    unsubscribeTruckersMpWake()
  }
  map.once('style.load', () => {
    showBuildings(map)
    syncOverviewDeclutter(created)
    wakeLoop()
  })
  map.on('sourcedata', (event: { sourceId?: string; isSourceLoaded?: boolean }) => {
    if (event.sourceId === MAP_SOURCE && event.isSourceLoaded) {
      created.canopies.tilesDirty = true
      wakeLoop()
    }
  })
  listen(created)
  restoreView(created)
  return created
}

/**
 * Applies curated decluttering during Overview / Directions preview:
 * - Hides street-level clutter (`no-entry`, `players`).
 * - Keeps both far and near road-sign layers (`road-signs-far`, `road-signs`) visible with wider spacing
 *   so major corridors remain readable without crowding.
 * - Hides named POI text sprites (`places`) and keeps only subdued, icon-only badges (`places-badges`)
 *   using `OVERVIEW_PLACE_FILTER` so the route, destination, and waypoints remain visually dominant.
 */
function syncOverviewDeclutter(target: LiveMap) {
  const declutter = currentOverview.active() || target.overview
  target.element.classList.toggle('is-overview-clean', declutter)
  const visibility = declutter ? 'none' : 'visible'
  for (const id of OVERVIEW_HIDDEN_LAYERS) {
    if (target.map.getLayer(id)) {
      target.map.setLayoutProperty(id, 'visibility', visibility)
    }
  }
  for (const [id, defaultPadding, overviewPadding] of OVERVIEW_SIGN_LAYERS) {
    if (target.map.getLayer(id)) {
      target.map.setLayoutProperty(id, 'visibility', 'visible')
      target.map.setLayoutProperty(id, 'icon-padding', declutter ? overviewPadding : defaultPadding)
    }
  }
  for (const id of OVERVIEW_PLACE_LAYERS) {
    if (target.map.getLayer(id)) {
      target.map.setLayoutProperty(id, 'visibility', declutter && id === 'places' ? 'none' : 'visible')
      target.map.setFilter(
        id,
        declutter ? OVERVIEW_PLACE_FILTER : id === 'places' ? DEFAULT_NAMED_PLACE_FILTER : DEFAULT_PLACE_FILTER,
      )
      target.map.setLayoutProperty(id, 'icon-padding', declutter ? OVERVIEW_PLACE_ICON_PADDING : PLACE_ICON_PADDING)
      target.map.setPaintProperty(
        id,
        'icon-opacity',
        declutter && id === 'places-badges' ? OVERVIEW_PLACE_BADGE_OPACITY : 1,
      )
    }
  }
  if (!currentOverview.active()) hideOverviewEndpoints(target)
  target.labelsPlacedFor = null
  target.uiObstacles.dirty = true
  if (declutter) scheduleUiObstaclesRefresh(target)
  wakeLoop()
}

/** The map's buildings raised or flat, as the player has it (the companion's Map page). */
function showBuildings(map: maplibregl.Map) {
  if (!map.getLayer(BUILDING_LAYER) || !map.getLayer(BUILDING_FLAT_LAYER)) return
  const raised = useCabin.getState().mapBuildings
  map.setLayoutProperty(BUILDING_LAYER, 'visibility', raised ? 'visible' : 'none')
  map.setLayoutProperty(BUILDING_FLAT_LAYER, 'visibility', raised ? 'none' : 'visible')
}

/** How often the view is looked at to be kept, ms. */
const KEEP_EVERY_MS = 500

function setZoomOffset(target: LiveMap, next: number, manual = false) {
  const clamped = clampZoomOffset(next)
  if (clamped !== target.zoomOffset) {
    target.zoomOffset = clamped
    target.viewDirty = true
  }
  if (manual) target.zoomController.notifyManualZoom(performance.now())
  const customZoom = Math.abs(target.zoomOffset) > CUSTOM_ZOOM_THRESHOLD
  if (useMapBrowsing.getState().customZoom !== customZoom) {
    useMapBrowsing.setState({ customZoom })
  }
}

/** The view the player left the map in, kept from before (a hot reload, a reload, a restart): their
 * follow zoom, and where they'd browsed to (with the full while to look again before it glides back). */
function restoreView(target: LiveMap) {
  const saved = loadView()
  if (!saved) return
  setZoomOffset(target, saved.zoomOffset)
  if (saved.cameraMode) {
    target.cameraMode = saved.cameraMode
    useMapBrowsing.setState({ cameraMode: saved.cameraMode, northUp: saved.cameraMode === '2d-north' })
  }
  if (saved.browse) {
    const { center, zoom, bearing, pitch, from } = saved.browse
    target.map.jumpTo({ center, zoom, bearing, pitch })
    browse(target)
    target.browsedFrom = from
  }
  target.kept = JSON.stringify(viewOf(target))
  target.viewDirty = false
}

/** Keeps the view, now and then, when it has changed. */
function keepView(target: LiveMap, now: number) {
  if (!target.viewDirty || currentOverview.active()) return
  if (now - target.keptAt < KEEP_EVERY_MS) return
  target.keptAt = now
  target.viewDirty = false
  const snapshot = viewOf(target)
  const view = JSON.stringify(snapshot)
  if (view === target.kept) return
  target.kept = view
  saveView(snapshot)
}

function viewOf({ map, mode, zoomOffset, browsedFrom, cameraMode }: LiveMap): SavedView {
  const browse =
    mode === 'browse'
      ? {
          center: map.getCenter().toArray() as [number, number],
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          pitch: map.getPitch(),
          from: browsedFrom,
        }
      : null
  return cameraMode === '3d-heading' ? { zoomOffset, browse } : { zoomOffset, browse, cameraMode }
}

/** The player's hands on the map. */
function listen(target: LiveMap) {
  stopInteractions?.()
  const { map } = target
  const canvas = map.getCanvasContainer()
  canvas.addEventListener('pointerdown', () => {
    if (!target.interactive) return
    target.pressed = true
    currentOverview.hold(true)
    target.touched = performance.now()
    wakeLoop()
  })
  const release = () => {
    if (!target.pressed) return
    target.pressed = false
    currentOverview.hold(false)
    if (currentOverview.active() && target.overviewNeedsFit) frameCurrentRoute(target)
  }
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)
  window.addEventListener('blur', release)
  stopInteractions = () => {
    window.removeEventListener('pointerup', release)
    window.removeEventListener('pointercancel', release)
    window.removeEventListener('blur', release)
  }
  canvas.addEventListener('click', () => {
    if (target.interactive) currentOverview.touch()
  })
  // Dragging leaves the truck behind; manually rotating also clears any north-up lock.
  map.on('dragstart', (event: { originalEvent?: unknown }) => {
    if (event.originalEvent && target.interactive) browse(target)
  })
  map.on('rotatestart', (event: { originalEvent?: unknown }) => {
    if (!event.originalEvent || !target.interactive) return
    if (target.cameraMode === '2d-north') {
      target.cameraMode = '3d-heading'
      target.viewDirty = true
      useMapBrowsing.setState({ cameraMode: '3d-heading', northUp: false })
    }
    browse(target)
  })
  // The compass and vehicle compass ring turn with the map; scale bar tracks zoom buckets.
  map.on('rotate', () => {
    const mapBearing = map.getBearing()
    tellBearing(mapBearing)
    if (target.puckLast) syncPuckCompassRotation(target, target.puckLast.bearing, mapBearing)
  })
  map.on('zoom', () => tellZoom(map.getZoom()))
  // A route offered tapped (Directions): picked, as its row on the card is.
  map.on('click', (event) => {
    if (target.interactive && target.offeredPick) pickOffered(target, event.point, target.offeredPick)
  })
  map.on('move', (event) => {
    if (target.mode === 'browse') target.viewDirty = true
    if (event.originalEvent) {
      target.touched = performance.now()
      currentOverview.touch()
    }
    wakeLoop()
  })
  // The wheel, while following: closer or further, still following. (Browsing, MapLibre zooms.)
  canvas.addEventListener(
    'wheel',
    (event) => {
      if (!target.interactive) return
      target.touched = performance.now()
      currentOverview.touch()
      if (target.mode !== 'browse') {
        setZoomOffset(target, target.zoomOffset - (event.deltaY / 120) * WHEEL_ZOOM, true)
      }
      wakeLoop()
    },
    { passive: true },
  )
}

function browse(target: LiveMap) {
  // Measured from here (a glide back cut short may have moved the zoom already: that's no choice).
  target.browsedFrom = target.map.getZoom()
  target.mode = 'browse'
  target.viewDirty = true
  target.glide = null
  target.touched = performance.now()
  // Browsing, the wheel zooms around the cursor, like any desktop map.
  target.map.scrollZoom.enable()
  useMapBrowsing.setState({ browsing: true })
}

function follow(target: LiveMap) {
  if (target.mode !== 'follow') target.viewDirty = true
  target.mode = 'follow'
  target.glide = null
  target.map.scrollZoom.disable()
  useMapBrowsing.setState({
    browsing: false,
    cameraMode: target.cameraMode,
    northUp: target.cameraMode === '2d-north',
  })
}

/** Switches the gestures for the screen showing the map: the Maps app moves it, the Dashboard doesn't. */
function setInteractive(target: LiveMap, interactive: boolean) {
  target.interactive = interactive
  const { map } = target
  const overviewActive = currentOverview.active() || target.overview
  map.dragPan[interactive ? 'enable' : 'disable']()
  map.touchZoomRotate[interactive ? 'enable' : 'disable']()
  if (interactive && !overviewActive) {
    map.dragRotate.enable()
    map.touchZoomRotate.enableRotation()
  } else {
    map.dragRotate.disable()
    map.touchZoomRotate.disableRotation()
  }
  if (!interactive) {
    exitCurrentOverview(target)
    target.pressed = false
    follow(target)
    // Straight onto the truck.
    target.camera = null
    target.zoomController.reset()
  }
}

/**
 * Restyles the map to the wanted appearance, if it isn't already. Called every frame: until the style
 * itself has loaded, MapLibre refuses paint changes, and the next frame tries again. (Its "is the style
 * loaded" check also waits for every tile, which never settles while driving: a switch made then was lost.)
 */
function syncAppearance(target: LiveMap) {
  if (target.painted === target.wanted) return
  try {
    for (const { layer, property, value } of paintFor(target.wanted, Boolean(target.map.getSource(SURFACE_SOURCE)))) {
      target.map.setPaintProperty(layer, property, value)
    }
    target.painted = target.wanted
    // Re-apply overview draft route dimming if a waypoint preview is currently active.
    syncRoutePreviewOpacity(target)
    // Drop cached place & city label sprites so MapLibre lazily regenerates only currently visible ones in the new theme.
    invalidateLabelSprites(target, false)
  } catch {
    // The style is still loading.
  }
}

/** Shows the player's own garages as theirs (the host reads them from their save), once they change.
 * Like the appearance, retried each frame until the style has loaded. */
function syncGarages(target: LiveMap) {
  const owned = useLive.getState().ownedGarages
  const key = owned.join(',')
  if (target.garagesShown === key) return
  try {
    for (const { layer, value } of placeImagesFor(owned)) target.map.setLayoutProperty(layer, 'icon-image', value)
    target.garagesShown = key
  } catch {
    // The style is still loading.
  }
}

/** How often (ms) the part of the map shown is told TruckersMP's reader, and the other players drawn. */
const VIEW_TOLD_EVERY = 500
const PLAYERS_DRAWN_EVERY = 33
/** How far behind the feed's clock (s) the further trucks are drawn: between places it has given, never
 * guessing ahead (guessing ahead went back and forth: owner 2026-10-21). Read every 3 s (truckersmp.ts), each
 * truck's newest place is up to 3 s older than the read, and the feed lags a second or two: 5 s keeps one
 * place ahead to slide to. */
const PLAYERS_BEHIND = 5
/** How far (m) round its centre the part of the map shown reaches at most (tilted, it sees to the horizon). */
const VIEW_REACH = 20000

/** The part of the map shown (the game's x and z), at most [`VIEW_REACH`] round its centre. */
function viewArea(map: maplibregl.Map): Area {
  const bounds = map.getBounds()
  const [x0, z0] = fromLngLat(bounds.getWest(), bounds.getNorth())
  const [x1, z1] = fromLngLat(bounds.getEast(), bounds.getSouth())
  const [cx, cz] = fromLngLat(map.getCenter().lng, map.getCenter().lat)
  return [
    Math.max(Math.min(x0, x1), cx - VIEW_REACH),
    Math.max(Math.min(z0, z1), cz - VIEW_REACH),
    Math.min(Math.max(x0, x1), cx + VIEW_REACH),
    Math.min(Math.max(z0, z1), cz + VIEW_REACH),
  ]
}

/** Draws TruckersMP's other players smoothly (owner 2026-10-21): those around the player where TruckersMP's
 * SDK has them now (the plugin's, as the game draws them); the rest each where it was [`PLAYERS_BEHIND`]
 * seconds ago on the feed's clock, between the places the feed gave it (truckersmp.ts). Tells the reader the
 * part of the map shown (none: nothing is read for it). */
function syncPlayers(target: LiveMap, now: number) {
  if (isMapPaused()) return
  if (now - target.viewTold >= VIEW_TOLD_EVERY) {
    target.viewTold = now
    setMapView(hosts.length > 0 ? viewArea(target.map) : null)
  }
  const { tracks, clock } = useTruckersMp.getState()
  const around = useLive.getState().nearby?.players ?? []
  if (hosts.length === 0 || now - target.playersDrawn < PLAYERS_DRAWN_EVERY) return
  // None to draw, and none drawn: nothing to do.
  if (tracks.size === 0 && around.length === 0 && target.playersShown === 0) return
  const source = target.map.getSource<GeoJSONSource>(PLAYERS_SOURCE)
  // The style still loading: next frame.
  if (!source) return
  target.playersDrawn = now
  const point = (x: number, z: number) => ({
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'Point' as const, coordinates: toLngLat(x, z) },
  })
  // Around the player, as the SDK has them; the feed's own place for them left out.
  const close = new Set(around.map(([id]) => id))
  const t = now / 1000 + (clock ?? 0) - PLAYERS_BEHIND
  const features = [
    ...around.map(([, x, z]) => point(x, z)),
    ...[...tracks].filter(([id]) => !close.has(id)).map(([, samples]) => point(...trackAt(samples, t))),
  ]
  target.playersShown = features.length
  source.setData({ type: 'FeatureCollection', features })
}

/** How far ahead along the route driven (m, the world's own: about 20 minutes' drive) its traffic is shown. */
const TRAFFIC_AHEAD = 25000
/** How often (ms) the route ahead is worked out again, for its traffic. */
const AHEAD_EVERY = 2000
/** How far off a raised road's height the truck can be and still be on it, m: less than a road under it is. */
const TRUCK_ON_SURFACE = 3
/** How quickly the puck goes up to and down from a raised road, ms. */
const PUCK_RISE_MS = 200

/** Under TruckersMP, driving a route: the traffic on the route ahead, over its blue line (owner 2026-10-21),
 * from the trucks along it (truckersmp.ts reads its corridor). While routes are offered, theirs is shown
 * instead (Destinations.tsx). */
function syncRouteTraffic(target: LiveMap, now: number) {
  if (target.overview) return
  const shown = target.routeShown
  const progress = target.progress
  if (!useLive.getState().truckersmp || !shown?.route || !progress) {
    if (target.ahead) {
      target.ahead = null
      target.aheadShown = null
      setRouteAhead(null)
      showTraffic([])
    }
    return
  }
  if (!target.ahead || now - target.aheadTold >= AHEAD_EVERY) {
    target.aheadTold = now
    target.ahead = routeAhead(shown.spans, progress.span, TRAFFIC_AHEAD)
    target.aheadShown = null
    setRouteAhead(corridorOf(target.ahead))
  }
  const { aheadAlong } = useTruckersMp.getState()
  if (aheadAlong !== target.aheadShown) {
    target.aheadShown = aheadAlong
    showTraffic(trafficAlong(target.ahead, aheadAlong))
  }
}

/** Shows the traffic on the route previewed (traffic.ts: TruckersMP's), over it; none to clear it. */
export function showTraffic(stretches: readonly TrafficStretch[]) {
  const source = live?.map.getSource<GeoJSONSource>(TRAFFIC_SOURCE)
  if (!source) return
  source.setData({
    type: 'FeatureCollection',
    features: stretches
      .filter(({ line }) => line.length > 1)
      .map(({ line, level }) => ({
        type: 'Feature',
        properties: { level },
        geometry: { type: 'LineString', coordinates: line.map(([x, z]) => toLngLat(x, z)) },
      })),
  })
}

/** Releases cached place and city-label sprites so MapLibre regenerates only currently visible ones via `styleimagemissing`. */
function clearPlaceIcons({ map, placeIcons, cityLabelIcons }: LiveMap) {
  placeIcons.clear(map)
  cityLabelIcons.clear(map)
  for (const id of map.listImages()) {
    if ((parsePlaceIcon(id) || parseCityLabelIcon(id)) && map.hasImage(id)) map.removeImage(id)
  }
}

/** Invalidates cached city-label & place sprites after theme, font, or text-size changes. */
function invalidateLabelSprites(target: LiveMap, clearMeasurements: boolean) {
  if (clearMeasurements) {
    for (const label of target.labels) {
      label.width = null
      label.height = null
    }
  }
  target.labelsPlacedFor = null
  target.cityLabelsKey = ''
  clearPlaceIcons(target)
}

/** The screens showing the map, latest last: it's in the latest, and goes back when that one closes. */
const hosts: { element: HTMLElement; interactive: boolean }[] = []
let frame: number | null = null
const idleMap = idleDisposal(() => {
  if (hosts.length === 0) disposeLiveMap()
})

function isMapPaused(): boolean {
  return useCabin.getState().truckScreen || !useLive.getState().gameShown
}

function stopLoop() {
  if (frame !== null) {
    cancelAnimationFrame(frame)
    frame = null
  }
}

function disposeLiveMap() {
  currentOverview.exit()
  idleMap.cancel()
  stopLoop()
  setMapView(null)
  stopTextSize?.()
  stopTextSize = undefined
  stopInteractions?.()
  stopInteractions = undefined
  stopSamples?.()
  stopSamples = undefined
  samples.length = 0
  if (!live) return
  if (live.uiObstacles.timer !== null) {
    clearTimeout(live.uiObstacles.timer)
    live.uiObstacles.timer = null
  }
  live.resizeObserver?.disconnect()
  live.resizeObserver = null
  live.stops.markers.forEach((marker) => marker.remove())
  live.originAnchor.marker.remove()
  live.destAnchor.marker.remove()
  live.nextStopAnchor.marker.remove()
  live.cityLabelsKey = ''
  live.meshes?.dispose()
  live.raised?.dispose()
  live.element.remove()
  live.map.remove()
  if (import.meta.env.DEV)
    Object.assign(window, { westplayMap: undefined, westplayRaised: undefined, westplayMeshes: undefined })
  live = null
  lastZoomBucket = -1
  postToHost({ type: 'mapResource', resident: false })
  useMapBrowsing.setState({
    browsing: false,
    routeOverview: false,
    routeOverviewLocked: false,
    northUp: false,
    cameraMode: '3d-heading',
    customZoom: false,
  })
}

/**
 * Shows the live map in `host` and follows the truck there (letting the player move it if `interactive`),
 * until the returned function is called. With no hosts it stays warm for 30 seconds, then releases its resources.
 */
export function showLiveMap(
  host: HTMLElement,
  data: MapData,
  appearance: Appearance,
  interactive: boolean,
): () => void {
  idleMap.cancel()
  if (live?.data !== data) {
    disposeLiveMap()
    live = create(data, appearance)
    postToHost({ type: 'mapResource', resident: true })
    // Development: the map, for inspecting it from the browser's console.
    if (import.meta.env.DEV)
      Object.assign(window, { westplayMap: live.map, westplayRaised: live.raised, westplayMeshes: live.meshes })
  }
  collectSamples()
  live.wanted = appearance
  syncAppearance(live)
  const entry = { element: host, interactive }
  hosts.push(entry)
  place()
  return () => {
    const index = hosts.indexOf(entry)
    if (index < 0) return
    hosts.splice(index, 1)
    if (entry.interactive && currentOverview.active()) recentreLiveMap()
    place()
  }
}

function wakeLoop() {
  if (!live) return
  live.idleSettled = false
  if (frame === null && hosts.length > 0 && !isMapPaused()) {
    syncLoopState()
  }
}

function syncLoopState() {
  if (!live || hosts.length === 0 || isMapPaused()) {
    stopLoop()
    if (live && isMapPaused()) setMapView(null)
    return
  }
  if (frame !== null) return
  const current = live
  current.idleSettled = false
  current.viewTold = 0
  let lastFrame = performance.now()
  const display = displayClock()
  frame = requestAnimationFrame(function step(now) {
    if (!live || live !== current || hosts.length === 0 || isMapPaused()) {
      frame = null
      if (isMapPaused()) setMapView(null)
      return
    }
    // On every display frame, or evenly every few on a fast one (frameCap.ts): each frame drawn here redraws every
    // 3D building in view (a player's log, 2026-10-27: the cab page's share up to 4x in towns), and the host hands
    // the game a new one in each of its 60 a second only if they come evenly and more often than that.
    const frameMs = display.tick(now)
    const liveState = useLive.getState()
    const tel = liveState.telemetry
    const mapIdle =
      (!tel || tel.paused || Math.abs(tel.speed) < 0.05) &&
      !current.pressed &&
      !current.glide &&
      !current.overviewNeedsFit &&
      current.camera !== null &&
      current.viewTold > 0 &&
      now - current.touched > 1500 &&
      now - current.lastCameraMovedAt > 300 &&
      !current.map.isMoving()
    const hasRemotePlayers = useTruckersMp.getState().tracks.size > 0 || (liveState.nearby?.players.length ?? 0) > 0
    const canSleep = mapIdle && !hasRemotePlayers && current.painted === current.wanted && !current.viewDirty
    if (canSleep && current.idleSettled) {
      // Truly stop rAF when parked/paused and settled; `wakeLoop()` resumes immediately on motion or interaction.
      frame = null
      return
    }
    if (!canSleep) {
      current.idleSettled = false
      frame = requestAnimationFrame(step)
      const pace = mapIdle ? 4 : useCabin.getState().liteMode ? LITE_PACE : LEAST_PACE
      if (mapIdle ? now - lastFrame < 250 : !mapFrameDue(now, lastFrame, frameMs, pace)) return
    } else {
      // Run one final settled pass before stopping rAF so labels, canopies, and saved view are fully flushed.
      current.idleSettled = true
      frame = null
    }
    const dt = Math.min(now - lastFrame, 100)
    lastFrame = now
    syncAppearance(current)
    syncGarages(current)
    syncPlayers(current, now)
    syncRouteTraffic(current, now)
    syncRoute(current, now)
    syncCanopies(current, now)
    const overviewActive = currentOverview.active()
    const cameras = getLoadedSpeedCameras(current.data.speedCameras)
    const matches = overviewActive ? null : corridorMatchesFor(useLive.getState(), cameras)
    syncTrafficLights(
      current.map,
      current.trafficLights,
      overviewActive,
      matches?.lights ?? null,
      current.containerSize,
    )
    syncSpeedCameras(
      current.map,
      current.speedCameras,
      cameras,
      overviewActive,
      matches?.camera ?? null,
      current.containerSize,
    )
    syncSpeedLimitMarkers(current.map, current.speedLimitMarkers, overviewActive, current.containerSize)
    current.raised?.update(now)
    current.meshes?.update(now)
    updateCamera(current, now, dt)
    syncOverviewEndpoints(current)
    syncNavNextStopPill(current)
    showLabels(current, now)
    keepView(current, now)
  })
}

/** Puts the map in the latest screen showing it, following the truck while any does. */
function place() {
  if (!live) return
  const current = live
  const host = hosts.at(-1)
  if (!host) {
    exitCurrentOverview(current)
    current.element.remove()
    stopLoop()
    setMapView(null)
    idleMap.idle()
    return
  }
  idleMap.cancel()
  if (current.element.parentElement !== host.element) {
    host.element.appendChild(current.element)
    current.map.resize()
    current.containerSize.width = current.element.clientWidth
    current.containerSize.height = current.element.clientHeight
    // Straight onto the truck, without easing in from wherever the camera was.
    current.camera = null
    current.zoomController.reset()
  }
  if (current.interactive !== host.interactive) setInteractive(current, host.interactive)
  syncLoopState()
}

/** How near a tap (px) picks a route offered: a finger's width either side of its line. */
const OFFERED_TAP = 16
/** The layers the routes offered are drawn in (style.ts). */
const OFFERED_LAYERS = ['offered-picked', 'offered-picked-casing', 'offered', 'offered-casing']

/** Picks the route offered whose line is under `point`: where the one picked runs too (a road they share), it
 * stays picked. */
function pickOffered(target: LiveMap, point: { x: number; y: number }, pick: (index: number) => void) {
  const { map } = target
  const layers = OFFERED_LAYERS.filter((id) => map.getLayer(id))
  if (layers.length === 0) return
  const hits = map.queryRenderedFeatures(
    [
      [point.x - OFFERED_TAP, point.y - OFFERED_TAP],
      [point.x + OFFERED_TAP, point.y + OFFERED_TAP],
    ],
    { layers },
  )
  const indices = hits.map((hit) => hit.properties?.index).filter((index): index is number => typeof index === 'number')
  if (indices.length === 0 || hits.some((hit) => hit.properties?.picked === true)) return
  pick(indices[0])
}

/** How far the map's left edge is covered by the search panel (px, in the map's own units): the routes
 * offered are framed beside it. */
function panelCover(map: maplibregl.Map): number {
  const container = map.getContainer()
  const box = container.getBoundingClientRect()
  const panel = document.querySelector('.map-tile .map-search')?.getBoundingClientRect()
  if (!panel || box.width === 0) return 0
  // The screen may be scaled: the map's padding is in its own pixels.
  return Math.max(0, (panel.right - box.left) * (container.clientWidth / box.width))
}

/** How far the map's right edge is covered by the speed capsule and map controls dock (px, in the map's own units). */
function rightControlsCover(map: maplibregl.Map): number {
  const container = map.getContainer()
  const box = container.getBoundingClientRect()
  if (box.width === 0) return 0
  const scaleX = container.clientWidth / box.width
  let cover = 0
  for (const selector of ['.map-tile .speed-stack', '.map-tile .map-controls.map-dock', '.map-tile .map-right-dock']) {
    const rect = document.querySelector(selector)?.getBoundingClientRect()
    if (rect && rect.width > 0 && rect.height > 0) {
      cover = Math.max(cover, (box.right - rect.left) * scaleX)
    }
  }
  return cover
}

/** Shows the routes offered before Go (`lines`, `[x, z]` metres each), `picked` in the route's blue over the
 * others, `onPick` called with a route's index as its line is tapped; none to clear them. */
export function showOfferedRoutes(lines: Point[][], picked: number | null, onPick?: (index: number) => void) {
  const source = live?.map.getSource<GeoJSONSource>(OFFERED_SOURCE)
  if (!live || !source) return
  if (lines.length > 0 && currentOverview.active()) recentreLiveMap()
  live.offeredPick = lines.length > 0 ? (onPick ?? null) : null
  // Offered, the map shows them all, from above (as Apple Maps' Directions), in the part the search panel
  // leaves free; gone, it's back on the truck.
  if (lines.length > 0 && !live.overview) {
    browse(live)
    live.overview = true
    syncOverviewDeclutter(live)
    live.map.dragRotate.disable()
    live.map.touchZoomRotate.disableRotation()
    // (A loop: a long route has too many points to spread into Math.min.)
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity]
    for (const [x, z] of lines.flat()) {
      ;[x0, x1, z0, z1] = [Math.min(x0, x), Math.max(x1, x), Math.min(z0, z), Math.max(z1, z)]
    }
    if (x0 < x1 || z0 < z1) {
      const [lng0, lat0] = toLngLat(x0, z1)
      const [lng1, lat1] = toLngLat(x1, z0)
      const width = live.map.getContainer().clientWidth
      const rightPadding = Math.min(Math.max(60, rightControlsCover(live.map) + 28), Math.max(60, width / 4))
      const leftPadding = Math.min(panelCover(live.map) + 40, Math.max(60, width - rightPadding - 120))
      // Clear the chase camera's persistent visual-center padding first: MapLibre's fitBounds adds its
      // padding option on top of any existing camera padding, which otherwise double-shifts the preview right.
      live.map.stop()
      live.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 })
      live.map.fitBounds(
        [
          [lng0, lat0],
          [lng1, lat1],
        ],
        {
          padding: { top: 60, right: rightPadding, bottom: 60, left: leftPadding },
          pitch: 0,
          bearing: 0,
          duration: reducedMotion() ? 0 : 900,
        },
      )
    } else if (live.map.getBearing() !== 0 || live.map.getPitch() !== 0) {
      live.map.easeTo({ bearing: 0, pitch: 0, duration: reducedMotion() ? 0 : 300 })
    }
  } else if (lines.length === 0 && live.overview) {
    live.overview = false
    syncOverviewDeclutter(live)
    if (live.interactive && !currentOverview.active()) {
      live.map.dragRotate.enable()
      live.map.touchZoomRotate.enableRotation()
    }
    // Back on the truck at the zoom the player had before the routes were offered: zooming out to show them
    // all was the map's doing, not a zoom they chose (owner 2026-10-21).
    live.browsedFrom = live.map.getZoom()
    recentreLiveMap()
  }
  // The picked one last: drawn over the others where they share roads.
  const order = lines
    .map((line, index) => ({ line, index, picked: index === picked }))
    .sort((a, b) => +a.picked - +b.picked)
  source.setData({
    type: 'FeatureCollection',
    features: order
      .filter(({ line }) => line.length > 1)
      .map(({ line, index, picked }) => ({
        type: 'Feature',
        properties: { picked, index },
        geometry: { type: 'LineString', coordinates: line.map(([x, z]) => toLngLat(x, z)) },
      })),
  })
  wakeLoop()
}

/** The route as the map draws it, and where the truck is along it this frame (`null`: no route, or the
 * truck not placed on it yet). */
export function liveRouteProgress(): { spans: Spans; progress: Progress } | null {
  const spans = live?.routeShown?.spans
  const progress = live?.progress
  return spans && spans.length > 0 && progress ? { spans, progress } : null
}

export function setLiveMapAppearance(appearance: Appearance) {
  if (!live) return
  live.wanted = appearance
  syncAppearance(live)
  wakeLoop()
}

/** Cycles the active route overview through [timed overview -> locked overview -> off]. */
export function overviewLiveRoute() {
  const mode = currentOverview.mode()
  if (mode === 'locked') {
    recentreLiveMap()
    return
  }
  if (mode === 'timed') {
    currentOverview.lock()
    if (live?.overviewNeedsFit) frameCurrentRoute(live)
    wakeLoop()
    return
  }
  if (!live || !live.interactive || live.overview || effectiveNavigationDistance(useLive.getState()) <= 0) return
  live.routeOverviewZoom = live.zoomOffset
  browse(live)
  currentOverview.enter()
  live.map.stop()
  frameCurrentRoute(live)
  wakeLoop()
}

/** How far the map's left edge is covered by the overview stops card (px, in the map's own units). */
function overviewCardCover(map: maplibregl.Map): number {
  const container = map.getContainer()
  const box = container.getBoundingClientRect()
  const panel = document.querySelector('.map-tile .overview-stops-card')?.getBoundingClientRect()
  if (!panel || panel.width <= 0 || box.width === 0) return 0
  return Math.max(0, (panel.right - box.left) * (container.clientWidth / box.width))
}

/** Extends the timed route-overview deadline on explicit interaction with overview HUD controls. */
export function touchLiveOverview() {
  currentOverview.touch()
}

/** Suspends or resumes the timed route-overview auto-return timer (e.g. while dragging a waypoint). */
export function holdLiveOverview(held: boolean) {
  currentOverview.hold(held)
}

const LIVE_ROUTE_LINE_LAYERS = ['route-casing', 'route', 'route-head-casing', 'route-head'] as const
const LIVE_ROUTE_ARROW_LAYERS = ['route-arrows', 'route-head-arrows'] as const
const LIVE_ARROW_OPACITY: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 12, 0.55, 14, 0.92]

function syncRoutePreviewOpacity(target: LiveMap) {
  const dimmed = target.overviewPreview !== null
  for (const id of LIVE_ROUTE_LINE_LAYERS) {
    if (target.map.getLayer(id)) {
      target.map.setPaintProperty(id, 'line-opacity', dimmed ? 0.22 : 1)
    }
  }
  for (const id of LIVE_ROUTE_ARROW_LAYERS) {
    if (target.map.getLayer(id)) {
      target.map.setPaintProperty(id, 'icon-opacity', dimmed ? 0 : LIVE_ARROW_OPACITY)
    }
  }
}

function syncOverviewMarkers(target: LiveMap) {
  const { map, destination, overviewPreview } = target
  if (overviewPreview) {
    const stopsKey = `preview:${overviewPreview.stops.map(([x, z]) => `${x.toFixed(1)},${z.toFixed(1)}`).join(';')}`
    if (target.stops.key !== stopsKey) {
      target.stops.markers.forEach((marker) => marker.remove())
      const markers = overviewPreview.stops.map((point, index) => {
        const element = document.createElement('div')
        element.className = 'map-route-stop is-preview'
        element.textContent = String(index + 1)
        return new maplibregl.Marker({ element }).setLngLat(toLngLat(...point)).addTo(map)
      })
      target.stops = { key: stopsKey, stateKey: '', nodes: [], markers }
      target.stopLiftsLast = []
      target.labelsPlacedFor = null
    }
    destination.getElement().classList.add('is-preview')
    if (overviewPreview.destination) {
      destination.setLngLat(toLngLat(...overviewPreview.destination))
      target.destLiftLast = null
      if (!destination.getElement().isConnected) destination.addTo(map)
    } else {
      destination.remove()
    }
    target.destPreviewActive = true
    return
  }

  const { route, routeStops, routeNext } = useLive.getState()
  const stopsKey = `${route?.id ?? ''}:${routeStops.join(',')}`
  if (target.stops.key !== stopsKey) {
    target.stops.markers.forEach((marker) => marker.remove())
    const nodes: number[] = []
    const markers = route
      ? routeStops.flatMap((node, index) => {
          const point = route.nodes[node]?.position
          if (!point) return []
          nodes.push(node)
          const element = document.createElement('div')
          element.className = 'map-route-stop'
          element.textContent = String(index + 1)
          return [new maplibregl.Marker({ element }).setLngLat(toLngLat(...point)).addTo(map)]
        })
      : []
    target.stops = { key: stopsKey, stateKey: '', nodes, markers }
    target.stopLiftsLast = []
    if (currentOverview.active()) target.labelsPlacedFor = null
  }
  const nextIndex = target.stops.nodes.findIndex((node) => node >= routeNext)
  const stateKey = `${nextIndex}:${routeNext}`
  if (target.stops.stateKey !== stateKey) {
    target.stops.stateKey = stateKey
    target.stops.markers.forEach((marker, index) => {
      const el = marker.getElement()
      const node = target.stops.nodes[index]
      el.classList.toggle('is-next', index === nextIndex)
      el.classList.toggle('is-passed', node !== undefined && node < routeNext)
    })
  }
  if (target.destPreviewActive) {
    target.destPreviewActive = false
    destination.getElement().classList.remove('is-preview')
    const end = route?.nodes.at(-1)
    if (end) {
      destination.setLngLat(toLngLat(...end.position))
      target.destLiftLast = null
      if (!destination.getElement().isConnected) destination.addTo(map)
    } else {
      destination.remove()
    }
  }
}

function applyOverviewPreview(target: LiveMap) {
  const source = target.map.getSource<GeoJSONSource>(OVERVIEW_PREVIEW_SOURCE)
  const preview = target.overviewPreview
  if (source) {
    if (preview && preview.line.length >= 2) {
      source.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { dashed: preview.dashed },
            geometry: {
              type: 'LineString',
              coordinates: preview.line.map(([x, z]) => toLngLat(x, z)),
            },
          },
        ],
      })
    } else {
      source.setData(NO_LINE)
    }
  }
  syncRoutePreviewOpacity(target)
  syncOverviewMarkers(target)
  if (preview) {
    target.raised?.showRouteParts([], [], true)
  } else if (target.routeShown) {
    target.routeShown.restAfter = null
    target.routeShown.headFrom = null
  }
}

/**
 * Updates the staged multi-stop route preview on the Overview map without touching the game's active GPS.
 * Pass `null` to restore the live game route and markers.
 */
export function setOverviewRoutePreview(preview: OverviewRoutePreview | null) {
  if (!live) return
  live.overviewPreview = preview
  applyOverviewPreview(live)
  if (currentOverview.active() && !live.pressed) {
    frameCurrentRoute(live)
  }
  wakeLoop()
}

/** Clears any active Overview waypoint draft preview and restores the live game route display. */
export function clearOverviewRoutePreview() {
  setOverviewRoutePreview(null)
}

/** Reframes the active route overview once an overview HUD overlay mounts or resizes. */
export function reframeLiveOverview() {
  if (!live || !currentOverview.active() || live.pressed) return
  live.uiObstacles.dirty = true
  scheduleUiObstaclesRefresh(live)
  frameCurrentRoute(live)
  wakeLoop()
}

function frameCurrentRoute(target: LiveMap) {
  const route = useLive.getState().route
  if (!route) return
  const preview = target.overviewPreview
  const previewPoints: Point[] = preview
    ? [...preview.line, ...preview.stops, ...(preview.destination ? [preview.destination] : [])]
    : []
  const spans =
    target.routeShown?.route === route ? target.routeShown.spans : routeSpans(route.nodes, route.paths, route.shifts)
  const progress = target.progress
  const liveLine = progress
    ? [...headLine(spans, progress), ...restLine(spans, progress.span)]
    : restLine(spans, Math.max(-1, useLive.getState().routeNext - 2))
  const line = previewPoints.length >= 2 ? previewPoints : liveLine
  const truck = useLive.getState().telemetry
  const bounds = routeBounds(truck ? [[truck.x, truck.z], ...line] : line)
  if (!bounds) return
  const [[x0, z0], [x1, z1]] = bounds
  target.overviewNeedsFit = false
  const width = target.map.getContainer().clientWidth
  const rightPadding = Math.min(140, width / 4)
  const cardCover = target.interactive ? overviewCardCover(target.map) : 0
  const wantedLeft = target.interactive ? Math.max(160, width * 0.18, cardCover > 0 ? cardCover + 32 : 0) : 64
  const leftPadding = Math.min(wantedLeft, Math.max(64, width - rightPadding - 120))
  // fitBounds adds its padding to the existing camera insets. Remove the chase camera's
  // top inset first, otherwise the current-position marker is pushed against the bottom edge.
  target.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 })
  target.map.fitBounds([toLngLat(x0, z1), toLngLat(x1, z0)], {
    padding: {
      top: 72,
      bottom: 90,
      left: leftPadding,
      right: rightPadding,
    },
    bearing: 0,
    pitch: 0,
    maxZoom: 17,
    duration: reducedMotion() ? 0 : 850,
  })
}

function exitCurrentOverview(target: LiveMap) {
  currentOverview.exit()
  if (target.overviewPreview !== null) {
    target.overviewPreview = null
    applyOverviewPreview(target)
  }
  if (target.routeOverviewZoom === null) return
  target.map.stop()
  setZoomOffset(target, target.routeOverviewZoom)
  target.routeOverviewZoom = null
  target.overviewNeedsFit = false
  // Programmatic fit and manual overview zoom must not overwrite the driving zoom preference.
  target.browsedFrom = target.map.getZoom()
}

function currentRoadContext(): RoadContext | null {
  const telemetry = useLive.getState().telemetry
  if (!telemetry) return null
  return { localScale: telemetry.localScale, speedLimit: telemetry.navigationSpeedLimit }
}

function currentViewportMetrics(target: LiveMap): ViewportMetrics {
  const width = target.containerSize.width || target.map.getContainer().clientWidth
  const height = target.containerSize.height || target.map.getContainer().clientHeight
  return {
    width,
    height,
    leftOcc: target.interactive ? visualInsets.left : 0,
    rightOcc: target.interactive ? visualInsets.right : 0,
  }
}

/** Glides the map back onto the truck and exits overview without overriding the current north-up toggle or manual zoom offset. */
export function recentreLiveMap() {
  const wasOverview = currentOverview.active()
  if (live) exitCurrentOverview(live)
  if (!live || (!wasOverview && live.mode !== 'browse')) return
  glideToTruck(live)
  useMapBrowsing.setState({ browsing: false })
  wakeLoop()
}

/** Resets any manual zoom offset back to automatic dynamic viewport zoom without altering camera mode. */
export function resetZoomOffsetLiveMap() {
  if (!live) return
  setZoomOffset(live, 0, true)
  wakeLoop()
}

/**
 * User-triggered right-dock recenter action:
 * - While browsing or in route overview: returns to the truck (double-tap within 450ms also resets manual zoom offset).
 * - While already centered with a manual zoom offset: resets manual zoom offset back to 0 cleanly.
 */
export function recentreOrResetLiveMap() {
  if (!live) return
  const now = performance.now()
  const isDoubleTap = now - live.lastRecentreClickAt <= RECENTRE_DOUBLE_TAP_MS
  live.lastRecentreClickAt = now
  const wasOverview = currentOverview.active()
  if (wasOverview || live.mode === 'browse') {
    recentreLiveMap()
    if (isDoubleTap && Math.abs(live.zoomOffset) > 0.01) {
      setZoomOffset(live, 0, true)
    }
    return
  }
  if (Math.abs(live.zoomOffset) > 0.01) {
    setZoomOffset(live, 0, true)
  }
}

/** Sets the driving perspective mode (`3d-heading`, `2d-heading`, or `2d-north`) while preserving follow vs browse. */
export function setCameraMode(mode: MapCameraMode) {
  if (!live || currentOverview.active() || live.overview) return
  if (live.cameraMode !== mode) {
    live.cameraMode = mode
    live.viewDirty = true
  }
  useMapBrowsing.setState({ cameraMode: mode, northUp: mode === '2d-north' })
  if (live.mode === 'browse') {
    const truck = truckAt(samples, performance.now() - FOLLOW_DELAY_MS)
    const headingBearing = truck ? bearingOf(truck.heading) : 0
    const settings = navCameraSettings()
    const guidance = settings.autoZoom && settings.junctionZoom ? physicalGuidanceFor(useLive.getState()) : null
    const pitch =
      mode === '3d-heading'
        ? live.interactive
          ? navigationCameraFor(truck?.speed ?? 0, settings, guidance, {
              road: currentRoadContext(),
              viewport: currentViewportMetrics(live),
              cameraMode: mode,
            }).pitch
          : PITCH
        : 0
    live.map.easeTo({
      bearing: mode === '2d-north' ? 0 : headingBearing,
      pitch,
      duration: reducedMotion() ? 0 : 300,
    })
    wakeLoop()
    return
  }
  glideToTruck(live)
  wakeLoop()
}

/** Cycles the Maps app perspective through `3d-heading -> 2d-heading -> 2d-north -> 3d-heading`. */
export function cycleCameraMode(): MapCameraMode | null {
  if (!live || currentOverview.active() || live.overview) return null
  const next = nextCameraMode(live.cameraMode)
  setCameraMode(next)
  return next
}

/** Resets manual zoom offset, clears transient departure/arrival holds, exits overview/browse, and glides back to the truck's default driving view. */
export function resetCameraView() {
  if (!live) return
  if (currentOverview.active()) exitCurrentOverview(live)
  const now = performance.now()
  live.zoomController.clearTransientHolds(now)
  setZoomOffset(live, 0, true)
  live.browsedFrom = live.map.getZoom()
  glideToTruck(live)
  useMapBrowsing.setState({ browsing: false })
  wakeLoop()
}

/** Toggles between heading-up 3D chase and top-down north-up while preserving follow vs browse centering. */
export function northUpLiveMap() {
  if (!live || currentOverview.active() || live.overview) return
  setCameraMode(live.cameraMode === '2d-north' ? '3d-heading' : '2d-north')
}

function navCameraSettings(): DynamicCameraSettings {
  const { mapAutoZoom, mapZoomIntensity, mapJunctionZoom } = useCabin.getState()
  return { autoZoom: mapAutoZoom, intensity: mapZoomIntensity, junctionZoom: mapJunctionZoom }
}

/** Glides from where the map is to the following camera ([`updateCamera`]): behind the truck, or north up. */
function glideToTruck(target: LiveMap) {
  const { map } = target
  const speed = truckAt(samples, performance.now() - FOLLOW_DELAY_MS)?.speed ?? 0
  const settings = navCameraSettings()
  const road = currentRoadContext()
  const viewport = currentViewportMetrics(target)
  const effectiveMode: MapCameraMode = target.interactive ? target.cameraMode : '3d-heading'
  // A zoom the player chose while browsing (the wheel, the buttons) stays: the camera follows at it.
  if (target.mode === 'browse' && Math.abs(map.getZoom() - target.browsedFrom) > 0.01) {
    const nextOffset = target.interactive
      ? navZoomOffsetFor(map.getZoom(), speed, settings, { road, viewport, cameraMode: effectiveMode })
      : zoomOffsetFor(map.getZoom(), speed)
    setZoomOffset(target, nextOffset)
  }
  const currentPad = map.getPadding()
  const from: CameraPose = {
    center: map.getCenter().toArray() as [number, number],
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
  }
  const estimatedTargetZoom = Math.min(
    MAX_ZOOM,
    Math.max(
      MIN_ZOOM,
      (target.interactive
        ? navSpeedZoom(speed, settings, { road, viewport, cameraMode: effectiveMode })
        : zoomForSpeed(speed)) + target.zoomOffset,
    ),
  )
  const duration = reducedMotion() ? 0 : glideDurationFor(from, { zoom: estimatedTargetZoom })
  target.glide = {
    from,
    fromPadding: {
      top: currentPad.top ?? 0,
      bottom: currentPad.bottom ?? 0,
      left: currentPad.left ?? 0,
      right: currentPad.right ?? 0,
    },
    started: performance.now(),
    duration,
  }
  target.mode = 'return'
  map.scrollZoom.disable()
}

/** Zooms in (1) or out (-1) a step: the following camera closer or further, or the browsed map. */
export function zoomLiveMap(direction: 1 | -1) {
  if (!live) return
  live.touched = performance.now()
  currentOverview.touch()
  // Browsing, or with no truck to follow (none yet: the camera only follows one), the map itself zooms.
  const following = truckAt(samples, performance.now() - FOLLOW_DELAY_MS) !== null
  if (live.mode === 'browse' || !following) {
    live.map.easeTo({ zoom: live.map.getZoom() + direction, duration: 300 })
  } else {
    setZoomOffset(live, live.zoomOffset + direction, true)
  }
  wakeLoop()
}

/** Minimum interval (ms) between city-label layout passes while moving. */
const LABELS_EVERY_MS = 100

const OVERVIEW_OBSTACLE_SELECTORS = [
  '.map-tile .overview-stops-card',
  '.map-tile .map-search:not(.closing)',
  '.map-tile .nav-bottom-dock',
  '.map-tile .map-right-dock',
  '.map-tile .map-endpoint-pill',
] as const

function hideEndpointAnchor(anchor: EndpointAnchor) {
  if (anchor.shown) anchor.marker.remove()
  anchor.shown = false
  anchor.placement = 'hidden'
  anchor.city = null
  anchor.lngLat = null
}

function hideOverviewEndpoints(target: LiveMap) {
  hideEndpointAnchor(target.originAnchor)
  hideEndpointAnchor(target.destAnchor)
}

function applyEndpointAnchor(
  target: LiveMap,
  anchor: EndpointAnchor,
  resolved: { text: string; city: string | null } | null,
  lngLat: [number, number] | null,
  placement: EndpointPillPlacement,
) {
  if (!resolved || !lngLat || placement === 'hidden') {
    if (anchor.shown) {
      hideEndpointAnchor(anchor)
      target.labelsPlacedFor = null
    }
    return
  }
  let layoutChanged = false
  if (anchor.text !== resolved.text) {
    anchor.text = resolved.text
    anchor.textEl.textContent = resolved.text
    layoutChanged = true
  }
  anchor.city = resolved.city
  if (anchor.placement !== placement) {
    anchor.placement = placement
    anchor.element.classList.toggle('place-above', placement === 'above')
    anchor.element.classList.toggle('place-below', placement === 'below')
    layoutChanged = true
  }
  if (
    !anchor.lngLat ||
    Math.abs(anchor.lngLat[0] - lngLat[0]) > 1e-6 ||
    Math.abs(anchor.lngLat[1] - lngLat[1]) > 1e-6
  ) {
    anchor.lngLat = lngLat
    anchor.marker.setLngLat(lngLat)
  }
  if (!anchor.shown || !anchor.element.isConnected) {
    anchor.marker.addTo(target.map)
    anchor.shown = true
    layoutChanged = true
  }
  if (layoutChanged) {
    target.labelsPlacedFor = null
    target.uiObstacles.dirty = true
    if (currentOverview.active() || target.overview) scheduleUiObstaclesRefresh(target)
  }
}

/** Keeps the map-canvas origin and destination address pills synced while Route Overview is active. */
function syncOverviewEndpoints(target: LiveMap) {
  if (!currentOverview.active()) {
    if (target.originAnchor.shown || target.destAnchor.shown) hideOverviewEndpoints(target)
    return
  }
  const state = useLive.getState()
  const preview = target.overviewPreview
  const originPoint: Point | null =
    state.telemetry && target.puck.getElement().isConnected ? [state.telemetry.x, state.telemetry.z] : null
  const destinationPoint: Point | null = preview
    ? preview.destination
    : target.destination.getElement().isConnected
      ? (state.route?.nodes.at(-1)?.position ?? null)
      : null
  const places = getLoadedPlaces(target.data.places)
  const lang = languageOf(state.chosenLanguage ?? state.gameLanguage)
  const jobKey = state.job
    ? `${state.job.cargoLoaded ? 1 : 0}:${state.job.sourceCompany}:${state.job.sourceCity}:${state.job.destinationCompany}:${state.job.destinationCity}`
    : ''
  const destUid = state.routeTargets.at(-1)?.uid ?? ''
  const previewKey = preview
    ? preview.destination
      ? `${Math.round(preview.destination[0])},${Math.round(preview.destination[1])}`
      : 'none'
    : ''
  const originKey = originPoint ? `${Math.round(originPoint[0] / 100)},${Math.round(originPoint[1] / 100)}` : ''
  const resolveKey = `${lang}|${state.route?.id ?? ''}|${jobKey}|${destUid}|${places.length}|${previewKey}|${originKey}`
  if (resolveKey !== target.endpointResolveKey) {
    target.endpointResolveKey = resolveKey
    target.endpointResolved = resolveOverviewEndpointLabels({
      originPoint,
      destinationPoint,
      job: state.job,
      routeTargets: state.routeTargets,
      places,
      labels: target.data.labels,
      kindNames: stringsFor(lang).destinations.kinds,
      isPreview: preview !== null,
    })
  }
  const originLngLat = originPoint && target.endpointResolved.origin ? toLngLat(originPoint[0], originPoint[1]) : null
  const destLngLat =
    destinationPoint && target.endpointResolved.destination ? toLngLat(destinationPoint[0], destinationPoint[1]) : null
  const originScreen = originLngLat ? target.map.project(originLngLat) : null
  const destScreen = destLngLat ? target.map.project(destLngLat) : null
  const { originPlacement, destPlacement } = layoutEndpointPills(originScreen, destScreen)
  applyEndpointAnchor(target, target.originAnchor, target.endpointResolved.origin, originLngLat, originPlacement)
  applyEndpointAnchor(target, target.destAnchor, target.endpointResolved.destination, destLngLat, destPlacement)
}

/** Max game-scaled distance (m) at which the next waypoint shows its floating map callout pill during driving. */
const NEXT_STOP_PILL_RANGE_M = 5000

/**
 * Keeps a compact emerald callout pill above the next upcoming waypoint during active driving navigation
 * (when approaching within range or visibly in the viewport), matching `.map-endpoint-pill` styling.
 */
function syncNavNextStopPill(target: LiveMap) {
  if (!target.interactive || currentOverview.active() || target.overview || target.overviewPreview) {
    if (target.nextStopAnchor.shown) hideEndpointAnchor(target.nextStopAnchor)
    return
  }
  const state = useLive.getState()
  const { route, telemetry } = state
  const distanceLeft = effectiveNavigationDistance(state)
  if (!route || !telemetry || distanceLeft <= 0) {
    if (target.nextStopAnchor.shown) hideEndpointAnchor(target.nextStopAnchor)
    return
  }
  const targets = rawTargetsOf(state)
  if (targets.length <= 1) {
    if (target.nextStopAnchor.shown) hideEndpointAnchor(target.nextStopAnchor)
    return
  }
  const intermediates = targets.slice(0, targets.length - 1)
  const game =
    gameGuidanceDistancesOf(state) ?? (route.distances.length > 0 ? { distances: route.distances, distanceLeft } : null)
  if (!game || game.distanceLeft <= 0) {
    if (target.nextStopAnchor.shown) hideEndpointAnchor(target.nextStopAnchor)
    return
  }

  let match: { target: (typeof intermediates)[number]; number: number; nodeIndex: number; distance: number } | null =
    null
  for (let i = 0; i < intermediates.length; i++) {
    const item = intermediates[i]
    if (item.nodeIndex === null || item.nodeIndex < state.routeNext) continue
    const rem = game.distances[item.nodeIndex]
    if (rem === undefined || !Number.isFinite(rem)) continue
    const dist = game.distanceLeft - rem
    if (dist <= 0) continue
    match = { target: item, number: i + 1, nodeIndex: item.nodeIndex, distance: dist }
    break
  }
  if (!match) {
    if (target.nextStopAnchor.shown) hideEndpointAnchor(target.nextStopAnchor)
    return
  }

  const point = route.nodes[match.nodeIndex]?.position ?? match.target.position
  const lngLat = toLngLat(point[0], point[1])
  const screen = target.map.project(lngLat)
  const { width, height } = target.containerSize
  const inView =
    width > 0 && height > 0 && screen.x >= 40 && screen.x <= width - 40 && screen.y >= 40 && screen.y <= height - 40
  if (!inView || (match.distance > NEXT_STOP_PILL_RANGE_M && target.map.getZoom() < 12.5)) {
    if (target.nextStopAnchor.shown) hideEndpointAnchor(target.nextStopAnchor)
    return
  }

  const places = getLoadedPlaces(target.data.places)
  const lang = languageOf(state.chosenLanguage ?? state.gameLanguage)
  const words = stringsFor(lang)
  const resolveKey = `${lang}|${route.id}|${match.target.uid}|${match.nodeIndex}|${places.length}`
  if (resolveKey !== target.nextStopResolveKey) {
    target.nextStopResolveKey = resolveKey
    const meta = resolveTargetPlaceMeta(match.target, false, indexPlacesByNode(places), target.data.labels, words)
    target.nextStopTitle = meta.title
  }
  const distText = formatTripDistance(match.distance, words.decimal, state.mph)
  const labelText = target.nextStopTitle
    ? `${match.number} · ${target.nextStopTitle} · ${distText}`
    : `${match.number} · ${distText}`
  applyEndpointAnchor(target, target.nextStopAnchor, { text: labelText, city: null }, lngLat, 'above')
}

function overviewRouteSampleOf(target: LiveMap): readonly Point[] {
  const preview = target.overviewPreview
  if (preview && preview.line.length >= 2) {
    const first = preview.line[0]
    const last = preview.line[preview.line.length - 1]
    const key = `preview:${preview.line.length}:${Math.round(first[0])},${Math.round(first[1])}:${Math.round(last[0])},${Math.round(last[1])}`
    if (target.overviewRouteSample?.key !== key) {
      target.overviewRouteSample = { key, points: sampleRoutePoints(preview.line) }
    }
    return target.overviewRouteSample.points
  }
  const { route, routeNext } = useLive.getState()
  if (!route || route.nodes.length === 0) return []
  const start = Math.max(0, Math.min(routeNext, route.nodes.length - 1))
  const key = `route:${route.id}:${Math.floor(start / 10)}:${route.nodes.length}`
  if (target.overviewRouteSample?.key !== key) {
    const remaining: Point[] = []
    for (let i = start; i < route.nodes.length; i++) remaining.push(route.nodes[i].position)
    target.overviewRouteSample = { key, points: sampleRoutePoints(remaining) }
  }
  return target.overviewRouteSample.points
}

/** Measures static DOM overlay obstacle boxes outside the rAF hot loop and caches them on `target`. */
function scheduleUiObstaclesRefresh(target: LiveMap) {
  if (target.uiObstacles.timer !== null) return
  target.uiObstacles.timer = setTimeout(() => {
    target.uiObstacles.timer = null
    if (live !== target) return
    const container = target.map.getContainer()
    const box = container.getBoundingClientRect()
    const boxes: LabelBox[] = []
    if (box.width > 0 && box.height > 0) {
      const scaleX = (target.containerSize.width || container.clientWidth) / box.width
      const scaleY = (target.containerSize.height || container.clientHeight) / box.height
      for (const selector of OVERVIEW_OBSTACLE_SELECTORS) {
        for (const el of document.querySelectorAll(selector)) {
          const rect = el.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) continue
          const w = rect.width * scaleX
          const h = rect.height * scaleY
          const x = (rect.left - box.left) * scaleX + w / 2
          const y = (rect.top - box.top) * scaleY + h / 2
          boxes.push({ x, y, width: w, height: h })
        }
      }
    }
    target.uiObstacles.boxes = boxes
    target.uiObstacles.dirty = false
    target.labelsPlacedFor = null
    wakeLoop()
  }, 0)
}

function overviewObstacles(target: LiveMap): LabelBox[] {
  const { map, puck, destination, stops } = target
  const obstacles: LabelBox[] = []
  if (puck.getElement().isConnected) {
    const p = map.project(puck.getLngLat())
    obstacles.push({ x: p.x, y: p.y, width: 64, height: 64 })
  }
  if (destination.getElement().isConnected) {
    const d = map.project(destination.getLngLat())
    obstacles.push({ x: d.x, y: d.y, width: 54, height: 54 })
  }
  for (const marker of stops.markers) {
    if (!marker.getElement().isConnected) continue
    const s = map.project(marker.getLngLat())
    obstacles.push({ x: s.x, y: s.y, width: 42, height: 42 })
  }
  if (target.uiObstacles.dirty) scheduleUiObstaclesRefresh(target)
  for (let i = 0; i < target.uiObstacles.boxes.length; i++) {
    obstacles.push(target.uiObstacles.boxes[i])
  }
  return obstacles
}

/**
 * Feeds the MapLibre `city-labels` symbol layer with the single-line localized city names that fit:
 * - At street level (`zoom >= CITY_LABEL_MAX_ZOOM`), clears the layer completely so city-center POIs,
 *   companies, and garages are never blocked by floating city names.
 * - At regional/mid zooms, selects non-overlapping cities in population order (boosting route-corridor
 *   cities in Overview mode and deduplicating endpoint pills), so MapLibre's collision engine places city
 *   names first and automatically hides colliding road shields and POI icons beneath them.
 */
function showLabels(target: LiveMap, now: number) {
  const { map, labels, labelGrid } = target
  const source = map.getSource<GeoJSONSource>(CITY_LABELS_SOURCE)
  if (!source) return
  if (target.labelsPlacedFor !== null && now - target.labelsPlacedAt < LABELS_EVERY_MS) return
  const zoom = map.getZoom()
  if (zoom >= CITY_LABEL_MAX_ZOOM) {
    if (target.cityLabelsKey !== 'hidden') {
      source.setData(NO_LINE)
      target.cityLabelsKey = 'hidden'
    }
    target.labelsPlacedFor = 'hidden'
    target.labelsPlacedAt = now
    return
  }
  const overviewActive = currentOverview.active()
  const declutter = overviewActive || target.overview
  const centre = map.getCenter().toArray() as [number, number]
  const width = target.containerSize.width || map.getContainer().clientWidth
  const height = target.containerSize.height || map.getContainer().clientHeight
  const scale = nameScale()
  // Quantize view coordinates (~50m centre, 0.05 zoom, 1.5° bearing, 1° pitch) so gentle camera damping
  // does not trigger full O(N) projection passes on every single frame.
  const view = `${declutter ? 'ov' : 'dr'} ${target.painted} ${scale.toFixed(2)} ${Math.round(centre[0] * 2000)},${Math.round(centre[1] * 2000)} ${Math.round(zoom * 20)} ${Math.round(map.getBearing() / 1.5)} ${Math.round(map.getPitch())} ${Math.round(width)}x${Math.round(height)}`
  if (view === target.labelsPlacedFor) return
  target.labelsPlacedFor = view
  target.labelsPlacedAt = now
  const range = labelRange(zoom, width)
  const [cx, cz] = fromLngLat(centre[0], centre[1])
  const minCellX = Math.floor((cx - range) / LABEL_CELL_METRES)
  const maxCellX = Math.floor((cx + range) / LABEL_CELL_METRES)
  const minCellZ = Math.floor((cz - range) / LABEL_CELL_METRES)
  const maxCellZ = Math.floor((cz + range) / LABEL_CELL_METRES)
  let candidateIndices: number[] = []
  for (let gx = minCellX; gx <= maxCellX; gx++) {
    for (let gz = minCellZ; gz <= maxCellZ; gz++) {
      const bucket = labelGrid.get(`${gx},${gz}`)
      if (bucket) {
        for (let i = 0; i < bucket.length; i++) candidateIndices.push(bucket[i])
      }
    }
  }
  // Preserve importance order (labels are sorted descending by population), then boost cities along the route.
  candidateIndices.sort((a, b) => a - b)
  if (overviewActive) {
    candidateIndices = prioritizeRouteLabels(
      candidateIndices,
      (index) => labels[index].world,
      overviewRouteSampleOf(target),
      OVERVIEW_ROUTE_CORRIDOR_METRES,
    )
  }
  const dedupAnchors: { city: string; x: number; y: number }[] = []
  if (overviewActive) {
    for (const anchor of [target.originAnchor, target.destAnchor]) {
      if (!anchor.shown || !anchor.city || !anchor.lngLat) continue
      const projected = map.project(anchor.lngLat)
      dedupAnchors.push({ city: anchor.city.toLowerCase(), x: projected.x, y: projected.y })
    }
  }
  const compactScale = OVERVIEW_LABEL_SIZE / LABEL_SIZE
  const boxes = candidateIndices.map((index) => {
    const label = labels[index]
    if (metresBetween(centre, label.at) > range) return null
    if (label.width === null || label.height === null) {
      const dims = target.measureLabel(label)
      label.width = dims.width
      label.height = dims.height
    }
    const { x, y } = map.project(label.at)
    if (dedupAnchors.length > 0) {
      const shownName = label.text.toLowerCase()
      const nativeName = label.native.toLowerCase()
      for (let i = 0; i < dedupAnchors.length; i++) {
        const anchor = dedupAnchors[i]
        if (
          (shownName === anchor.city || nativeName === anchor.city) &&
          Math.hypot(x - anchor.x, y - anchor.y) < OVERVIEW_ENDPOINT_DEDUP_PX
        ) {
          return null
        }
      }
    }
    const boxW = declutter ? label.width * compactScale : label.width
    const boxH = declutter ? label.height * compactScale : label.height
    if (declutter) {
      if (x < boxW / 2 + 12 || x > width - boxW / 2 - 12 || y < boxH / 2 + 12 || y > height - boxH / 2 - 12) {
        return null
      }
    } else if (x < -boxW || x > width + boxW || y < -boxH || y > height + boxH) {
      return null
    }
    return { x, y, width: boxW, height: boxH }
  })
  const keptLocal = declutter
    ? placeLabels(boxes, OVERVIEW_LABEL_GAP, overviewObstacles(target), OVERVIEW_LABEL_MAX)
    : placeLabels(boxes, LABEL_GAP, [], LABEL_MAX)
  const selectedIndices: number[] = []
  for (const localIndex of keptLocal) {
    selectedIndices.push(candidateIndices[localIndex])
  }
  const variant = declutter ? 'overview' : 'default'
  const nextKey = `${variant}|${target.painted}|${scale.toFixed(2)}|${selectedIndices.join(',')}`
  if (nextKey === target.cityLabelsKey) return
  target.cityLabelsKey = nextKey
  source.setData({
    type: 'FeatureCollection',
    features: selectedIndices.map((index, rank) => {
      const label = labels[index]
      return {
        type: 'Feature',
        properties: {
          image: cityLabelIconName(label.text, variant, target.painted, scale),
          rank,
        },
        geometry: {
          type: 'Point',
          coordinates: label.at,
        },
      }
    }),
  })
}

/** A unit direction on the ground (x east, z south) for a compass bearing (degrees). */
function along(bearing: number): Point {
  const radians = (bearing * Math.PI) / 180
  return [Math.sin(radians), -Math.cos(radians)]
}

/** A route source's data. */
type LineData = Parameters<GeoJSONSource['setData']>[0]

const NO_LINE: LineData = { type: 'FeatureCollection', features: [] }

/** The route line, in its stretches `lines`. */
function linesOf(lines: Point[][]): LineData {
  if (lines.length === 0) return NO_LINE
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'MultiLineString', coordinates: lines.map((line) => line.map(([x, z]) => toLngLat(x, z))) },
  }
}

/** How often the canopies over the truck are looked for, ms. */
const CANOPIES_EVERY_MS = 800
/** Minimum squared movement distance (4 m) before re-querying source features when tiles haven't changed. */
const CANOPIES_MIN_DIST_SQ = 16

/**
 * Leaves the canopies the truck is under out of the raised buildings, and every other one in (owner
 * 2026-10-22: a filling station's or a border crossing's roof would cover the truck). From the tiles loaded;
 * the layer's filter changed only when they change.
 */
function syncCanopies(target: LiveMap, now: number) {
  const { canopies, map } = target
  if (!useCabin.getState().mapBuildings || map.getZoom() < BUILDING_RISE_ZOOMS[0]) return
  if (now - canopies.at < CANOPIES_EVERY_MS || !map.getLayer(BUILDING_LAYER)) return
  const truck = samples.at(-1)
  if (!truck) return
  if (!canopies.tilesDirty && Number.isFinite(canopies.lastX) && Number.isFinite(canopies.lastZ)) {
    const dx = truck.x - canopies.lastX
    const dz = truck.z - canopies.lastZ
    if (dx * dx + dz * dz < CANOPIES_MIN_DIST_SQ) {
      canopies.at = now
      return
    }
  }
  canopies.at = now
  canopies.lastX = truck.x
  canopies.lastZ = truck.z
  canopies.tilesDirty = false
  const found = map.querySourceFeatures(MAP_SOURCE, {
    sourceLayer: 'building',
    filter: ['==', ['get', 'kind'], 'canopy'],
  })
  const shapes: Canopy[] = found.flatMap((feature) => {
    const id = feature.properties?.id
    const geometry = feature.geometry
    if (typeof id !== 'number') return []
    if (geometry.type === 'Polygon') return [{ id, rings: geometry.coordinates as [number, number][][] }]
    if (geometry.type === 'MultiPolygon') {
      return geometry.coordinates.map((rings: number[][][]) => ({ id, rings: rings as [number, number][][] }))
    }
    return []
  })
  const hidden = canopiesOver(shapes, toLngLat(truck.x, truck.z))
  const key = hidden.join(',')
  if (key === canopies.hidden) return
  canopies.hidden = key
  map.setFilter(BUILDING_LAYER, buildingFilter(hidden))
}

/**
 * Draws the game's GPS route (route.ts) as it changes, and the part ahead of the truck as it moves: the
 * rest of the route only when the truck reaches its next span, the head (to the end of the truck's span)
 * every half metre, so a parked truck leaves the map idle. Until the style has loaded, its sources aren't
 * there, and the next frame tries again.
 */
function syncRoute(target: LiveMap, now: number) {
  const { map, destination } = target
  const rest = map.getSource<GeoJSONSource>(ROUTE_SOURCE)
  const head = map.getSource<GeoJSONSource>(ROUTE_HEAD_SOURCE)
  target.progress = null
  if (currentOverview.active() && effectiveNavigationDistance(useLive.getState()) <= 0) {
    recentreLiveMap()
  }
  if (!rest || !head) return
  const { route, routeNext } = useLive.getState()
  syncOverviewMarkers(target)
  if (target.routeShown?.route !== route) {
    target.routeShown = {
      route,
      spans: route ? routeSpans(route.nodes, route.paths, route.shifts) : [],
      restAfter: null,
      headFrom: null,
      heights: new Map(),
      heightsFor: null,
      restRaised: [],
      headRaised: [],
    }
    if (currentOverview.active()) target.overviewNeedsFit = true
    const end = route?.nodes.at(-1)
    if (end) {
      if (!target.overviewPreview) {
        destination.setLngLat(toLngLat(...end.position))
        target.destLiftLast = null
        if (!destination.getElement().isConnected) destination.addTo(map)
      }
    } else {
      rest.setData(NO_LINE)
      head.setData(NO_LINE)
      target.raised?.showRouteParts([], [], true)
      destination.remove()
    }
  }
  const shown = target.routeShown
  // The raised roads the route is on come and go with the tiles round the view.
  if (route && target.raised && shown.heightsFor !== target.raised.tilesChanged()) {
    shown.heightsFor = target.raised.tilesChanged()
    shown.heights = routeHeights(shown.spans, route.heights, target.raised.surfaceAt)
    shown.restAfter = null
    shown.headFrom = null
  }
  const truck = truckAt(samples, now - FOLLOW_DELAY_MS)
  // The way the truck faces, on the ground (x east, z south), from its compass bearing.
  const facing = truck && along(bearingOf(truck.heading))
  const found = route && truck ? progressOf(shown.spans, routeNext, [truck.x, truck.z], facing ?? undefined) : null
  // Short of the route's start, the line runs from the truck to it, and the truck is shown where it is.
  const approach = found && truck && facing ? approachLine(shown.spans, found, [truck.x, truck.z], facing) : null
  target.progress = found && truck && approach ? { ...found, at: [truck.x, truck.z], distance: 0 } : found
  const progress = target.progress
  if (!progress) return
  if (currentOverview.active() && target.overviewNeedsFit && !target.pressed && now - target.touched > 300)
    frameCurrentRoute(target)
  const { heights } = shown
  let restChanged = false
  if (progress.span !== shown.restAfter) {
    const { flat, raised } = cutRaised(restLine(shown.spans, progress.span), (point) => heights.get(point) ?? 0)
    rest.setData(linesOf(flat))
    shown.restRaised = raised
    shown.restAfter = progress.span
    shown.headFrom = null
    restChanged = true
  }
  const moved = shown.headFrom
    ? Math.hypot(progress.at[0] - shown.headFrom[0], progress.at[1] - shown.headFrom[1])
    : Infinity
  const moveThreshold = Math.max(ROUTE_HEAD_STEP, 1 / pixelsPerMetre(map.getZoom()))
  const headDue = restChanged || !shown.headFrom || now - (shown.headAt ?? 0) >= 100
  if (moved >= moveThreshold && headDue) {
    const line = approach ? [...approach, ...shown.spans[0].slice(1)] : headLine(shown.spans, progress)
    const atHeight = heightOnSpan(shown.spans[progress.span], progress, heights)
    const { flat, raised } = cutRaised(line, (point) => (point === progress.at ? atHeight : (heights.get(point) ?? 0)))
    head.setData(linesOf(flat))
    shown.headRaised = raised
    shown.headFrom = progress.at
    shown.headAt = now
    if (!target.overviewPreview) {
      target.raised?.showRouteParts(shown.headRaised, shown.restRaised, restChanged)
    }
  }
}

function nextPhysicalStopDistance(state: LiveState): number | null {
  if (!state.route || state.routeStops.length === 0) return null
  const phys = guidanceDistancesOf(state)
  if (!phys) return null
  for (const stop of state.routeStops) {
    if (stop < state.routeNext) continue
    const rem = phys.distances[stop]
    if (rem === undefined) continue
    const dist = phys.distanceLeft - rem
    if (dist >= 0) return dist
  }
  return null
}

function updateCamera(target: LiveMap, now: number, dt: number) {
  const truck = truckAt(samples, now - FOLLOW_DELAY_MS)
  const { map, puck } = target
  if (!truck) return

  // The puck goes with the truck whatever the camera does: on the route, in the middle of its road.
  const shown: Point = target.progress ? snapToRoute(target.progress, [truck.x, truck.z]) : [truck.x, truck.z]
  const position = toLngLat(...shown)
  const bearing = bearingOf(truck.heading)
  let liftX = 0
  let liftY = 0
  if (target.raised) {
    // On a raised road, up there with it. Eased: a point off a road's edge isn't a drop.
    const surface = target.raised.surfaceAt(shown[0], shown[1], truck.y, TRUCK_ON_SURFACE)
    target.puckHeight += ((surface?.drawn ?? 0) - target.puckHeight) * Math.min(dt / PUCK_RISE_MS, 1)
    ;[liftX, liftY] = target.raised.screenLift(shown[0], shown[1], target.puckHeight, target.containerSize)
    // The flag at the end of the route too, on the road the route ends on.
    const end = target.routeShown?.spans.at(-1)?.at(-1)
    if (end) {
      const [dx, dy] = target.raised.screenLift(
        end[0],
        end[1],
        target.routeShown?.heights.get(end) ?? 0,
        target.containerSize,
      )
      const prevDest = target.destLiftLast
      if (!prevDest || Math.abs(prevDest.x - dx) >= 0.05 || Math.abs(prevDest.y - dy) >= 0.05) {
        target.destination.setOffset([dx, dy])
        target.destLiftLast = { x: dx, y: dy }
      }
    }
    // Intermediate waypoint markers too, lifted onto raised roads when present.
    if (!target.overviewPreview && target.routeShown && target.stops.nodes.length > 0) {
      const shownRoute = target.routeShown
      const nextStopIdx = target.stops.nodes.findIndex((node) => node >= useLive.getState().routeNext)
      for (let i = 0; i < target.stops.markers.length; i++) {
        const node = target.stops.nodes[i]
        const stopPoint = shownRoute.spans[node]?.[0] ?? shownRoute.route?.nodes[node]?.position
        if (!stopPoint) continue
        const [sx, sy] = target.raised.screenLift(
          stopPoint[0],
          stopPoint[1],
          shownRoute.heights.get(stopPoint) ?? 0,
          target.containerSize,
        )
        const prevLift = target.stopLiftsLast[i]
        if (!prevLift || Math.abs(prevLift.x - sx) >= 0.05 || Math.abs(prevLift.y - sy) >= 0.05) {
          target.stops.markers[i].setOffset([sx, sy])
          target.stopLiftsLast[i] = { x: sx, y: sy }
          if (i === nextStopIdx && target.nextStopAnchor.shown) {
            target.nextStopAnchor.marker.setOffset([sx, sy])
          }
        }
      }
    }
  }
  const prevPuck = target.puckLast
  const connected = puck.getElement().isConnected
  if (
    !prevPuck ||
    !connected ||
    Math.abs(prevPuck.lng - position[0]) >= 1e-7 ||
    Math.abs(prevPuck.lat - position[1]) >= 1e-7 ||
    Math.abs(prevPuck.bearing - bearing) >= 0.05
  ) {
    puck.setLngLat(position).setRotation(bearing)
  }
  if (
    target.raised &&
    (!prevPuck || Math.abs(prevPuck.liftX - liftX) >= 0.05 || Math.abs(prevPuck.liftY - liftY) >= 0.05)
  ) {
    puck.setOffset([liftX, liftY])
  }
  if (!prevPuck) {
    target.puckLast = { lng: position[0], lat: position[1], bearing, liftX, liftY }
  } else {
    prevPuck.lng = position[0]
    prevPuck.lat = position[1]
    prevPuck.bearing = bearing
    prevPuck.liftX = liftX
    prevPuck.liftY = liftY
  }
  if (!connected) puck.addTo(map)
  syncPuckCompassLabels(target)
  syncPuckCompassRotation(target, bearing, map.getBearing())

  if (target.mode === 'browse') {
    if (!target.pressed && !target.overview && !currentOverview.active() && now - target.touched > AUTO_RECENTRE_MS)
      recentreLiveMap()
    return
  }

  const liveState = useLive.getState()
  const telemetry = liveState.telemetry
  const settings = navCameraSettings()
  const effectiveMode: MapCameraMode = target.interactive ? target.cameraMode : '3d-heading'
  const isNorthUp = effectiveMode === '2d-north'
  const viewport = currentViewportMetrics(target)
  const guidance = target.interactive && settings.autoZoom ? physicalGuidanceFor(liveState) : null
  const road: RoadContext | null = telemetry
    ? { localScale: telemetry.localScale, speedLimit: telemetry.navigationSpeedLimit }
    : null
  const activeRouteId = liveState.route && effectiveNavigationDistance(liveState) > 0 ? liveState.route.id : null
  const zoomStep = target.zoomController.step({
    now,
    dt,
    speed: truck.speed,
    gear: telemetry?.gear,
    parkingBrake: telemetry?.parkingBrake,
    bearing,
    position: shown,
    currentZoom: target.camera?.zoom ?? map.getZoom(),
    interactive: target.interactive,
    settings,
    cameraMode: effectiveMode,
    routeId: activeRouteId,
    routeStopCount: activeRouteId !== null ? liveState.routeStops.length : 0,
    nextStopDistance: activeRouteId !== null ? nextPhysicalStopDistance(liveState) : null,
    guidance,
    road,
    viewport,
    zoomOffset: target.zoomOffset,
  })
  const zoom = zoomStep.targetZoom
  // 3D heading-up: facing travel direction with dynamic pitch, truck at lower third (66%).
  // 2D heading-up: flat top-down facing travel direction, truck at lower third (66%).
  // 2D north-up: flat top-down facing north, vertically centered (50%) while preserving horizontal visual center.
  const wanted =
    effectiveMode === '2d-north'
      ? { bearing: 0, pitch: 0 }
      : effectiveMode === '2d-heading'
        ? { bearing, pitch: 0 }
        : { bearing, pitch: zoomStep.targetPitch }
  const wantedPadding = visualCenterPadding({
    width: viewport.width,
    height: viewport.height,
    leftOcc: viewport.leftOcc,
    rightOcc: viewport.rightOcc,
    northUp: isNorthUp,
    puckFromTop: PUCK_FROM_TOP,
  })

  if (target.mode === 'return' && target.glide) {
    // Towards where the following camera is now (the truck moves on while it glides).
    const t = target.glide.duration <= 0 ? 1 : (now - target.glide.started) / target.glide.duration
    const eased = easeInOut(t)
    const towards = { center: position, zoom, bearing: wanted.bearing, pitch: wanted.pitch }
    const pad = blendPadding(target.glide.fromPadding, wantedPadding, eased)
    moveCamera(map, blendPose(target.glide.from, towards, eased), pad)
    if (t >= 1) {
      follow(target)
      target.camera = { bearing: wanted.bearing, zoom, pitch: wanted.pitch, padding: wantedPadding }
    }
    return
  }

  const dampAxis = (cur: number, dst: number) => {
    const next = reducedMotion() ? dst : damp(cur, dst, dt, PADDING_TAU_MS)
    return Math.abs(next - dst) < 0.1 ? dst : next
  }
  target.camera = target.camera
    ? {
        bearing: dampBearing(target.camera.bearing, wanted.bearing, dt, BEARING_TAU_MS),
        zoom: damp(target.camera.zoom, zoom, dt, zoomStep.zoomTauMs),
        pitch: target.interactive ? damp(target.camera.pitch, wanted.pitch, dt, zoomStep.pitchTauMs) : wanted.pitch,
        padding: {
          top: dampAxis(target.camera.padding.top, wantedPadding.top),
          bottom: dampAxis(target.camera.padding.bottom, wantedPadding.bottom),
          left: dampAxis(target.camera.padding.left, wantedPadding.left),
          right: dampAxis(target.camera.padding.right, wantedPadding.right),
        },
      }
    : { bearing: wanted.bearing, zoom, pitch: wanted.pitch, padding: wantedPadding }
  // Held still while a button is down, so a drag can start (moving the camera cancels it).
  if (target.pressed) return
  const pose = {
    center: position,
    bearing: target.camera.bearing,
    zoom: target.camera.zoom,
    pitch: target.camera.pitch,
  }
  moveCamera(map, pose, target.camera.padding)
}

/**
 * Moves the map to `pose`, unless it's there already: every move draws the whole map again, so a parked
 * truck (and a camera that has settled) leaves the map, and the GPU the game shares, idle.
 */
function moveCamera(map: maplibregl.Map, pose: CameraPose, padding: CameraPadding) {
  const current = {
    center: map.getCenter().toArray() as [number, number],
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    pitch: map.getPitch(),
  }
  if (samePose(current, pose) && samePadding(map.getPadding(), padding)) return
  map.jumpTo({ ...pose, padding })
  if (live) live.lastCameraMovedAt = performance.now()
  tellZoom(pose.zoom)
}

// Development: when this module is replaced (Vite hot reload), the old map goes with it, so a new one
// doesn't land on top.
import.meta.hot?.dispose(() => {
  disposeLiveMap()
  stopReducedMotion?.()
  stopReducedMotion = null
  reducedMotionQuery = null
})

/** Resource state for the host's performance sample, without creating a map. */
export function mapResourceResident(): boolean {
  return live !== null
}
