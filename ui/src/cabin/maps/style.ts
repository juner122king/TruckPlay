import type {
  DataDrivenPropertyValueSpecification,
  ExpressionSpecification,
  FilterSpecification,
  GeoJSONSourceSpecification,
  LayerSpecification,
  LightSpecification,
  StyleSpecification,
} from 'maplibre-gl'
import type { Appearance } from '../state/appearance'
import type { MapData } from './mapData'
import { NO_ENTRY_ICON, PLACE_ICON_PREFIX, PLACE_ICON_SIZE, ROUTE_ARROW_ICON, SHADOW_ROOM } from './placeIcons'
import { pixelsPerMetre } from './projection'

/**
 * The map's look, in the spirit of Apple Maps: calm ground, white streets with faint casings, fast roads in
 * a heavier grey (Apple's own, sampled from its light and dark maps: neutral grey by day, lavender-grey by
 * night), green only where the game says green. No yellow: ETS2 players read yellow roads as explored ones.
 * Blue is kept for the route and the puck: the route (the game's GPS route, route.ts) over the roads.
 *
 * Data (vector tiles from crates/mapdata, area.rs), in five layers: `sea`, the whole area under
 * everything (the page draws the sea on beyond it, as the game's world lies in the sea: `beyond`; or, where the
 * map has the game's picture of its world, the sea beyond the picture and the picture's own sea: `world-sea`); `land`
 * polygons over it (everything the sea doesn't cover); `water` polygons, painted by the game; `area` polygons with `color` (0 paved, 1 light, 2 dark, 3 green)
 * and `over`; `road` lines with `class` and `width` in metres. Labels are drawn by the page (MapLabels), in
 * WestPlay's own type.
 */

export const MAP_SOURCE = 'westplay-map'
/** The surfaces' tiles (crates/mapdata surface): the roads as they are, from where they're wide enough to see. */
export const SURFACE_SOURCE = 'westplay-surface'
/** The zooms the surfaces' tiles have: further in they're overzoomed. Further out than the last only water in models
 * goes on: the road lines take over from SURFACE_ROADS_ZOOM. */
const SURFACE_MIN_ZOOM = 13
const SURFACE_MAX_ZOOM = 15
/** The zoom the roads' surfaces take over: further out their lines, by class as Apple's, read better than true widths. */
const SURFACE_ROADS_ZOOM = SURFACE_MAX_ZOOM
/** Over how many zooms the lines, a little wider, fade out over the surfaces. */
const LINES_FADE = 0.5
/** The zoom the flat buildings come in. */
const NEAR_ZOOM = 17.75
/** Over how many zooms they come in. */
const NEAR_FADE = 0.3
/** The raised buildings' layer (`building` in the tiles: crates/mapdata buildings.rs). */
export const BUILDING_LAYER = 'building'
/** The same outlines flat, those standing on the ground, while 3D buildings are off. */
export const BUILDING_FLAT_LAYER = 'building-flat'
/**
 * The light on the raised buildings: MapLibre's own direction, at 0.15 of full strength. At its default (0.5)
 * the walls came out near black (#656563 under #e9eae3 roofs, measured in the cab); at 0.15 they're a few steps
 * darker than the roofs (#cdcdc7 and #babab5 under #e9e9e2), as Apple's are.
 */
export const BUILDING_LIGHT_STRENGTH = 0.15
/** Where the light comes from: distance, azimuth and polar angle, degrees (MapLibre's `position`). */
export const BUILDING_LIGHT_SPHERE: [number, number, number] = [1.15, 210, 30]
const BUILDING_LIGHT: LightSpecification = {
  anchor: 'viewport',
  color: '#ffffff',
  intensity: BUILDING_LIGHT_STRENGTH,
  position: BUILDING_LIGHT_SPHERE,
}
/** The zoom the buildings rise from, fully there a zoom later. */
const BUILDING_ZOOM = 15
export const BUILDING_RISE_ZOOMS = [BUILDING_ZOOM, BUILDING_ZOOM + 1] as const
/** The sea beyond the exported area, drawn by the page (no tiles needed for open sea all round). */
const BEYOND_SOURCE = 'westplay-beyond'
/** The game's picture of its world (`MapData.world`): its sea, over the page's ground and the sea beyond the picture,
 * under the tiles. */
const WORLD_SOURCE = 'westplay-world'
/** How far the sea beyond reaches, degrees: well past what the map shows from its widest zoom. */
const BEYOND_REACH = 20

/**
 * The sea beyond the area: a frame from `BEYOND_REACH` out to the area's `bounds` (or the game's picture of its
 * world's, which draws its own sea), overlapping the tiles' own sea (which reaches half a grid cell further), so
 * the two meet without a seam. What hasn't loaded yet within it shows as the page's ground: land, not sea.
 */
