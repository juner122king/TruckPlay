import type { Appearance } from '../state/appearance'

/**
 * Map place icons (`place` tile layer) and native city-label sprites:
 * - Compact circular or rounded-square badges in each category's colour with crisp rims, soft shadows,
 *   and centred glyphs (`drawPlaceIcon`), drawn at the screen's pixel ratio on demand.
 * - Only proper-named categories (companies, dealers, ferry ports, train terminals) carry text beside
 *   their badge; generic functional stops (fuel, rest areas, services, garages, tolls, etc.) are icon-only.
 * - Single-line city labels (`drawCityLabel`) render through MapLibre's top symbol layer so road shields
 *   and POI icons automatically avoid overlapping city names.
 */

export const PLACE_KINDS = [
  'fuel',
  'service',
  'garage',
  'garage-sale',
  'dealer',
  'company',
  'parking',
  'hotel',
  'recruitment',
  'weigh',
  'ferry',
  'train',
  'toll',
  'border',
] as const
export type PlaceKind = (typeof PLACE_KINDS)[number]

/** The start of a place icon's image name (`icon-image` in style.ts): `place-<kind>`, or for a named
 * place `place-<kind>|<name>`. */
export const PLACE_ICON_PREFIX = 'place-'
const NAME_SEPARATOR = '|'

/** The badge's diameter, and the room around it for its shadow, CSS pixels. */
export const PLACE_ICON_SIZE = 34
export const SHADOW_ROOM = 4
/** Names (proper names only: company, dealer, ferry, train): type size, gap, halo, and wrap width (px). */
const NAME_SIZE = 15
const NAME_GAP = 5
const NAME_HALO = 3
const NAME_WIDTH = 155
const NAME_LINES = 2

/** City map labels rendered as native MapLibre symbols so road shields and POIs avoid them automatically. */
export const CITY_LABEL_ICON_PREFIX = 'city-label-'
export const CITY_LABEL_SIZE = 19
export const CITY_LABEL_OVERVIEW_SIZE = 17
const CITY_LABEL_HALO = 3.5
export type CityLabelVariant = 'default' | 'overview'

let scratchMeasureContext: CanvasRenderingContext2D | null | undefined

function measureTextWidth(text: string, font: string, fallbackWidth: number): number {
  if (scratchMeasureContext === undefined) {
    scratchMeasureContext = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
  }
  if (!scratchMeasureContext) return fallbackWidth
  scratchMeasureContext.font = font
  return scratchMeasureContext.measureText(text).width
}

/** Shared CSS-pixel metrics for single-line city labels, used by both layout collision and sprite rendering. */
export function measureCityLabel(
  text: string,
  variant: CityLabelVariant,
  fontFamily: string,
  textScale = 1,
): { width: number; height: number; fontSize: number; halo: number; font: string } {
  const baseSize = variant === 'overview' ? CITY_LABEL_OVERVIEW_SIZE : CITY_LABEL_SIZE
  const fontSize = baseSize * textScale
  const halo = variant === 'overview' ? CITY_LABEL_HALO - 0.5 : CITY_LABEL_HALO
  const font = `600 ${fontSize}px ${fontFamily}`
  const textWidth = measureTextWidth(text, font, text.length * fontSize * 0.65)
  const padX = halo + 4
  const padY = halo + 3
  return {
    width: Math.ceil(textWidth + padX * 2),
    height: Math.ceil(fontSize * 1.24 + padY * 2),
    fontSize,
    halo,
    font,
  }
}

