import type {
  DataDrivenPropertyValueSpecification,
  ExpressionSpecification,
  GeoJSONSourceSpecification,
  LayerSpecification,
  StyleSpecification,
} from 'maplibre-gl'
import { pixelsPerMetre, toLngLat } from '../../cabin/maps/projection'
import { approachLine, headLine, type Point, type Progress, progressOf, type Spans } from '../../cabin/maps/route'
import { loadSeaTiles, seaTilesUrl } from '../../cabin/maps/seaTiles'

const MAPS_ORIGIN = 'https://westplay.maps'
const BEYOND_REACH = 20
const SURFACE_MIN_ZOOM = 13
const SURFACE_MAX_ZOOM = 15
const SURFACE_ROADS_ZOOM = SURFACE_MAX_ZOOM
const LINES_FADE = 0.5
const ROAD_LEVELS = 4

export const CLUSTER_MAP_SOURCE = 'cluster-map'
export const CLUSTER_SURFACE_SOURCE = 'cluster-surface'
export const CLUSTER_BEYOND_SOURCE = 'cluster-beyond'
export const CLUSTER_WORLD_SOURCE = 'cluster-world'
export const CLUSTER_ROUTE_REST_SOURCE = 'cluster-route'
export const CLUSTER_ROUTE_SOURCE = CLUSTER_ROUTE_REST_SOURCE
export const CLUSTER_ROUTE_HEAD_SOURCE = 'cluster-route-head'
export const CLUSTER_ROUTE_FILL_LAYER = 'cluster-route-fill'
export const CLUSTER_ROUTE_HEAD_FILL_LAYER = 'cluster-route-head-fill'

export interface ClusterMapManifest {
  tiles: string
  surfaces: string | null
  minzoom: number
  maxzoom: number
  bounds: [number, number, number, number]
  world: {
    url: string
    bounds: [number, number, number, number]
  } | null
  centre: [number, number]
}

interface RawMapManifest {
  tiles?: string
  seaTiles?: string
  surfaces?: string
  minzoom?: number
  maxzoom?: number
  bounds?: [number, number, number, number]
  world?: { file?: string; bounds?: [number, number, number, number] } | null
  centre?: [number, number]
}

const manifestCache = new Map<string, Promise<ClusterMapManifest | null>>()

/** Loads `map.json` for a host-served map folder and registers its `westplay-sea://` index if present. */
export function loadClusterMapManifest(
  folder: string,
  built: number | null,
  fetcher: typeof fetch = fetch,
): Promise<ClusterMapManifest | null> {
  const key = `${folder}#${built ?? ''}`
  const cached = manifestCache.get(key)
  if (cached) return cached

  const base = `${MAPS_ORIGIN}/${encodeURIComponent(folder)}`
  const pending = fetcher(`${base}/map.json`, { cache: 'no-store' })
    .then((response) => (response.ok ? (response.json() as Promise<RawMapManifest>) : null))
    .then(async (raw): Promise<ClusterMapManifest | null> => {
      if (!raw || !Array.isArray(raw.bounds) || raw.bounds.length !== 4) return null
      const tilesFolder = `${base}/${raw.tiles ?? 'tiles'}`
      if (raw.seaTiles) {
        await loadSeaTiles(tilesFolder, `${base}/${raw.seaTiles}`)
      }
      return {
        tiles: raw.seaTiles ? seaTilesUrl(tilesFolder) : `${tilesFolder}/{z}/{x}/{y}.pbf`,
        surfaces: raw.surfaces ? `${base}/${raw.surfaces}/{z}/{x}/{y}.pbf` : null,
        minzoom: typeof raw.minzoom === 'number' ? raw.minzoom : 4,
        maxzoom: typeof raw.maxzoom === 'number' ? raw.maxzoom : 14,
        bounds: raw.bounds,
        world:
          raw.world?.file && Array.isArray(raw.world.bounds) && raw.world.bounds.length === 4
            ? { url: `${base}/${raw.world.file}`, bounds: raw.world.bounds }
            : null,
        centre: Array.isArray(raw.centre) && raw.centre.length === 2 ? raw.centre : [0, 0],
      }
    })
    .catch(() => null)

  // Allow retry on transient load failures while keeping successful manifests warm across view switches.
  void pending.then((resolved) => {
    if (!resolved) manifestCache.delete(key)
  })
  manifestCache.set(key, pending)
  return pending
}

/** Clears cached manifests (used in tests). */
export function clearClusterMapManifestCache(): void {
  manifestCache.clear()
}

type DrawnRoadClass = 'minor' | 'local' | 'trunk' | 'motorway'