function beyondArea([west, south, east, north]: [number, number, number, number]): GeoJSONSourceSpecification['data'] {
  const [w, s, e, n] = [west - BEYOND_REACH, south - BEYOND_REACH, east + BEYOND_REACH, north + BEYOND_REACH]
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Polygon',
      // The outer ring counter-clockwise and the hole clockwise (GeoJSON's rule, which MapLibre follows).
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

/** Road classes, quietest first: later ones draw on top. */
export const ROAD_CLASSES = ['rail', 'minor', 'local', 'trunk', 'motorway'] as const
export type RoadClass = (typeof ROAD_CLASSES)[number]

interface Palette {
  ground: string
  /** Sea, lakes and rivers: ground the game paints with water. */
  water: string
  /** Map area colours by the game's index. */
  areas: [string, string, string, string]
  /** A service area's ground, so the place reads against the land from the driving zooms. */
  service: string
  /** The raised buildings' colour, set under the flat ones' (`areas[2]`) so that, lit by BUILDING_LIGHT, their
   * roofs show as the flat ones are (measured in the cab: lit roofs come out about 7 steps brighter). */
  buildings: string
  roads: Record<RoadClass, { fill: string; casing: string }>
  /** The roads further out, if they differ (Apple's dark map: light lines out to ROAD_NEAR_ZOOMS, dark bands
   * closer in), eased into `roads` between those zooms. */
  roadsFar?: Record<RoadClass, { fill: string; casing: string }>
  /** A soft shadow under the roads, lifting them off the ground (white roads on pale ground vanish on the
   * truck's screen without it). */
  roadShadow: string
  /** The edge of a road passing over another: what tells a bridge from the road under it, which has its colour. */
  bridgeEdge: string
  /** Roads in a tunnel (the tiles' `tunnel`): a faint band a shade off the ground, as Apple's, with no edge or
   * shadow (sampled from the owner's screenshot of Apple Maps, 2026-10-22). */
  tunnel: string
  /** A tunnel further out, if it differs, eased in with `roadsFar`: the far roads are lines lighter than the ground, and
   * one going to a shade off the ground would look cut. */
  tunnelFar?: string
  /** The GPS route over the roads, and its edge. */
  route: { fill: string; casing: string }
  /** A route offered but not picked (Directions), and its edge. */
  offered: { fill: string; casing: string }
}

const PALETTES: Record<Appearance, Palette> = {
  // Apple's light map (sampled from the owner's screenshots of it, 2026-10-22): cream ground, its buildings a
  // little greyer, sky-blue water, green parks; the streets white at every zoom, with no edge (a
  // sokak, a cadde, in Ankara's suburbs and its old town alike); motorways and national roads (Ankara Cd., the
  // D.750) grey. The game's paved and light map areas (a service area's car park, a filling station's
  // forecourt, a company's yard) Apple's grey for such ground (#eae9e3, by Ankara's lake), darker than the
  // white roads through them: near white, they hid those roads (a service area's slip roads, which showed
  // when paved was #d6d1c6 on #e6e2d9).
  light: {
    ground: '#f5f5f1',
    water: '#a9def0',
    areas: ['#eae9e3', '#eae9e3', '#e9e9e2', '#ccefc5'],
    service: '#e0ded6',
    buildings: '#e2e2db',
    roads: {
      rail: { fill: '#c4c2bb', casing: '#c4c2bb' },
      minor: { fill: '#ffffff', casing: '#ebe8e2' },
      local: { fill: '#ffffff', casing: '#ebe8e2' },
      trunk: { fill: '#b3b5b9', casing: '#aeb0b4' },
      motorway: { fill: '#b3b5b9', casing: '#aeb0b4' },
    },
    // The soft shadow under the roads kept (owner 2026-10-22: white roads on the pale ground hard to see
    // without it), as it was before Apple's colours.
    roadShadow: 'rgb(50 42 25 / 0.42)',
    bridgeEdge: '#aeb0b4',
    tunnel: '#e0dbcd',
    route: { fill: '#0fbf82', casing: '#067350' },
    offered: { fill: '#89b7ea', casing: '#5285bf' },
  },
  // Deep ocean-slate night navigation map: rich dark teal-navy ground, luminous deep blue water,
  // crisp low-glare roads, and high-contrast emerald-cyan active route.
  dark: {
    ground: '#122c3f',
    water: '#0e68ad',
    areas: ['#153348', '#1a3c54', '#234963', '#0d4e52'],
    service: '#163549',
    buildings: '#20445e',
    roads: {
      rail: { fill: '#335974', casing: '#335974' },
      minor: { fill: '#1b3549', casing: '#14293a' },
      local: { fill: '#1e3c52', casing: '#14293a' },
      trunk: { fill: '#22445d', casing: '#152d40' },
      motorway: { fill: '#274d68', casing: '#163145' },
    },
    roadsFar: {
      rail: { fill: '#335974', casing: '#335974' },
      minor: { fill: '#2a4d66', casing: '#162f42' },
      local: { fill: '#325a75', casing: '#162f42' },
      trunk: { fill: '#3a6684', casing: '#162f42' },
      motorway: { fill: '#457697', casing: '#162f42' },
    },
    roadShadow: 'rgb(0 0 0 / 0)',
    bridgeEdge: '#3a6482',
    tunnel: '#173549',
    tunnelFar: '#2e5570',
    route: { fill: '#13d695', casing: '#066d52' },
    offered: { fill: '#4ea3d9', casing: '#1d5682' },
  },
}

export function groundColor(appearance: Appearance): string {
  return PALETTES[appearance].ground
}

/** The route's lowest layer and the one over it: the roads drawn at their real heights (raisedRoads.ts) go under the
 * route, the route on them over it. */
export const ROUTE_LOWEST_LAYER = 'route-casing'
export const OVER_ROUTE_LAYER = 'offered-casing'

type Rgb = [number, number, number]

function rgb(hex: string): Rgb {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as Rgb
}

/** The route's width at `zoom`, pixels, as its layers have it. */
export function routeWidth(zoom: number): number {
  const after = ROUTE_WIDTHS.findIndex(([from]) => from > zoom)
  if (after <= 0) return (after === 0 ? ROUTE_WIDTHS[0] : ROUTE_WIDTHS[ROUTE_WIDTHS.length - 1])[1]
  const [[z0, w0], [z1, w1]] = [ROUTE_WIDTHS[after - 1], ROUTE_WIDTHS[after]]
  return w0 + ((w1 - w0) * (2 ** (zoom - z0) - 1)) / (2 ** (z1 - z0) - 1)
}

/** The route's colours, as `routeWidth`. */
export function routeColours(appearance: Appearance): { fill: Rgb; casing: Rgb } {
  const { route } = PALETTES[appearance]
  return { fill: rgb(route.fill), casing: rgb(route.casing) }
}

/** The colours of the roads at their real heights at `zoom`, as the flat map's: by their kinds in the files (crates/mapdata
 * surface/raised.rs), the water back under them, how far past them that goes (pixels: over the edge and the shadow the flat map
 * gives a road), and their sides. */
/** The raised buildings' colour (buildingMeshes.ts: in their real shapes). */
export function buildingColour(appearance: Appearance): Rgb {
  return rgb(PALETTES[appearance].buildings)
}

/** The flat buildings' colour (the game's dark map areas, as the flat buildings close by: `surface-building`), for the
 * real shapes lying flat while 3D buildings are off (buildingMeshes.ts). */
export function flatBuildingColour(appearance: Appearance): Rgb {
  return rgb(PALETTES[appearance].areas[2])
}

export function raisedColours(
  appearance: Appearance,
  zoom: number,
): { kinds: Rgb[]; water: Rgb; past: number; side: Rgb } {
  const palette = PALETTES[appearance]
  const t = Math.min(Math.max((zoom - ROAD_NEAR_ZOOMS[0]) / (ROAD_NEAR_ZOOMS[1] - ROAD_NEAR_ZOOMS[0]), 0), 1)
  const road = (roadClass: DrawnClass): Rgb => {
    const near = rgb(palette.roads[roadClass].fill)
    const far = palette.roadsFar ? rgb(palette.roadsFar[roadClass].fill) : near
    return near.map((part, i) => far[i] + (part - far[i]) * t) as Rgb
  }
  return {
    kinds: [road('minor'), road('local'), road('trunk'), road('motorway'), rgb(palette.roads.rail.fill)],
    water: rgb(palette.water),
    past: appearance === 'light' ? 7 : 2.5,
    side: rgb(palette.bridgeEdge),
  }
}

type DrawnClass = Exclude<RoadClass, 'rail'>

/** Where a palette's far roads (`roadsFar`) turn into its near ones: Apple's dark map has light lines at
 * zoom 14.8 and dark bands from 16.4 (measured on the owner's screenshots by their spans). */
const ROAD_NEAR_ZOOMS = [15, 16] as const

/** A road class's fill or edge colour: the near one, eased in from the far one where the palette has it; with
 * `tunnels`, the palette's tunnel colour in a tunnel instead (a far line's edge stays). The tunnel's choice goes inside
 * the zoom's: a zoom curve may only be an expression's outermost (wrapped in the tunnel's `case`, the dark palette's
 * style failed whole, and the cab drew no map). */
function roadColor(
  palette: Palette,
  roadClass: RoadClass,
  part: 'fill' | 'casing',
  tunnels = false,
): string | ExpressionSpecification {
  const near = palette.roads[roadClass][part]
  const far = palette.roadsFar?.[roadClass][part]
  const open = (color: string, tunnel: string): string | ExpressionSpecification =>
    tunnels ? ['case', IN_TUNNEL, tunnel, color] : color
  if (!far || far === near) return open(near, palette.tunnel)
  const farTunnel = part === 'casing' ? far : (palette.tunnelFar ?? palette.tunnel)
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    ROAD_NEAR_ZOOMS[0],
    open(far, farTunnel),
    ROAD_NEAR_ZOOMS[1],
    open(near, palette.tunnel),
  ]
}