const COLOURS: Record<PlaceKind, string> = {
  // Apple's own fuel blue.
  fuel: '#3478f6',
  // Apple draws car services grey.
  service: '#8e8e93',
  // A colour of its own: Apple has nothing like a player's garage, and its purple means hotels. One for
  // sale is the same garage, drawn as an outline (OUTLINED).
  garage: '#5e5ce6',
  'garage-sale': '#5e5ce6',
  // Apple's car dealers: gold, with a dark glyph (white on a light badge doesn't read).
  dealer: '#e2b12f',
  // Apple's brown.
  company: '#a2845e',
  // Distinct vivid violet on a rounded square so rest areas read apart from blue fuel stations at a glance
  // and align with the rest/hotel family (and the cabin dock's Rest quick-stop button).
  parking: '#7b52e8',
  // Apple's hotels: purple.
  hotel: '#af52de',
  // Apple's teal, a shade deeper so its names read on the light map.
  recruitment: '#1f9fb4',
  // Apple's orange: a stop the road calls for.
  weigh: '#ff9500',
  // Sea blue, deeper than fuel's, and slate for rail: transit, each its own.
  ferry: '#1b84b5',
  train: '#55606e',
  // Apple's green for tolls; passport indigo for international border crossings (distinct from the red
  // destination flag pin and red road shields).
  toll: '#2fa84f',
  border: '#4a558c',
}

/** Kinds drawn as an outline in their colour on a plain badge (white, or the dark map's own slate), rather
 * than filled: a garage for sale, quieter than the player's own. */
const OUTLINED: ReadonlySet<PlaceKind> = new Set(['garage-sale'])
const OUTLINE_FILL: Record<Appearance, string> = { light: '#ffffff', dark: '#1b384d' }
const OUTLINE_STROKE: Record<Appearance, string> = { light: '#5e5ce6', dark: '#8886ff' }
const OUTLINE_WIDTH = 2

/** Kinds drawn as rounded squares rather than round badges (transit hubs and border crossings). */
const SQUARE_KINDS: ReadonlySet<PlaceKind> = new Set(['parking', 'ferry', 'train', 'border'])
/** A square badge's corner radius, as a share of its side (Apple's transit squares). */
const SQUARE_CORNER = 0.26

/** The glyph's colour: white, or near black on a light badge. */
const GLYPH_COLOURS: Partial<Record<PlaceKind, string>> = { dealer: '#2a2208' }

/** Behind names, so they read over roads: the map's ground (style.ts). */
const HALOS: Record<Appearance, string> = { light: 'rgb(244 241 235 / 0.92)', dark: 'rgb(18 44 63 / 0.92)' }

/** The image name for a place of `kind`, named `name` or not. */
export function placeIconName(kind: PlaceKind, name?: string): string {
  return `${PLACE_ICON_PREFIX}${kind}${name ? `${NAME_SEPARATOR}${name}` : ''}`
}

/** What a map image name is, if it's a place icon. */
export function parsePlaceIcon(imageId: string): { kind: PlaceKind; name: string | null } | null {
  if (!imageId.startsWith(PLACE_ICON_PREFIX)) return null
  const rest = imageId.slice(PLACE_ICON_PREFIX.length)
  const at = rest.indexOf(NAME_SEPARATOR)
  const [kind, name] = at < 0 ? [rest, null] : [rest.slice(0, at), rest.slice(at + 1)]
  return (PLACE_KINDS as readonly string[]).includes(kind) ? { kind: kind as PlaceKind, name } : null
}

/** The image name for a single-line city label symbol in MapLibre. */
export function cityLabelIconName(
  text: string,
  variant: CityLabelVariant,
  appearance: Appearance,
  textScale = 1,
): string {
  const mode = variant === 'overview' ? 'o' : 'n'
  const theme = appearance === 'dark' ? 'd' : 'l'
  return `${CITY_LABEL_ICON_PREFIX}${mode}|${theme}|${textScale.toFixed(2)}|${text}`
}