const ROAD_CLASSES: readonly DrawnRoadClass[] = ['minor', 'local', 'trunk', 'motorway']

const CLUSTER_PALETTE = {
  ground: '#080b10',
  water: '#091b2c',
  areas: ['#0d121b', '#101722', '#161f2e', '#0b211b'] as const,
  service: '#101824',
  rail: '#243144',
  tunnel: '#121a26',
  bridgeEdge: '#2e3d54',
  roads: {
    minor: { fill: '#212b3a', casing: '#05080d' },
    local: { fill: '#2a374a', casing: '#05080d' },
    trunk: { fill: '#374861', casing: '#060a10' },
    motorway: { fill: '#475e7e', casing: '#070b12' },
  } as Record<DrawnRoadClass, { fill: string; casing: string }>,
}

const CLASS_WIDTHS: Record<DrawnRoadClass, [zoom: number, pixels: number][]> = {
  motorway: [
    [10, 2.2],
    [13, 3.8],
    [15, 7.5],
    [16, 10.5],
    [17, 14.5],
    [18, 20],
  ],
  trunk: [
    [10, 1.6],
    [13, 3.1],
    [15, 6.2],
    [16, 8.8],
    [17, 12.2],
    [18, 17],
  ],
  local: [
    [10, 0.7],
    [13, 1.8],
    [15, 4.6],
    [16, 7.2],
    [17, 10.2],
    [18, 14],
  ],
  minor: [
    [10, 0.4],
    [13, 1.1],
    [15, 3.2],
    [16, 5.2],
    [17, 7.6],
    [18, 11],
  ],
}

const TYPICAL_WIDTH: Record<DrawnRoadClass, number> = {
  motorway: 16,
  trunk: 12,
  local: 8,
  minor: 6,
}

const IN_TUNNEL: ExpressionSpecification = ['==', ['coalesce', ['get', 'tunnel'], false], true]

function beyondArea([west, south, east, north]: [number, number, number, number]): GeoJSONSourceSpecification['data'] {
  const [w, s, e, n] = [west - BEYOND_REACH, south - BEYOND_REACH, east + BEYOND_REACH, north + BEYOND_REACH]
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [w, s],
          [e, s],
          [e, n],
          [w, n],
          [w, s],
        ],
        [
          [west, south],
          [west, north],
          [east, north],
          [east, south],
          [west, south],
        ],
      ],
    },
  }
}

function roadWidth(roadClass: DrawnRoadClass, extra: number): DataDrivenPropertyValueSpecification<number> {
  const widthExpr: ExpressionSpecification = ['coalesce', ['get', 'width'], TYPICAL_WIDTH[roadClass]]
  const lanes: ExpressionSpecification = [
    'min',
    1.2,
    ['max', 0.55, ['sqrt', ['/', widthExpr, TYPICAL_WIDTH[roadClass]]]],
  ]
  const stops = CLASS_WIDTHS[roadClass].flatMap(([zoom, pixels]) => [
    zoom,
    ['+', ['max', ['*', pixels, lanes], ['*', widthExpr, pixelsPerMetre(zoom)]], extra] as ExpressionSpecification,
  ])
  return ['interpolate', ['exponential', 2], ['zoom'], ...stops] as ExpressionSpecification
}

function roadLevelLayers(level: number, hasSurfaces: boolean): LayerSpecification[] {
  const filter = (roadClass: DrawnRoadClass): ExpressionSpecification => [
    'all',
    ['==', ['get', 'class'], roadClass],
    ['==', ['coalesce', ['get', 'level'], 0], level],
  ]
  const fadeOut = hasSurfaces ? [SURFACE_ROADS_ZOOM, 1, SURFACE_ROADS_ZOOM + LINES_FADE, 0] : []
  const faded = hasSurfaces
    ? { 'line-opacity': ['interpolate', ['linear'], ['zoom'], ...fadeOut] as ExpressionSpecification }
    : {}
  const maxzoom = hasSurfaces ? { maxzoom: SURFACE_ROADS_ZOOM + LINES_FADE } : {}
  const suffix = level === 0 ? '' : `-${level}`
  const cap = level === 0 ? 'round' : 'butt'

  const casings: LayerSpecification[] = ROAD_CLASSES.map((roadClass) => ({
    id: `cl-road-${roadClass}-casing${suffix}`,
    type: 'line',
    source: CLUSTER_MAP_SOURCE,
    'source-layer': 'road',
    ...maxzoom,
    filter: filter(roadClass),
    layout: { 'line-cap': cap, 'line-join': 'round', 'line-sort-key': ['case', IN_TUNNEL, 0, 1] },
    paint: {
      'line-color': ['case', IN_TUNNEL, CLUSTER_PALETTE.tunnel, CLUSTER_PALETTE.roads[roadClass].casing],
      'line-width': roadWidth(roadClass, 2.2),
      ...faded,
    },
  }))

  const fills: LayerSpecification[] = ROAD_CLASSES.map((roadClass) => ({
    id: `cl-road-${roadClass}${suffix}`,
    type: 'line',
    source: CLUSTER_MAP_SOURCE,
    'source-layer': 'road',
    ...maxzoom,
    filter: filter(roadClass),
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['case', IN_TUNNEL, 0, 1] },
    paint: {
      'line-color': ['case', IN_TUNNEL, CLUSTER_PALETTE.tunnel, CLUSTER_PALETTE.roads[roadClass].fill],
      'line-width': roadWidth(roadClass, 0),
      ...faded,
    },
  }))

  return [...casings, ...fills]
}