/**
 * Road widths on screen, in pixels at each zoom, for a typical road of each class: like Apple's, by what
 * the road is rather than its true size, so the network reads at a glance (MapLibre interpolates between
 * zooms, exponentially like the scale).
 */
const CLASS_WIDTHS: Record<DrawnClass, [zoom: number, pixels: number][]> = {
  motorway: [
    [10, 2],
    [13, 3.5],
    [15, 7],
    [16, 10],
    [17, 14],
    [18, 20],
    [20, 48],
  ],
  trunk: [
    [10, 1.5],
    [13, 3],
    [15, 6],
    [16, 8.5],
    [17, 12],
    [18, 17],
    [20, 40],
  ],
  local: [
    [10, 0.5],
    [13, 1.5],
    [15, 4.5],
    [16, 7],
    [17, 10],
    [18, 14],
    [20, 34],
  ],
  minor: [
    [10, 0.25],
    [13, 0.75],
    [15, 3],
    [16, 5],
    [17, 7.5],
    [18, 11],
    [20, 26],
  ],
}

/** The true width (m) of the typical road each class's widths are for (crates/mapdata: RoadClass::typical_width,
 * the width roads drawn far out are given). */
const TYPICAL_WIDTH: Record<DrawnClass, number> = { motorway: 16, trunk: 12, local: 8, minor: 6 }

/**
 * A road's width on screen: its class's width, made wider or narrower for its lanes (a one-lane slip
 * road is slimmer than the motorway it leaves, gently: by the square root, and junctions' many-lane
 * middles only a little wider), but never thinner than its
 * true width once zoomed right in. Plus `extra` pixels (the casing's edge).
 */
function roadWidth(
  roadClass: DrawnClass,
  extra: number | ((zoom: number) => number),
): DataDrivenPropertyValueSpecification<number> {
  const extraAt = typeof extra === 'number' ? () => extra : extra
  const lanes: ExpressionSpecification = [
    'min',
    1.2,
    ['max', 0.55, ['sqrt', ['/', ['get', 'width'], TYPICAL_WIDTH[roadClass]]]],
  ]
  const stops = CLASS_WIDTHS[roadClass].flatMap(([zoom, pixels]) => [
    zoom,
    [
      '+',
      ['max', ['*', pixels, lanes], ['*', ['get', 'width'], pixelsPerMetre(zoom)]],
      extraAt(zoom),
    ] as ExpressionSpecification,
  ])
  return ['interpolate', ['exponential', 2], ['zoom'], ...stops] as ExpressionSpecification
}

/**
 * The buildings, raised to their height (a canopy as a roof over its lanes), in the colour the flat ones
 * already have, as Apple Maps does (owner 2026-10-22): the game's dark map areas. From BUILDING_ZOOM, faded
 * in over a zoom; their sides shaded by MapLibre's light. Under the route and everything above it.
 */
function buildingLayer(palette: Palette): LayerSpecification {
  return {
    layout: { visibility: 'visible' },
    id: BUILDING_LAYER,
    type: 'fill-extrusion',
    source: MAP_SOURCE,
    'source-layer': 'building',
    minzoom: BUILDING_ZOOM,
    paint: {
      'fill-extrusion-color': palette.buildings,
      'fill-extrusion-height': ['get', 'height'],
      'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], BUILDING_ZOOM, 0, BUILDING_ZOOM + 1, 1],
      'fill-extrusion-vertical-gradient': true,
    },
  }
}

/**
 * The raised outlines that stand on the ground (a structure set's hall), flat, while 3D buildings are off (liveMap.ts
 * showBuildings): in the flat buildings' colour, from where they'd rise. What's lifted off the ground (a filling
 * station's roof over its forecourt) isn't drawn flat, as the road under it is.
 */
function buildingFlatLayer(palette: Palette): LayerSpecification {
  return {
    id: BUILDING_FLAT_LAYER,
    type: 'fill',
    source: MAP_SOURCE,
    'source-layer': 'building',
    minzoom: BUILDING_ZOOM,
    filter: ['<=', ['get', 'base'], 0],
    layout: { visibility: 'none' },
    paint: {
      'fill-color': palette.areas[2],
      'fill-opacity': ['interpolate', ['linear'], ['zoom'], BUILDING_ZOOM, 0, BUILDING_ZOOM + 1, 1],
    },
  }
}

/** A surface's road colour by its class (the tiles' `class`), as `roadColor` by zoom where the palette has far colours. */
function surfaceRoadColor(palette: Palette, part: 'fill' | 'casing'): string | ExpressionSpecification {
  const by = (roads: Palette['roads']): ExpressionSpecification => [
    'match',
    ['get', 'class'],
    'motorway',
    roads.motorway[part],
    'trunk',
    roads.trunk[part],
    'local',
    roads.local[part],
    roads.minor[part],
  ]
  if (!palette.roadsFar) return by(palette.roads)
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    ROAD_NEAR_ZOOMS[0],
    by(palette.roadsFar),
    ROAD_NEAR_ZOOMS[1],
    by(palette.roads),
  ]
}

/** Nothing of a road on the flat map once the road itself is drawn at its height (raisedRoads.ts). */
const GONE_WHEN_RAISED: ExpressionSpecification = ['case', ['boolean', ['feature-state', 'raised'], false], 0, 1]

/**
 * One level's surfaces: quiet ground; the roads' edges, then their fills over them, so roads and junction pieces join
 * with no seam. Above the ground a level has only what passes over something, and its edges are the tiles' own: a raised
 * stretch goes on as the same road where it's cut.
 */