/** Parses a city label sprite ID back into its rendering parameters, or `null` if not a city label ID. */
export function parseCityLabelIcon(
  imageId: string,
): { variant: CityLabelVariant; appearance: Appearance; textScale: number; text: string } | null {
  if (!imageId.startsWith(CITY_LABEL_ICON_PREFIX)) return null
  const rest = imageId.slice(CITY_LABEL_ICON_PREFIX.length)
  const first = rest.indexOf(NAME_SEPARATOR)
  if (first < 0) return null
  const second = rest.indexOf(NAME_SEPARATOR, first + 1)
  if (second < 0) return null
  const third = rest.indexOf(NAME_SEPARATOR, second + 1)
  if (third < 0) return null
  const mode = rest.slice(0, first)
  const theme = rest.slice(first + 1, second)
  const scaleRaw = Number(rest.slice(second + 1, third))
  const text = rest.slice(third + 1)
  if ((mode !== 'n' && mode !== 'o') || (theme !== 'd' && theme !== 'l') || !Number.isFinite(scaleRaw) || !text) {
    return null
  }
  return {
    variant: mode === 'o' ? 'overview' : 'default',
    appearance: theme === 'd' ? 'dark' : 'light',
    textScale: Math.max(0.5, scaleRaw),
    text,
  }
}

/** A name in lines no wider than `width` (by `measure`), at most `lines` of them, words kept whole (one too
 * long for a line has it to itself). */
export function wrapName(name: string, measure: (text: string) => number, width: number, lines: number): string[] {
  const wrapped: string[] = []
  for (const word of name.split(/\s+/).filter(Boolean)) {
    const last = wrapped.at(-1)
    if (last !== undefined && measure(`${last} ${word}`) <= width) wrapped[wrapped.length - 1] = `${last} ${word}`
    else wrapped.push(word)
  }
  if (wrapped.length <= lines) return wrapped
  return [...wrapped.slice(0, lines - 1), wrapped.slice(lines - 1).join(' ')]
}

/** A place's icon as pixels, for `map.addImage(…, { pixelRatio })`. The badge's centre is
 * `SHADOW_ROOM + PLACE_ICON_SIZE / 2` from the image's left edge, halfway down. Its name at the player's text
 * size (`textScale`, state/textSize.ts), the badge as it is. */