function surfaceLevelLayers(level: number): LayerSpecification[] {
  const here: ExpressionSpecification = ['==', ['coalesce', ['get', 'level'], 0], level]
  const kind = (name: string): ExpressionSpecification => ['all', here, ['==', ['get', 'kind'], name]]
  const suffix = level === 0 ? '' : `-${level}`
  const surfaceRoadFill: ExpressionSpecification = [
    'match',
    ['get', 'class'],
    'motorway',
    CLUSTER_PALETTE.roads.motorway.fill,
    'trunk',
    CLUSTER_PALETTE.roads.trunk.fill,
    'local',
    CLUSTER_PALETTE.roads.local.fill,
    CLUSTER_PALETTE.roads.minor.fill,
  ]
  const surfaceRoadCasing: ExpressionSpecification = [
    'match',
    ['get', 'class'],
    'motorway',
    CLUSTER_PALETTE.roads.motorway.casing,
    'trunk',
    CLUSTER_PALETTE.roads.trunk.casing,
    'local',
    CLUSTER_PALETTE.roads.local.casing,
    CLUSTER_PALETTE.roads.minor.casing,
  ]

  if (level > 0) {
    return [
      {
        id: `cl-surface-quiet${suffix}`,
        type: 'fill',
        source: CLUSTER_SURFACE_SOURCE,
        'source-layer': 'surface',
        filter: kind('quiet'),
        paint: { 'fill-color': CLUSTER_PALETTE.areas[0] },
      },
      {
        id: `cl-surface-edge${suffix}`,
        type: 'line',
        source: CLUSTER_SURFACE_SOURCE,
        'source-layer': 'surface_edge',
        filter: here,
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: {
          'line-color': CLUSTER_PALETTE.bridgeEdge,
          'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1.8, 18, 3.6],
        },
      },
      {
        id: `cl-surface-road${suffix}`,
        type: 'fill',
        source: CLUSTER_SURFACE_SOURCE,
        'source-layer': 'surface',
        filter: kind('road'),
        paint: { 'fill-color': surfaceRoadFill },
      },
    ]
  }

  return [
    {
      id: 'cl-surface-water',
      type: 'fill',
      source: CLUSTER_SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: kind('water'),
      paint: { 'fill-color': CLUSTER_PALETTE.water, 'fill-antialias': true },
    },
    {
      id: 'cl-surface-quiet',
      type: 'fill',
      source: CLUSTER_SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: kind('quiet'),
      paint: { 'fill-color': CLUSTER_PALETTE.areas[0] },
    },
    {
      id: 'cl-surface-service',
      type: 'fill',
      source: CLUSTER_SURFACE_SOURCE,
      'source-layer': 'service',
      paint: { 'fill-color': CLUSTER_PALETTE.service },
    },
    {
      id: 'cl-surface-rail',
      type: 'fill',
      source: CLUSTER_SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: kind('rail'),
      paint: { 'fill-color': CLUSTER_PALETTE.rail },
    },
    {
      id: 'cl-surface-tunnel',
      type: 'fill',
      source: CLUSTER_SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: kind('tunnel'),
      paint: { 'fill-color': CLUSTER_PALETTE.tunnel },
    },
    {
      id: 'cl-surface-road-casing',
      type: 'line',
      source: CLUSTER_SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: kind('road'),
      layout: { 'line-join': 'round' },
      paint: { 'line-color': surfaceRoadCasing, 'line-width': 2 },
    },
    {
      id: 'cl-surface-road',
      type: 'fill',
      source: CLUSTER_SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: kind('road'),
      paint: { 'fill-color': surfaceRoadFill },
    },
  ]
}