function surfaceLayers(palette: Palette, level: number): LayerSpecification[] {
  const near: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], NEAR_ZOOM - NEAR_FADE, 0, NEAR_ZOOM, 1]
  const here: ExpressionSpecification = ['==', ['coalesce', ['get', 'level'], 0], level]
  const kind = (name: string): ExpressionSpecification => ['all', here, ['==', ['get', 'kind'], name]]
  const suffix = level === 0 ? '' : `-${level}`
  const fill = (id: string, filter: ExpressionSpecification, paint: Record<string, unknown>, minzoom?: number) =>
    ({
      id: `${id}${suffix}`,
      type: 'fill',
      source: SURFACE_SOURCE,
      'source-layer': 'surface',
      filter,
      ...(minzoom === undefined ? {} : { minzoom }),
      paint,
    }) as LayerSpecification
  const road = kind('road')
  if (level > 0) {
    return [
      fill('surface-quiet', kind('quiet'), { 'fill-color': palette.areas[0], 'fill-opacity': GONE_WHEN_RAISED }),
      {
        id: `surface-edge${suffix}`,
        type: 'line',
        source: SURFACE_SOURCE,
        'source-layer': 'surface_edge',
        filter: here,
        layout: { 'line-join': 'round', 'line-cap': 'butt' },
        paint: {
          'line-color': palette.bridgeEdge,
          'line-width': ['interpolate', ['linear'], ['zoom'], 14, 2, 18, 4],
          'line-opacity': GONE_WHEN_RAISED,
        },
      },
      fill('surface-road', road, { 'fill-color': surfaceRoadColor(palette, 'fill'), 'fill-opacity': GONE_WHEN_RAISED }),
    ]
  }
  return [
    fill('surface-water', kind('water'), { 'fill-color': palette.water, 'fill-antialias': true }),
    fill('surface-quiet', kind('quiet'), { 'fill-color': palette.areas[0], 'fill-opacity': GONE_WHEN_RAISED }),
    {
      id: 'surface-service',
      type: 'fill',
      source: SURFACE_SOURCE,
      'source-layer': 'service',
      paint: { 'fill-color': palette.service },
    },
    fill(
      'surface-building',
      kind('building'),
      { 'fill-color': palette.areas[2], 'fill-opacity': near },
      NEAR_ZOOM - NEAR_FADE,
    ),
    fill('surface-rail', kind('rail'), { 'fill-color': palette.roads.rail.fill, 'fill-opacity': GONE_WHEN_RAISED }),
    fill('surface-tunnel', kind('tunnel'), {
      'fill-color': palette.tunnelFar
        ? [
            'interpolate',
            ['linear'],
            ['zoom'],
            ROAD_NEAR_ZOOMS[0],
            palette.tunnelFar,
            ROAD_NEAR_ZOOMS[1],
            palette.tunnel,
          ]
        : palette.tunnel,
    }),
    {
      id: 'surface-road-shadow',
      type: 'line',
      source: SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: road,
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': palette.roadShadow,
        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 1, 15, 3, 17, 7],
        'line-blur': ['interpolate', ['linear'], ['zoom'], 13, 0.5, 15, 2, 17, 5],
        'line-translate': [0, 2],
        'line-translate-anchor': 'viewport',
        'line-opacity': GONE_WHEN_RAISED,
      },
    },
    {
      id: 'surface-road-casing',
      type: 'line',
      source: SURFACE_SOURCE,
      'source-layer': 'surface',
      filter: road,
      layout: { 'line-join': 'round' },
      paint: { 'line-color': surfaceRoadColor(palette, 'casing'), 'line-width': 2, 'line-opacity': GONE_WHEN_RAISED },
    },
    fill('surface-road', road, { 'fill-color': surfaceRoadColor(palette, 'fill'), 'fill-opacity': GONE_WHEN_RAISED }),
  ]
}

/** The game's map areas. Its paved and light ones are rough outlines of a yard or a service area, lawns and all: with
 * `surfaces` they go where the exact ones take over. */