export function drawPlaceIcon(
  kind: PlaceKind,
  name: string | null,
  appearance: Appearance,
  pixelRatio: number,
  fontFamily: string,
  textScale = 1,
): { width: number; height: number; data: Uint8Array } {
  const badge = PLACE_ICON_SIZE + SHADOW_ROOM * 2
  const nameSize = NAME_SIZE * textScale
  const font = `600 ${nameSize}px ${fontFamily}`
  const measure = (text: string) => measureTextWidth(text, font, text.length * nameSize * 0.55)
  // As wide as the name grows, so a name keeps its lines whatever the size.
  const lines = name ? wrapName(name, measure, NAME_WIDTH * textScale, NAME_LINES) : []
  const lineHeight = nameSize * 1.15
  const textWidth = Math.max(0, ...lines.map(measure))
  const width = Math.ceil(lines.length ? badge + NAME_GAP + textWidth + NAME_HALO : badge)
  const height = Math.ceil(Math.max(badge, lines.length * lineHeight + NAME_HALO * 2))

  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * pixelRatio)
  canvas.height = Math.ceil(height * pixelRatio)
  const context = canvas.getContext('2d')
  const empty = { width: canvas.width, height: canvas.height, data: new Uint8Array(canvas.width * canvas.height * 4) }
  if (!context) return empty
  context.scale(pixelRatio, pixelRatio)
  const centre = { x: SHADOW_ROOM + PLACE_ICON_SIZE / 2, y: height / 2 }
  const radius = PLACE_ICON_SIZE / 2 - 1

  // The badge: compact elevated pill/disc with top-to-bottom depth gradient, soft shadow, and a crisp rim
  // tuned for both deep ocean-slate night and pale daylight maps.
  const traceBadge = (r: number) => {
    context.beginPath()
    if (SQUARE_KINDS.has(kind)) {
      const side = r * 2
      context.roundRect(centre.x - r, centre.y - r, side, side, side * SQUARE_CORNER)
    } else {
      context.arc(centre.x, centre.y, r, 0, Math.PI * 2)
    }
  }
  context.save()
  context.shadowColor = appearance === 'dark' ? 'rgb(0 0 0 / 0.48)' : 'rgb(15 23 42 / 0.28)'
  context.shadowBlur = appearance === 'dark' ? 4 : 3.5
  context.shadowOffsetY = 1.25
  const outlined = OUTLINED.has(kind)
  const fill = context.createLinearGradient(0, centre.y - radius, 0, centre.y + radius)
  if (outlined) {
    fill.addColorStop(0, OUTLINE_FILL[appearance])
    fill.addColorStop(1, OUTLINE_FILL[appearance])
  } else {
    fill.addColorStop(0, towards(COLOURS[kind], 255, 0.22))
    fill.addColorStop(0.55, COLOURS[kind])
    fill.addColorStop(1, towards(COLOURS[kind], 0, 0.12))
  }
  context.fillStyle = fill
  traceBadge(radius)
  context.fill()
  context.restore()
  if (outlined) {
    traceBadge(radius - OUTLINE_WIDTH / 2)
    context.strokeStyle = OUTLINE_STROKE[appearance]
    context.lineWidth = OUTLINE_WIDTH
    context.stroke()
  } else if (appearance === 'dark') {
    traceBadge(radius - 0.6)
    context.strokeStyle = 'rgb(255 255 255 / 0.3)'
    context.lineWidth = 1.2
    context.stroke()
  } else {
    traceBadge(radius - 0.75)
    context.strokeStyle = 'rgb(255 255 255 / 0.88)'
    context.lineWidth = 1.5
    context.stroke()
    traceBadge(radius)
    context.strokeStyle = 'rgb(15 23 42 / 0.14)'
    context.lineWidth = 0.75
    context.stroke()
  }

  // The glyph, on a 24-unit grid centred in the badge: drawn apart and laid on, so what it cuts out
  // of itself (the wrench's jaw, the truck's wheel arches) leaves the badge showing.
  const glyph = document.createElement('canvas')
  glyph.width = canvas.width
  glyph.height = canvas.height
  const pen = glyph.getContext('2d')
  if (pen) {
    const scale = (PLACE_ICON_SIZE * 0.58) / 24
    pen.scale(pixelRatio, pixelRatio)
    pen.translate(centre.x - 12 * scale, centre.y - 12 * scale)
    pen.scale(scale, scale)
    pen.fillStyle = pen.strokeStyle = outlined ? OUTLINE_STROKE[appearance] : (GLYPH_COLOURS[kind] ?? '#fff')
    GLYPHS[kind](pen)
    context.save()
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.drawImage(glyph, 0, 0)
    context.restore()
  }

  // The name: in the badge's colour, lifted for dark readability and deepened on the light map, on a halo.
  if (lines.length) {
    context.font = font
    context.textBaseline = 'middle'
    context.lineJoin = 'round'
    context.lineWidth = NAME_HALO * 2
    context.strokeStyle = HALOS[appearance]
    context.fillStyle = appearance === 'dark' ? towards(COLOURS[kind], 255, 0.45) : towards(COLOURS[kind], 0, 0.42)
    const x = badge + NAME_GAP
    lines.forEach((line, index) => {
      const y = centre.y + (index - (lines.length - 1) / 2) * lineHeight
      context.strokeText(line, x, y)
      context.fillText(line, x, y)
    })
  }

  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  return { width: canvas.width, height: canvas.height, data: new Uint8Array(pixels.data.buffer) }
}