function areaLayers(over: boolean, hasSurfaces: boolean): LayerSpecification[] {
  return CLUSTER_PALETTE.areas.map((color, index) => ({
    id: `cl-area-${index}${over ? '-over' : ''}`,
    type: 'fill',
    source: CLUSTER_MAP_SOURCE,
    'source-layer': 'area',
    filter: ['all', ['==', ['get', 'color'], index], ['==', ['get', 'over'], over]],
    ...(hasSurfaces && index < 2 ? { maxzoom: SURFACE_ROADS_ZOOM + LINES_FADE } : {}),
    paint: {
      'fill-color': color,
      'fill-antialias': true,
      ...(hasSurfaces && index < 2
        ? {
            'fill-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              SURFACE_ROADS_ZOOM,
              1,
              SURFACE_ROADS_ZOOM + LINES_FADE,
              0,
            ],
          }
        : {}),
    },
  })) as LayerSpecification[]
}

export const EMPTY_ROUTE_GEOJSON: GeoJSONSourceSpecification['data'] = {
  type: 'FeatureCollection',
  features: [],
}

/** Lightweight Apple CarPlay Ultra dark vector style using WestPlay's real exported map tiles. */
export function buildClusterMapStyle(manifest: ClusterMapManifest, accentColor: string): StyleSpecification {
  const hasSurfaces = Boolean(manifest.surfaces)
  const routeColor = accentColor || '#0A84FF'
  const roadLevels = Array.from({ length: ROAD_LEVELS }, (_, level) => roadLevelLayers(level, hasSurfaces))
  const [groundRoads, ...raisedRoads] = roadLevels

  return {
    version: 8,
    transition: { duration: 0, delay: 0 },
    sources: {
      [CLUSTER_MAP_SOURCE]: {
        type: 'vector',
        tiles: [manifest.tiles],
        minzoom: manifest.minzoom,
        maxzoom: manifest.maxzoom,
        bounds: manifest.bounds,
      },
      ...(manifest.surfaces
        ? {
            [CLUSTER_SURFACE_SOURCE]: {
              type: 'vector',
              tiles: [manifest.surfaces],
              minzoom: SURFACE_MIN_ZOOM,
              maxzoom: SURFACE_MAX_ZOOM,
              bounds: manifest.bounds,
            },
          }
        : {}),
      [CLUSTER_BEYOND_SOURCE]: {
        type: 'geojson',
        data: beyondArea(manifest.world?.bounds ?? manifest.bounds),
      },
      ...(manifest.world ? { [CLUSTER_WORLD_SOURCE]: { type: 'geojson' as const, data: manifest.world.url } } : {}),
      [CLUSTER_ROUTE_REST_SOURCE]: {
        type: 'geojson',
        data: EMPTY_ROUTE_GEOJSON,
      },
      [CLUSTER_ROUTE_HEAD_SOURCE]: {
        type: 'geojson',
        data: EMPTY_ROUTE_GEOJSON,
      },
    },
    layers: [
      { id: 'cl-ground', type: 'background', paint: { 'background-color': CLUSTER_PALETTE.ground } },
      { id: 'cl-beyond', type: 'fill', source: CLUSTER_BEYOND_SOURCE, paint: { 'fill-color': CLUSTER_PALETTE.water } },
      ...(manifest.world
        ? [
            {
              id: 'cl-world-sea',
              type: 'fill' as const,
              source: CLUSTER_WORLD_SOURCE,
              paint: { 'fill-color': CLUSTER_PALETTE.water },
            },
          ]
        : []),
      {
        id: 'cl-sea',
        type: 'fill',
        source: CLUSTER_MAP_SOURCE,
        'source-layer': 'sea',
        paint: { 'fill-color': CLUSTER_PALETTE.water, 'fill-antialias': false },
      },
      {
        id: 'cl-land',
        type: 'fill',
        source: CLUSTER_MAP_SOURCE,
        'source-layer': 'land',
        paint: { 'fill-color': CLUSTER_PALETTE.ground, 'fill-antialias': true },
      },
      {
        id: 'cl-water',
        type: 'fill',
        source: CLUSTER_MAP_SOURCE,
        'source-layer': 'water',
        paint: { 'fill-color': CLUSTER_PALETTE.water, 'fill-antialias': true },
      },
      ...areaLayers(false, hasSurfaces),
      {
        id: 'cl-road-rail',
        type: 'line',
        source: CLUSTER_MAP_SOURCE,
        'source-layer': 'road',
        filter: ['==', ['get', 'class'], 'rail'],
        paint: { 'line-color': CLUSTER_PALETTE.rail, 'line-width': 1.5, 'line-dasharray': [3, 2] },
      },
      ...groundRoads,
      ...(hasSurfaces ? surfaceLevelLayers(0) : []),
      ...areaLayers(true, hasSurfaces),
      ...raisedRoads.flatMap((level, idx) => [...level, ...(hasSurfaces ? surfaceLevelLayers(idx + 1) : [])]),
      {
        id: 'cl-route-casing',
        type: 'line',
        source: CLUSTER_ROUTE_REST_SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#04060a',
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 11, 7, 15, 11.5, 17, 17, 19, 28],
        },
      },
      {
        id: 'cl-route-head-casing',
        type: 'line',
        source: CLUSTER_ROUTE_HEAD_SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#04060a',
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 11, 7, 15, 11.5, 17, 17, 19, 28],
        },
      },
      {
        id: CLUSTER_ROUTE_FILL_LAYER,
        type: 'line',
        source: CLUSTER_ROUTE_REST_SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': routeColor,
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 11, 4, 15, 7.2, 17, 11.5, 19, 20],
        },
      },
      {
        id: CLUSTER_ROUTE_HEAD_FILL_LAYER,
        type: 'line',
        source: CLUSTER_ROUTE_HEAD_SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': routeColor,
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 11, 4, 15, 7.2, 17, 11.5, 19, 20],
        },
      },
    ],
  }
}