function areaLayers(palette: Palette, over: boolean, surfaces: boolean): LayerSpecification[] {
  return palette.areas.map((color, index) => ({
    id: `area-${index}${over ? '-over' : ''}`,
    type: 'fill',
    source: MAP_SOURCE,
    'source-layer': 'area',
    filter: ['all', ['==', ['get', 'color'], index], ['==', ['get', 'over'], over]],
    ...(surfaces && index < 2 ? { maxzoom: SURFACE_ROADS_ZOOM + LINES_FADE } : {}),
    paint: {
      'fill-color': color,
      'fill-antialias': true,
      ...(surfaces && index < 2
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

/**
 * The levels roads are drawn on, the ground first: a stretch of road over another (a bridge) is drawn a
 * level above it, shadow, edge and all (crates/mapdata area.rs road_levels: the tiles' `level`, none on the
 * ground).
 */
export const ROAD_LEVELS = 4

/** The roads: rail lines (under every road), and each level's roads (levelLayers), the ground's first. `surfaces`: on
 * a map with surfaces, which take over from them. */
function roadLayers(palette: Palette, surfaces: boolean): { rail: LayerSpecification; levels: LayerSpecification[][] } {
  const roads = ROAD_CLASSES.filter((c): c is DrawnClass => c !== 'rail')
  const rail: LayerSpecification = {
    id: 'road-rail',
    type: 'line',
    source: MAP_SOURCE,
    'source-layer': 'road',
    filter: ['==', ['get', 'class'], 'rail'],
    paint: { 'line-color': palette.roads.rail.fill, 'line-width': 1.5, 'line-dasharray': [3, 2] },
  }
  const levels = Array.from({ length: ROAD_LEVELS }, (_, level) => levelLayers(palette, roads, level, surfaces))
  return { rail, levels }
}

/** A road stretch in a tunnel (crates/mapdata area.rs mark_tunnels: the tiles' `tunnel`). */
const IN_TUNNEL: ExpressionSpecification = ['==', ['coalesce', ['get', 'tunnel'], false], true]

/** One level's roads: shadows, then edges (casings), then fills, each by class, quietest first. Its tunnels in
 * the palette's tunnel colour, edge and all, with no shadow, under the roads they run on from. With `surfaces`, faded out
 * over those from SURFACE_ROADS_ZOOM. */
function levelLayers(palette: Palette, roads: DrawnClass[], level: number, surfaces: boolean): LayerSpecification[] {
  const filter = (roadClass: RoadClass): ExpressionSpecification => [
    'all',
    ['==', ['get', 'class'], roadClass],
    ['==', ['coalesce', ['get', 'level'], 0], level],
  ]
  const color = (roadClass: RoadClass, part: 'fill' | 'casing') => roadColor(palette, roadClass, part, true)
  const fadeOut = surfaces ? [SURFACE_ROADS_ZOOM, 1, SURFACE_ROADS_ZOOM + LINES_FADE, 0] : []
  const faded = surfaces
    ? { 'line-opacity': ['interpolate', ['linear'], ['zoom'], ...fadeOut] as ExpressionSpecification }
    : {}
  const lines = surfaces ? { maxzoom: SURFACE_ROADS_ZOOM + LINES_FADE } : {}
  const suffix = level === 0 ? '' : `-${level}`
  // A raised stretch goes on as the same road on the ground below (or the level below): its edges and
  // shadow end square where it does, under its round end, rather than ringing round across that road.
  const cap = level === 0 ? 'round' : 'butt'
  // A soft shadow under each road, a touch below it (screen down), like the lift on Apple's roads.
  const shadows: LayerSpecification[] = roads.map((roadClass) => ({
    id: `road-${roadClass}-shadow${suffix}`,
    type: 'line',
    source: MAP_SOURCE,
    'source-layer': 'road',
    minzoom: 12,
    ...lines,
    filter: ['all', filter(roadClass), ['!', IN_TUNNEL]],
    layout: { 'line-cap': cap, 'line-join': 'round' },
    paint: {
      'line-color': palette.roadShadow,
      // Barely there zoomed out (a whole network of shadows turns to smudge), full from street level.
      'line-width': roadWidth(roadClass, (zoom) => Math.min(7, Math.max(0, (zoom - 11) * 1.75))),
      'line-blur': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 15, 5],
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.35, 13, 1, ...fadeOut],
      'line-translate': [0, 2],
      'line-translate-anchor': 'viewport',
    },
  }))
  // All of a level's casings below all its fills, so road pieces (and junction segments) join without seams.
  const casings: LayerSpecification[] = roads.map((roadClass) => ({
    id: `road-${roadClass}-casing${suffix}`,
    type: 'line',
    source: MAP_SOURCE,
    'source-layer': 'road',
    ...lines,
    filter: filter(roadClass),
    layout: { 'line-cap': cap, 'line-join': 'round', 'line-sort-key': ['case', IN_TUNNEL, 0, 1] },
    paint: { 'line-color': color(roadClass, 'casing'), 'line-width': roadWidth(roadClass, 2), ...faded },
  }))
  const fills: LayerSpecification[] = roads.map((roadClass) => ({
    id: `road-${roadClass}${suffix}`,
    type: 'line',
    source: MAP_SOURCE,
    'source-layer': 'road',
    ...lines,
    filter: filter(roadClass),
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['case', IN_TUNNEL, 0, 1] },
    paint: { 'line-color': color(roadClass, 'fill'), 'line-width': roadWidth(roadClass, 0), ...faded },
  }))
  return [...shadows, ...casings, ...fills]
}

/**
 * Places (placeIcons.ts):
 * - Transit hubs (`ferry`, `train`, `border`) appear earliest (`TRANSIT_MIN_ZOOM`).
 * - Core driver pit-stops (`fuel`, `parking`, `service`, `hotel`) appear next (`CORE_PLACE_MIN_ZOOM`).
 * - City-level / secondary POIs (`company`, `dealer`, `garage`, `recruitment`, `weigh`, `toll`) appear
 *   one tier closer (`DETAIL_PLACE_MIN_ZOOM`).
 * - Only POIs with proper names (`NAMED_PLACE_KINDS`: company, dealer, ferry, train) show text labels on
 *   the upper `places` layer; generic functional kinds (`fuel`, `parking`, `service`, `garage`, `hotel`,
 *   `recruitment`, `weigh`, `toll`, `border`) render as clean icon-only badges on `places-badges`.
 * - Where a proper-named POI's text has no room, its bare badge on `places-badges` still appears if it fits.
 */
function placeLayers(): LayerSpecification[] {
  return [
    placeLayer('places-badges', badgePlaceImage([]), DEFAULT_PLACE_FILTER, false),
    placeLayer('places', namedPlaceImage(), DEFAULT_NAMED_PLACE_FILTER, true),
  ]
}

/** POI kinds that carry distinct proper names (company depots, truck brands, ports/terminals). */
export const NAMED_PLACE_KINDS = ['company', 'dealer', 'ferry', 'train'] as const

/** Bare badge sprite expression for `places-badges`, distinguishing owned garages from garages for sale. */
function badgePlaceImage(ownedGarages: string[]): ExpressionSpecification {
  const owned: ExpressionSpecification = [
    'all',
    ['==', ['get', 'kind'], 'garage'],
    ['in', ['coalesce', ['get', 'city'], ''], ['literal', ownedGarages]],
  ]
  const forSale: ExpressionSpecification = ['all', ['==', ['get', 'kind'], 'garage'], ['!', owned]]
  const kind: ExpressionSpecification = ['case', forSale, 'garage-sale', ['get', 'kind']]
  return ['concat', PLACE_ICON_PREFIX, kind]
}

/** Named sprite expression for `places`, attaching `|<name>` exclusively for `NAMED_PLACE_KINDS`. */
function namedPlaceImage(): ExpressionSpecification {
  const keepName: ExpressionSpecification = [
    'all',
    ['match', ['get', 'kind'], [...NAMED_PLACE_KINDS], true, false],
    ['to-boolean', ['get', 'name']],
  ]
  return ['concat', PLACE_ICON_PREFIX, ['get', 'kind'], ['case', keepName, ['concat', '|', ['get', 'name']], '']]
}

/** The place layer image updates when the player's owned garages change (only `places-badges` draws garages). */
export function placeImagesFor(ownedGarages: string[]): { layer: string; value: ExpressionSpecification }[] {
  return [{ layer: 'places-badges', value: badgePlaceImage(ownedGarages) }]
}

/** Zoom tiers for POIs: transit landmarks from afar, core pit-stops at mid-zoom, detail/city POIs closer in. */
const TRANSIT_MIN_ZOOM = 10.5
const TRANSIT_NAME_MIN_ZOOM = 11.5
const CORE_PLACE_MIN_ZOOM = 12.2
const DETAIL_PLACE_MIN_ZOOM = 13.2

/** Default symbol padding (px) for places and zoom-tiered road signs, plus wider overview spacing. */
export const PLACE_ICON_PADDING = 14
export const OVERVIEW_PLACE_ICON_PADDING = 18
export const SIGN_FAR_ICON_PADDING = 44
export const OVERVIEW_SIGN_FAR_ICON_PADDING = 52
export const SIGN_ICON_PADDING = 20
export const OVERVIEW_SIGN_ICON_PADDING = 28

/** Standard driving place filter: transit hubs from afar, core pit-stops at mid-zoom, detail POIs closer in. */
export const DEFAULT_PLACE_FILTER: FilterSpecification = [
  'match',
  ['get', 'kind'],
  ['ferry', 'train', 'border'],
  ['>=', ['zoom'], TRANSIT_MIN_ZOOM],
  ['fuel', 'parking', 'service', 'hotel'],
  ['>=', ['zoom'], CORE_PLACE_MIN_ZOOM],
  ['>=', ['zoom'], DETAIL_PLACE_MIN_ZOOM],
]

/** Filter for the upper named-POI layer: only proper-named kinds (`company`, `dealer`, `ferry`, `train`). */
export const DEFAULT_NAMED_PLACE_FILTER: FilterSpecification = [
  'match',
  ['get', 'kind'],
  ['ferry', 'train'],
  ['>=', ['zoom'], TRANSIT_NAME_MIN_ZOOM],
  ['company', 'dealer'],
  ['>=', ['zoom'], DETAIL_PLACE_MIN_ZOOM],
  false,
]

/**
 * Curated Route Overview place filter:
 * - Always keeps sparse transit/border landmarks (`ferry`, `train`, `border`) from `TRANSIT_MIN_ZOOM`.
 * - Reveals core pit-stops (`fuel`, `service`, `parking`, `hotel`) when zooming in (`CORE_PLACE_MIN_ZOOM`).
 * - Reveals `company` and `garage` when zooming in close to confirm origin/destination addresses (`DETAIL_PLACE_MIN_ZOOM`).
 * - Omits lower-priority clutter (`dealer`, `recruitment`, `weigh`, `toll`).
 */
export const OVERVIEW_PLACE_FILTER: FilterSpecification = [
  'match',
  ['get', 'kind'],
  ['ferry', 'train', 'border'],
  ['>=', ['zoom'], TRANSIT_MIN_ZOOM],
  ['fuel', 'service', 'parking', 'hotel'],
  ['>=', ['zoom'], CORE_PLACE_MIN_ZOOM],
  ['company', 'garage'],
  ['>=', ['zoom'], DETAIL_PLACE_MIN_ZOOM],
  false,
]

/** A layer of place icons: `image`, their images' names (placeIcons.ts placeIconName). */
function placeLayer(
  id: string,
  image: ExpressionSpecification,
  filter: FilterSpecification,
  named: boolean,
): LayerSpecification {
  return {
    id,
    type: 'symbol',
    source: MAP_SOURCE,
    'source-layer': 'place',
    minzoom: TRANSIT_MIN_ZOOM,
    filter,
    layout: {
      'icon-image': image,
      ...(named
        ? {
            // Named sprite has the badge on the left and its text to the right; shift left so the badge sits on the point.
            'icon-anchor': 'left',
            'icon-offset': [-(SHADOW_ROOM + PLACE_ICON_SIZE / 2), 0],
          }
        : {
            'icon-anchor': 'center',
          }),
      'icon-size': ['interpolate', ['linear'], ['zoom'], TRANSIT_MIN_ZOOM, 0.74, CORE_PLACE_MIN_ZOOM, 0.86, 15.5, 1],
      'icon-padding': PLACE_ICON_PADDING,
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
      'symbol-sort-key': [
        'match',
        ['get', 'kind'],
        ['ferry', 'train'],
        0,
        'garage',
        1,
        'dealer',
        2,
        'service',
        3,
        ['recruitment', 'hotel', 'border', 'toll'],
        4,
        'weigh',
        5,
        'company',
        6,
        'parking',
        8,
        7,
      ],
    },
  }
}

/** The GPS route (route.ts): the part of it on the span the truck is on (`head`, redrawn as the truck
 * moves) and the rest, as GeoJSON lines the live map fills in. */
export const ROUTE_SOURCE = 'westplay-route'
export const ROUTE_HEAD_SOURCE = 'westplay-route-head'
/** The routes offered before Go (Directions): lines with `picked` true for the one picked. */
export const OFFERED_SOURCE = 'westplay-offered'
/** Staged multi-stop route preview in Route Overview while editing waypoints prior to confirmation. */
export const OVERVIEW_PREVIEW_SOURCE = 'westplay-overview-preview'

/** The traffic on the route previewed (traffic.ts, TruckersMP): lines with `level` 'slow' or 'jammed'. */
export const TRAFFIC_SOURCE = 'westplay-traffic'
/** TruckersMP's other players (truckersmp.ts): points. */
export const PLAYERS_SOURCE = 'westplay-players'
/** Native MapLibre GeoJSON source for active city labels so road shields and POIs avoid them automatically. */
export const CITY_LABELS_SOURCE = 'westplay-city-labels'
export const CITY_LABEL_LAYER = 'city-labels'
/** City labels fade out gently as the view zooms into city street level (< ~500m scale) so local POIs shine. */
export const CITY_LABEL_FADE_START = 13.8
export const CITY_LABEL_MAX_ZOOM = 14.5
const CITY_LABEL_ICON_PADDING = 10

/** The traffic over the route previewed: yellow where it's slow, red where it's jammed, as Apple's. The
 * same colours in light and dark. */
function trafficLayers(): LayerSpecification[] {
  return [
    {
      id: 'traffic',
      type: 'line',
      source: TRAFFIC_SOURCE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'level'], 'jammed', '#ff3b30', '#ffcc00'],
        'line-width': [
          'interpolate',
          ['exponential', 2],
          ['zoom'],
          ...ROUTE_WIDTHS.flatMap(([zoom, pixels]) => [zoom, pixels]),
        ] as ExpressionSpecification,
      },
    },
  ]
}