/** Draws a crisp single-line city name sprite for MapLibre's native `city-labels` symbol layer. */
export function drawCityLabel(
  text: string,
  variant: CityLabelVariant,
  appearance: Appearance,
  pixelRatio: number,
  fontFamily: string,
  textScale = 1,
): { width: number; height: number; data: Uint8Array } {
  const { width, height, halo, font } = measureCityLabel(text, variant, fontFamily, textScale)

  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * pixelRatio)
  canvas.height = Math.ceil(height * pixelRatio)
  const context = canvas.getContext('2d')
  if (!context) {
    return { width: canvas.width, height: canvas.height, data: new Uint8Array(canvas.width * canvas.height * 4) }
  }

  context.scale(pixelRatio, pixelRatio)
  context.font = font
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.lineJoin = 'round'
  context.lineCap = 'round'

  const cx = width / 2
  const cy = height / 2
  context.save()
  if (appearance === 'dark') {
    context.shadowColor = 'rgb(6 18 28 / 0.55)'
    context.shadowBlur = 4
    context.shadowOffsetY = 1
  }
  context.lineWidth = halo * 2
  context.strokeStyle = appearance === 'dark' ? 'rgb(18 44 63 / 0.94)' : 'rgb(245 245 241 / 0.94)'
  context.strokeText(text, cx, cy)
  context.restore()

  context.fillStyle = appearance === 'dark' ? '#ebf4fb' : '#2d343d'
  context.fillText(text, cx, cy)

  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  return { width: canvas.width, height: canvas.height, data: new Uint8Array(pixels.data.buffer) }
}

/** The image name of the no-entry sign (style.ts). */
export const NO_ENTRY_ICON = 'no-entry'
/** Its diameter, CSS pixels, and standard road-sign red. */
const NO_ENTRY_SIZE = 30
const NO_ENTRY_COLOUR = '#e5483e'

/** The no-entry sign as pixels, for `map.addImage(…, { pixelRatio })`: the road sign's red disc and white bar, its white
 * edge reading on any road, on the badges' soft shadow. */
export function drawNoEntry(pixelRatio: number): { width: number; height: number; data: Uint8Array } {
  const side = Math.ceil((NO_ENTRY_SIZE + SHADOW_ROOM * 2) * pixelRatio)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side
  const context = canvas.getContext('2d')
  if (!context) return { width: side, height: side, data: new Uint8Array(side * side * 4) }
  context.scale(pixelRatio, pixelRatio)
  const centre = side / pixelRatio / 2
  const disc = (radius: number) => {
    context.beginPath()
    context.arc(centre, centre, radius, 0, Math.PI * 2)
    context.fill()
  }
  context.save()
  context.shadowColor = 'rgb(0 0 0 / 0.35)'
  context.shadowBlur = 3
  context.shadowOffsetY = 1
  context.fillStyle = '#fff'
  disc(NO_ENTRY_SIZE / 2)
  context.restore()
  context.fillStyle = NO_ENTRY_COLOUR
  disc(NO_ENTRY_SIZE / 2 - 2)
  context.fillStyle = '#fff'
  const [barWidth, barHeight] = [NO_ENTRY_SIZE * 0.56, NO_ENTRY_SIZE * 0.17]
  context.beginPath()
  context.roundRect(centre - barWidth / 2, centre - barHeight / 2, barWidth, barHeight, 1.5)
  context.fill()
  const pixels = context.getImageData(0, 0, side, side)
  return { width: side, height: side, data: new Uint8Array(pixels.data.buffer) }
}

/** Image name for the directional chevron drawn along active GPS route lines (style.ts). */
export const ROUTE_ARROW_ICON = 'route-arrow'
const ROUTE_ARROW_W = 18
const ROUTE_ARROW_H = 14

/** Crisp white directional chevron pointing right (+x = line travel direction in MapLibre line symbols). */
export function drawRouteArrow(pixelRatio: number): { width: number; height: number; data: Uint8Array } {
  const width = Math.ceil(ROUTE_ARROW_W * pixelRatio)
  const height = Math.ceil(ROUTE_ARROW_H * pixelRatio)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return { width, height, data: new Uint8Array(width * height * 4) }
  context.scale(pixelRatio, pixelRatio)
  context.strokeStyle = 'rgb(255 255 255 / 0.94)'
  context.lineWidth = 2.4
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.beginPath()
  context.moveTo(5.5, 2.5)
  context.lineTo(12.5, 7)
  context.lineTo(5.5, 11.5)
  context.stroke()
  const pixels = context.getImageData(0, 0, width, height)
  return { width, height, data: new Uint8Array(pixels.data.buffer) }
}