function pointsToLineGeoJson(worldPoints: readonly Point[]): GeoJSONSourceSpecification['data'] {
  if (worldPoints.length < 2) return EMPTY_ROUTE_GEOJSON
  const coordinates: [number, number][] = new Array(worldPoints.length)
  for (let i = 0; i < worldPoints.length; i++) {
    coordinates[i] = toLngLat(worldPoints[i][0], worldPoints[i][1])
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates,
        },
      },
    ],
  }
}

function appendUniquePoints(target: Point[], pts: readonly Point[]) {
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const prev = target[target.length - 1]
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) {
      target.push(p)
    }
  }
}

/** Projects the static remainder of the GPS route (from `startSpan` onward) into a GeoJSON LineString. */
export function buildClusterRouteRestGeoJson(spans: Spans, startSpan: number): GeoJSONSourceSpecification['data'] {
  if (spans.length === 0 || startSpan >= spans.length) return EMPTY_ROUTE_GEOJSON
  const first = Math.max(0, startSpan)
  const worldPoints: Point[] = []
  for (let i = first; i < spans.length; i++) {
    appendUniquePoints(worldPoints, spans[i])
  }
  return pointsToLineGeoJson(worldPoints)
}

/** Projects only the active current route head segment (approach + current span remainder) into a small GeoJSON LineString. */
export function buildClusterRouteHeadGeoJson(
  spans: Spans,
  progress: Progress | null,
  truck: Point,
  facing: Point,
): GeoJSONSourceSpecification['data'] {
  if (spans.length === 0 || !progress) return EMPTY_ROUTE_GEOJSON
  const worldPoints: Point[] = []
  const approach = approachLine(spans, progress, truck, facing)
  if (approach) appendUniquePoints(worldPoints, approach)
  appendUniquePoints(worldPoints, headLine(spans, progress))
  return pointsToLineGeoJson(worldPoints)
}

/** Projects the remaining active GPS route ahead of the truck into a GeoJSON LineString for MapLibre. */
export function buildClusterRouteGeoJson(
  spans: Spans,
  routeNext: number,
  truckX: number,
  truckZ: number,
  heading: number,
): GeoJSONSourceSpecification['data'] {
  if (spans.length === 0) return EMPTY_ROUTE_GEOJSON

  const rad = heading * Math.PI * 2
  const facing: Point = [-Math.sin(rad), -Math.cos(rad)]
  const truck: Point = [truckX, truckZ]
  const progress = progressOf(spans, routeNext, truck, facing)

  const worldPoints: Point[] = []
  if (progress) {
    const approach = approachLine(spans, progress, truck, facing)
    if (approach) appendUniquePoints(worldPoints, approach)
    appendUniquePoints(worldPoints, headLine(spans, progress))
    for (let i = progress.span + 1; i < spans.length; i++) {
      appendUniquePoints(worldPoints, spans[i])
    }
  } else {
    const startSpan = Math.min(Math.max(routeNext - 1, 0), spans.length - 1)
    for (let i = startSpan; i < spans.length; i++) {
      appendUniquePoints(worldPoints, spans[i])
    }
  }

  return pointsToLineGeoJson(worldPoints)
}