/** The other players' trucks: small dots in Apple's blue with a white edge, see-through so they hide nothing
 * under them (owner 2026-10-21), the same on either appearance, under the road numbers and places. */
function playerLayers(): LayerSpecification[] {
  return [
    {
      id: 'players',
      type: 'circle',
      source: PLAYERS_SOURCE,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2.5, 13, 4, 16, 6, 18, 9],
        'circle-color': '#0a84ff',
        'circle-opacity': 0.7,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-opacity': 0.7,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 16, 2],
      },
    },
  ]
}

/** The routes offered, as Apple's: the others pale, the one picked in the route's blue over them. */
function offeredLayers(palette: Palette): LayerSpecification[] {
  const width = (extra: number): ExpressionSpecification =>
    [
      'interpolate',
      ['exponential', 2],
      ['zoom'],
      ...ROUTE_WIDTHS.flatMap(([zoom, pixels]) => [zoom, pixels + extra]),
    ] as ExpressionSpecification
  const layer = (id: string, picked: boolean, color: string, extra: number): LayerSpecification => ({
    id,
    type: 'line',
    source: OFFERED_SOURCE,
    filter: ['==', ['get', 'picked'], picked],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width(extra) },
  })
  return [
    layer('offered-casing', false, palette.offered.casing, 4),
    layer('offered', false, palette.offered.fill, 0),
    layer('offered-picked-casing', true, palette.route.casing, 4),
    layer('offered-picked', true, palette.route.fill, 0),
  ]
}