function garageGlyph(context: CanvasRenderingContext2D) {
  context.fill(new Path2D('M3 11 12 4l9 7v9.5H3ZM7.5 12.5v8h9v-8Z'), 'evenodd')
  for (const y of [13.6, 15.8, 18]) context.fillRect(7.5, y, 9, 1.2)
}

/** `hex` (#rrggbb) moved `share` of the way to grey level `level` (255 white, 0 black). */
export function towards(hex: string, level: number, share: number): string {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16)
    return Math.round(value + (level - value) * share)
  }
  return `rgb(${channel(1)} ${channel(3)} ${channel(5)})`
}

const GLYPHS: Record<PlaceKind, (context: CanvasRenderingContext2D) => void> = {
  // A fuel pump: its body with a window, standing on a base, the nozzle's hose curving down its side.
  fuel(context) {
    const body = new Path2D('M5.5 3h7A1.5 1.5 0 0 1 14 4.5V20H4V4.5A1.5 1.5 0 0 1 5.5 3ZM6.5 5.5v4h5v-4Z')
    context.fill(body, 'evenodd')
    context.fillRect(3, 19.5, 12, 1.8)
    context.lineWidth = 1.7
    context.lineCap = context.lineJoin = 'round'
    context.stroke(new Path2D('M14 9h1.6a1.4 1.4 0 0 1 1.4 1.4v6.1a1.5 1.5 0 0 0 3 0V8.2L17.6 5.6'))
  },
  // A wrench across the badge: its handle, and the open jaw of its head.
  service(context) {
    context.lineWidth = 3.4
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(5.2, 18.8)
    context.lineTo(13.4, 10.6)
    context.stroke()
    context.beginPath()
    context.arc(15.6, 8.4, 4.6, 0, Math.PI * 2)
    context.fill()
    // The jaw: cut out of the head, opening to the top right.
    context.save()
    context.globalCompositeOperation = 'destination-out'
    context.translate(15.6, 8.4)
    context.rotate(-Math.PI / 4)
    context.fillRect(-1.8, -6, 3.6, 5.6)
    context.restore()
  },
  // A garage: the house's shape with a roller door, its slats.
  garage: garageGlyph,
  'garage-sale': garageGlyph,
  // A truck from the side, heading right: its box, its cab with a window, two wheels in their arches.
  dealer(context) {
    context.fill(new Path2D('M2 6.5h12v10H2ZM15 9.5h3.6a1.5 1.5 0 0 1 1.3.8l1.8 3.3a1.5 1.5 0 0 1 .3.9v2H15Z'))
    context.save()
    context.globalCompositeOperation = 'destination-out'
    context.fillRect(16.3, 10.8, 2.4, 2.4) // the window
    for (const x of [6, 18]) {
      context.beginPath()
      context.arc(x, 17.2, 3.1, 0, Math.PI * 2)
      context.fill()
    }
    context.restore()
    for (const x of [6, 18]) {
      context.beginPath()
      context.arc(x, 17.2, 2, 0, Math.PI * 2)
      context.fill()
    }
  },
  // A depot: a works with a sawtooth roof and a chimney, a row of windows along it.
  company(context) {
    context.fill(new Path2D('M3 20.5V10.5l5 3v-3l5 3v-3l5 3V5h3v15.5Z'))
    context.save()
    context.globalCompositeOperation = 'destination-out'
    for (const x of [5.5, 10.5, 15.5]) context.fillRect(x, 15.8, 2.6, 2.2)
    context.restore()
  },
  // A bold P, its bowl open.
  parking(context) {
    context.fill(
      new Path2D('M7 3.5h6.3a5.6 5.6 0 0 1 0 11.2H10.6v5.8H7ZM10.6 6.7v4.8h2.5a2.4 2.4 0 0 0 0-4.8Z'),
      'evenodd',
    )
  },
  // A bed from the side: its headboard, the mattress with a pillow on it, its legs.
  hotel(context) {
    context.fill(new Path2D('M3 5.5h2.2v8.3H21v5.2h-2.2v-2.4H5.2v2.4H3Z'))
    context.fill(new Path2D('M10.5 9.2h7.8a2.7 2.7 0 0 1 2.7 2.7v.9H10.5Z'))
    context.beginPath()
    context.arc(7.6, 10.8, 1.9, 0, Math.PI * 2)
    context.fill()
  },
  // A person, head and shoulders.
  recruitment(context) {
    context.beginPath()
    context.arc(12, 7.8, 3.9, 0, Math.PI * 2)
    context.fill()
    context.fill(new Path2D('M4.2 20.5a7.8 7 0 0 1 15.6 0Z'))
  },
  // A weight: its body, widening down, under a ring to lift it by.
  weigh(context) {
    context.fill(
      new Path2D('M7.2 10h9.6a1 1 0 0 1 1 .8l2 8.6a1 1 0 0 1-1 1.2H5.2a1 1 0 0 1-1-1.2l2-8.6a1 1 0 0 1 1-.8Z'),
    )
    context.lineWidth = 2
    context.beginPath()
    context.arc(12, 6.4, 2.6, 0, Math.PI * 2)
    context.stroke()
  },
  // A ferry from the side: its hull, a deck house with windows, a funnel.
  ferry(context) {
    context.fill(new Path2D('M2.5 13.5h19l-2.4 5a1.5 1.5 0 0 1-1.4.9H6.3a1.5 1.5 0 0 1-1.4-.9Z'))
    context.fill(new Path2D('M6.5 9h11v3.5h-11ZM12.5 4.5h3v3.5h-3Z'))
    context.save()
    context.globalCompositeOperation = 'destination-out'
    for (const x of [8, 11, 14]) context.fillRect(x, 10.1, 1.8, 1.4)
    context.restore()
  },
  // A toll gate: its booth, and the barrier arm across the lane, striped.
  toll(context) {
    context.fill(new Path2D('M3.5 6h5v14h-5Z'))
    context.fill(new Path2D('M8.5 9.6h12.2a1.2 1.2 0 0 1 0 2.4H8.5Z'))
    context.save()
    context.globalCompositeOperation = 'destination-out'
    context.fillRect(5, 8, 2, 2.6) // the booth's window
    for (const x of [11.5, 16]) context.fillRect(x, 9.6, 2, 2.4)
    context.restore()
  },
  // A border crossing: a vertical dashed frontier line crossed by two-way arrows (distinct from the
  // destination's red flag pin).
  border(context) {
    for (const y of [2.2, 10.5, 18.8]) {
      context.beginPath()
      context.roundRect(11, y, 2, 3, 0.7)
      context.fill()
    }
    context.lineWidth = 2.0
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.beginPath()
    // Upper arrow crossing left to right.
    context.moveTo(4.0, 7.85)
    context.lineTo(19.2, 7.85)
    context.moveTo(16.0, 4.8)
    context.lineTo(19.5, 7.85)
    context.lineTo(16.0, 10.9)
    // Lower arrow crossing right to left.
    context.moveTo(20.0, 16.15)
    context.lineTo(4.8, 16.15)
    context.moveTo(8.0, 13.1)
    context.lineTo(4.5, 16.15)
    context.lineTo(8.0, 19.2)
    context.stroke()
  },
  // A train head on: its body with a windscreen and two lamps, on its rails.
  train(context) {
    context.fill(new Path2D('M7 3h10a3 3 0 0 1 3 3v9.5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z'))
    context.save()
    context.globalCompositeOperation = 'destination-out'
    context.fill(new Path2D('M7 5.8h10a.8.8 0 0 1 .8.8v3.6a.8.8 0 0 1-.8.8H7a.8.8 0 0 1-.8-.8V6.6a.8.8 0 0 1 .8-.8Z'))
    for (const x of [8.2, 15.8]) {
      context.beginPath()
      context.arc(x, 14.6, 1.3, 0, Math.PI * 2)
      context.fill()
    }
    context.restore()
    context.lineWidth = 1.8
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(8, 19)
    context.lineTo(6, 21.5)
    context.moveTo(16, 19)
    context.lineTo(18, 21.5)
    context.stroke()
  },
}