/** Staged overview preview route drawn over the dimmed live route while editing waypoints before confirmation. */
function overviewPreviewLayers(palette: Palette): LayerSpecification[] {
  const width = (extra: number): ExpressionSpecification =>
    [
      'interpolate',
      ['exponential', 2],
      ['zoom'],
      ...ROUTE_WIDTHS.flatMap(([zoom, pixels]) => [zoom, pixels + extra]),
    ] as ExpressionSpecification
  return [
    {
      id: 'overview-preview-casing',
      type: 'line',
      source: OVERVIEW_PREVIEW_SOURCE,
      filter: ['==', ['get', 'dashed'], false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': palette.route.casing, 'line-width': width(5), 'line-opacity': 0.96 },
    },
    {
      id: 'overview-preview',
      type: 'line',
      source: OVERVIEW_PREVIEW_SOURCE,
      filter: ['==', ['get', 'dashed'], false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': palette.route.fill, 'line-width': width(1), 'line-opacity': 1 },
    },
    {
      id: 'overview-preview-arrows',
      type: 'symbol',
      source: OVERVIEW_PREVIEW_SOURCE,
      filter: ['==', ['get', 'dashed'], false],
      minzoom: 10,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 84,
        'icon-image': ROUTE_ARROW_ICON,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.45, 16, 0.82, 19, 1.1],
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-keep-upright': false,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: {
        'icon-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.65, 14, 0.95],
      },
    },
    {
      id: 'overview-preview-dashed',
      type: 'line',
      source: OVERVIEW_PREVIEW_SOURCE,
      filter: ['==', ['get', 'dashed'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': palette.route.fill,
        'line-width': width(0),
        'line-dasharray': [2.2, 1.8],
        'line-opacity': 0.9,
      },
    },
  ]
}

/** The route's width on screen, pixels at each zoom: a little wider than a motorway, so it reads at a
 * glance over whatever road it follows. */
const ROUTE_WIDTHS: [zoom: number, pixels: number][] = [
  [9, 4],
  [13, 6],
  [15, 9],
  [16, 12],
  [17, 16],
  [18, 22],
  [20, 50],
]

/**
 * The route in Apple's blue, with a darker edge, over every road and bridge whichever way it passes them (owner
 * 2026-10-31: the line is never cut), under the road numbers and the places. Both edges below both fills, so the
 * head and the rest join without a seam.
 */
function routeLayers(palette: Palette): LayerSpecification[] {
  const width = (extra: number): ExpressionSpecification =>
    [
      'interpolate',
      ['exponential', 2],
      ['zoom'],
      ...ROUTE_WIDTHS.flatMap(([zoom, pixels]) => [zoom, pixels + extra]),
    ] as ExpressionSpecification
  const layer = (id: string, source: string, color: string, extra: number): LayerSpecification => ({
    id,
    type: 'line',
    source,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width(extra) },
  })
  const arrows = (id: string, source: string): LayerSpecification => ({
    id,
    type: 'symbol',
    source,
    minzoom: 12,
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 84,
      'icon-image': ROUTE_ARROW_ICON,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.52, 16, 0.82, 19, 1.1],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-keep-upright': false,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: {
      'icon-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.55, 14, 0.92],
    },
  })
  return [
    layer('route-casing', ROUTE_SOURCE, palette.route.casing, 4),
    layer('route-head-casing', ROUTE_HEAD_SOURCE, palette.route.casing, 4),
    layer('route', ROUTE_SOURCE, palette.route.fill, 0),
    layer('route-head', ROUTE_HEAD_SOURCE, palette.route.fill, 0),
    arrows('route-arrows', ROUTE_SOURCE),
    arrows('route-head-arrows', ROUTE_HEAD_SOURCE),
  ]
}

/** No route yet. */
const NO_LINE: GeoJSONSourceSpecification['data'] = { type: 'FeatureCollection', features: [] }

/** The sprite of road number signs, split into far and near tiers so wide overview/regional views stay sparse
 * while closer driving zooms retain comfortable corridor sign density. */
const SIGN_SPRITE = 'signs'
export const SIGN_FAR_LAYER = 'road-signs-far'
export const SIGN_NEAR_LAYER = 'road-signs'
const SIGN_FAR_MIN_ZOOM = 10.5
const SIGN_SPLIT_ZOOM = 13

function signLayer(
  id: string,
  minzoom: number,
  maxzoom: number | undefined,
  size: ExpressionSpecification,
  padding: number,
  opacity: number,
): LayerSpecification {
  return {
    id,
    type: 'symbol',
    source: MAP_SOURCE,
    'source-layer': 'sign',
    minzoom,
    ...(maxzoom === undefined ? {} : { maxzoom }),
    layout: {
      'icon-image': ['concat', `${SIGN_SPRITE}:`, ['get', 'sign']],
      'icon-size': size,
      'icon-padding': padding,
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
    },
    paint: {
      'icon-opacity': opacity,
    },
  }
}

/**
 * Road numbers where the game shows them, as the game's own signs (each country's own: Germany's blue A,
 * France's red, the green E roads): upright to the screen whatever the tilt, under city labels and places
 * (which win where they'd meet), and generously spaced so highway shields never crowd the map.
 */
function signLayers(): LayerSpecification[] {
  return [
    signLayer(
      SIGN_FAR_LAYER,
      SIGN_FAR_MIN_ZOOM,
      SIGN_SPLIT_ZOOM,
      ['interpolate', ['linear'], ['zoom'], SIGN_FAR_MIN_ZOOM, 0.68, SIGN_SPLIT_ZOOM, 0.82],
      SIGN_FAR_ICON_PADDING,
      0.86,
    ),
    signLayer(
      SIGN_NEAR_LAYER,
      SIGN_SPLIT_ZOOM,
      undefined,
      ['interpolate', ['linear'], ['zoom'], SIGN_SPLIT_ZOOM, 0.82, 15.5, 1.02],
      SIGN_ICON_PADDING,
      0.94,
    ),
  ]
}

/**
 * City labels rendered as the highest-priority MapLibre symbol layer so road signs and POIs automatically
 * yield to city names. Fades out smoothly into city street level (`CITY_LABEL_FADE_START`..`CITY_LABEL_MAX_ZOOM`)
 * and stops participating in collisions once `zoom >= CITY_LABEL_MAX_ZOOM`.
 */
function cityLabelLayer(): LayerSpecification {
  return {
    id: CITY_LABEL_LAYER,
    type: 'symbol',
    source: CITY_LABELS_SOURCE,
    maxzoom: CITY_LABEL_MAX_ZOOM,
    layout: {
      'icon-image': ['get', 'image'],
      'icon-anchor': 'center',
      'icon-padding': CITY_LABEL_ICON_PADDING,
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
      'icon-allow-overlap': false,
      'icon-ignore-placement': false,
      'symbol-sort-key': ['get', 'rank'],
    },
    paint: {
      'icon-opacity': ['interpolate', ['linear'], ['zoom'], CITY_LABEL_FADE_START, 0.96, CITY_LABEL_MAX_ZOOM, 0],
    },
  }
}

/** The zoom no-entry signs show from (the tiles have them a step earlier, crates/mapdata area.rs NO_ENTRY_ZOOM). */
const NO_ENTRY_MIN_ZOOM = 15

/**
 * A no-entry sign at the entrance of each road the game leaves off its own map (crates/mapdata no_entry.rs; owner
 * 2026-11-01): upright to the screen whatever the tilt, under the places and road numbers, none over another.
 */
function noEntryLayer(): LayerSpecification {
  return {
    id: 'no-entry',
    type: 'symbol',
    source: MAP_SOURCE,
    'source-layer': 'no_entry',
    minzoom: NO_ENTRY_MIN_ZOOM,
    layout: {
      'icon-image': NO_ENTRY_ICON,
      'icon-size': ['interpolate', ['linear'], ['zoom'], NO_ENTRY_MIN_ZOOM, 0.6, 18, 0.85],
      'icon-padding': 2,
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
    },
  }
}

/** The map's style, drawing `data`'s tiles (`null`: no source, for reading paint properties alone, of a map with
 * `surfaces` or not). */
export function mapStyle(
  appearance: Appearance,
  data: MapData | null,
  surfaces = Boolean(data?.surfaces),
): StyleSpecification {
  const palette = PALETTES[appearance]
  const roads = roadLayers(palette, surfaces)
  const [ground, ...raised] = roads.levels
  return {
    version: 8,
    transition: TRANSITION,
    light: BUILDING_LIGHT,
    // The game's own road number signs (crates/mapdata signs.rs), as `signs:<name>` images.
    ...(data?.signs ? { sprite: [{ id: SIGN_SPRITE, url: data.signs }] } : {}),
    sources: data
      ? {
          [MAP_SOURCE]: {
            type: 'vector',
            tiles: [data.tiles],
            minzoom: data.minzoom,
            maxzoom: data.maxzoom,
            bounds: data.bounds,
          },
          ...(data.surfaces
            ? {
                [SURFACE_SOURCE]: {
                  type: 'vector',
                  tiles: [data.surfaces],
                  minzoom: SURFACE_MIN_ZOOM,
                  maxzoom: SURFACE_MAX_ZOOM,
                  bounds: data.bounds,
                },
              }
            : {}),
          [BEYOND_SOURCE]: { type: 'geojson', data: beyondArea(data.world?.bounds ?? data.bounds) },
          ...(data.world ? { [WORLD_SOURCE]: { type: 'geojson' as const, data: data.world.url } } : {}),
          [ROUTE_SOURCE]: { type: 'geojson', data: NO_LINE },
          [ROUTE_HEAD_SOURCE]: { type: 'geojson', data: NO_LINE },
          [OVERVIEW_PREVIEW_SOURCE]: { type: 'geojson', data: NO_LINE },
          [OFFERED_SOURCE]: { type: 'geojson', data: NO_LINE },
          [TRAFFIC_SOURCE]: { type: 'geojson', data: NO_LINE },
          [PLAYERS_SOURCE]: { type: 'geojson', data: NO_LINE },
          [CITY_LABELS_SOURCE]: { type: 'geojson', data: NO_LINE },
        }
      : {},
    layers: [
      // Plain ground where nothing has loaded yet (not sea: a tile still on its way isn't open water).
      { id: 'ground', type: 'background', paint: { 'background-color': palette.ground } },
      { id: 'beyond', type: 'fill', source: BEYOND_SOURCE, paint: { 'fill-color': palette.water } },
      ...(data?.world
        ? [{ id: 'world-sea', type: 'fill' as const, source: WORLD_SOURCE, paint: { 'fill-color': palette.water } }]
        : []),
      {
        id: 'sea',
        type: 'fill',
        source: MAP_SOURCE,
        'source-layer': 'sea',
        paint: { 'fill-color': palette.water, 'fill-antialias': false },
      },
      {
        id: 'land',
        type: 'fill',
        source: MAP_SOURCE,
        'source-layer': 'land',
        paint: { 'fill-color': palette.ground, 'fill-antialias': true },
      },
      {
        id: 'water',
        type: 'fill',
        source: MAP_SOURCE,
        'source-layer': 'water',
        paint: { 'fill-color': palette.water, 'fill-antialias': true },
      },
      ...areaLayers(palette, false, surfaces),
      roads.rail,
      ...ground,
      ...(data?.surfaces ? surfaceLayers(palette, 0) : []),
      ...areaLayers(palette, true, surfaces),
      // Each raised level's roads over everything on the levels below.
      ...raised.flatMap((level, index) => [...level, ...(data?.surfaces ? surfaceLayers(palette, index + 1) : [])]),
      // Over those: a flat road goes under what stands over it, and what stands under a road stops under it (raised.rs).
      buildingFlatLayer(palette),
      buildingLayer(palette),
      ...routeLayers(palette),
      ...(data
        ? [...overviewPreviewLayers(palette), ...offeredLayers(palette), ...trafficLayers(), ...playerLayers()]
        : []),
      noEntryLayer(),
      ...signLayers(),
      ...placeLayers(),
      ...(data ? [cityLabelLayer()] : []),
    ],
  }
}

/** Every paint property of the style for `appearance`, to restyle a live map (at once, see TRANSITION). */
export function paintFor(
  appearance: Appearance,
  surfaces = true,
): { layer: string; property: string; value: unknown }[] {
  // With the layers only a map with its data has (the routes offered, traffic, players), too: they'd keep
  // the appearance the map was made in otherwise (owner 2026-10-21: the other routes offered stayed dark
  // in light mode).
  const palette = PALETTES[appearance]
  const layers = [
    ...mapStyle(appearance, null, surfaces).layers,
    ...(surfaces ? Array.from({ length: ROAD_LEVELS }, (_, level) => surfaceLayers(palette, level)).flat() : []),
    ...overviewPreviewLayers(palette),
    ...offeredLayers(palette),
    ...trafficLayers(),
    ...playerLayers(),
    cityLabelLayer(),
  ]
  return layers.flatMap((layer) =>
    Object.entries(('paint' in layer ? layer.paint : undefined) ?? {}).map(([property, value]) => ({
      layer: layer.id,
      property,
      value,
    })),
  )
}

/** Paint changes (light ↔ dark) are instant: the whole screen crossfades as the appearance changes, the map
 * with it (state/launch.ts). */
export const TRANSITION = { duration: 0, delay: 0 }
