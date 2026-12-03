import type { JobInfo, RouteTargetInfo } from '../../shared/host'
import { AUTO_RECENTRE_MS } from './camera'
import type { MapLabel } from './mapData'
import { type Destination, type DestinationKind, indexedPlaces, nameOf } from './places'
import { fromLngLat } from './projection'
import type { Point } from './route'
import { indexPlacesByNode } from './routeTargets'

export type OverviewMode = 'off' | 'timed' | 'locked'

/** User activity only: camera animations and telemetry never extend this deadline. */
export function createOverviewSession(
  onChange: (active: boolean) => void,
  onReturn: () => void,
  onLockChange?: (locked: boolean) => void,
) {
  let active = false
  let locked = false
  let held = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const exit = () => {
    cancel()
    held = false
    if (locked) {
      locked = false
      onLockChange?.(false)
    }
    if (!active) return
    active = false
    onChange(false)
  }
  const touch = () => {
    cancel()
    if (active && !locked && !held)
      timer = setTimeout(() => {
        exit()
        onReturn()
      }, AUTO_RECENTRE_MS)
  }
  return {
    active: () => active,
    locked: () => locked,
    mode: (): OverviewMode => (!active ? 'off' : locked ? 'locked' : 'timed'),
    enter() {
      if (locked) {
        locked = false
        onLockChange?.(false)
      }
      if (!active) {
        active = true
        onChange(true)
      }
      touch()
    },
    lock() {
      cancel()
      if (!active) {
        active = true
        onChange(true)
      }
      if (!locked) {
        locked = true
        onLockChange?.(true)
      }
    },
    touch,
    hold(value: boolean) {
      held = value
      touch()
    },
    exit,
  }
}

/** A streaming bounds calculation: even a continent-spanning route must not overflow Math.min's args. */
export function routeBounds(points: readonly Point[]): [Point, Point] | null {
  let x0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    z1 = -Infinity
  for (const [x, z] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue
    x0 = Math.min(x0, x)
    x1 = Math.max(x1, x)
    z0 = Math.min(z0, z)
    z1 = Math.max(z1, z)
  }
  if (!Number.isFinite(x0)) return null
  // A very short route still gets a useful, finite view.
  const padX = Math.max(0, 15 - (x1 - x0) / 2)
  const padZ = Math.max(0, 15 - (z1 - z0) / 2)
  return [
    [x0 - padX, z0 - padZ],
    [x1 + padX, z1 + padZ],
  ]
}

export interface EndpointLabel {
  /** Concise address text shown in the map-canvas endpoint pill. */
  text: string
  /** City name represented by this endpoint, for deduplicating nearby base-map city labels. */
  city: string | null
}

export interface OverviewEndpointLabels {
  origin: EndpointLabel | null
  destination: EndpointLabel | null
}

export type EndpointPillPlacement = 'above' | 'below' | 'hidden'

/** Max world-metre distance to match a map-canvas place to an endpoint coordinate. */
const ORIGIN_PLACE_RADIUS = 380
const PREVIEW_PLACE_RADIUS = 180
/** Max world-metre distance to associate the truck's current position with a nearby city name. */
const ORIGIN_CITY_MAX_RADIUS = 12_000
/** Minimum screen pixel separation between origin and destination markers before hiding the origin pill. */
const ENDPOINT_MIN_SCREEN_GAP = 64

/** Concise localized city name matching overview map labels. */
export function overviewCityName(label: Pick<MapLabel, 'name' | 'localized'>): string {
  return label.localized || label.name
}

function nearestOverviewCity(
  point: Point,
  labels: readonly MapLabel[],
  maxMetres = Infinity,
): { name: string; distance: number } | null {
  let best: { name: string; distance: number } | null = null
  const [px, pz] = point
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]
    if (label.kind !== 'city') continue
    const [lx, lz] = fromLngLat(label.at[0], label.at[1])
    const distance = Math.hypot(px - lx, pz - lz)
    if (distance <= maxMetres && (!best || distance < best.distance)) {
      best = { name: overviewCityName(label), distance }
    }
  }
  return best
}

function nearestNonCityPlace(
  point: Point,
  places: readonly Destination[] | null | undefined,
  maxMetres: number,
): Destination | null {
  if (!places || places.length === 0) return null
  const indexed = indexedPlaces(places)
  const [px, pz] = point
  let best: { place: Destination; distance: number } | null = null
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i]
    if (entry.place.kind === 'city') continue
    const distance = Math.hypot(px - entry.world[0], pz - entry.world[1])
    if (distance <= maxMetres && (!best || distance < best.distance)) {
      best = { place: entry.place, distance }
    }
  }
  return best?.place ?? null
}

function formatPlaceEndpoint(
  place: Destination,
  kindNames: Record<DestinationKind, string>,
  fallbackCity: string | null,
): EndpointLabel {
  const title = nameOf(place, kindNames[place.kind])
  const city = place.city || fallbackCity
  if (place.kind === 'city') return { text: title, city: title }
  const text = city && city !== title ? `${title} · ${city}` : title
  return { text, city }
}

/**
 * Resolves concise map-canvas address labels for the active route's origin (truck) and destination
 * (flag or staged preview destination) so players can immediately confirm both endpoints in Overview.
 */
export function resolveOverviewEndpointLabels(args: {
  originPoint: Point | null
  destinationPoint: Point | null
  job: JobInfo | null
  routeTargets: readonly RouteTargetInfo[]
  places: readonly Destination[] | null | undefined
  labels: readonly MapLabel[]
  kindNames: Record<DestinationKind, string>
  isPreview?: boolean
}): OverviewEndpointLabels {
  const { originPoint, destinationPoint, job, routeTargets, places, labels, kindNames, isPreview = false } = args

  let origin: EndpointLabel | null = null
  if (originPoint) {
    const cityMatch = nearestOverviewCity(originPoint, labels, ORIGIN_CITY_MAX_RADIUS)
    const nearbyPlace = nearestNonCityPlace(originPoint, places, ORIGIN_PLACE_RADIUS)
    if (nearbyPlace) {
      origin = formatPlaceEndpoint(nearbyPlace, kindNames, cityMatch?.name ?? null)
    } else if (cityMatch) {
      origin = { text: cityMatch.name, city: cityMatch.name }
    }
  }

  let destination: EndpointLabel | null = null
  if (destinationPoint) {
    const cityMatch = nearestOverviewCity(destinationPoint, labels)
    const fallbackCity = cityMatch?.name ?? null
    if (!isPreview && job) {
      const company = job.cargoLoaded ? job.destinationCompany : job.sourceCompany
      const jobCity = (job.cargoLoaded ? job.destinationCity : job.sourceCity) || fallbackCity
      const parts = [company, jobCity && jobCity !== company ? jobCity : null].filter(Boolean)
      if (parts.length > 0) {
        destination = { text: parts.join(' · '), city: jobCity }
      }
    }
    if (!destination) {
      const destTarget = !isPreview && routeTargets.length > 0 ? routeTargets[routeTargets.length - 1] : null
      const matchedByUid = destTarget?.uid ? indexPlacesByNode(places).get(destTarget.uid.toLowerCase()) : undefined
      const matchedPlace = matchedByUid ?? nearestNonCityPlace(destinationPoint, places, PREVIEW_PLACE_RADIUS)
      if (matchedPlace) {
        destination = formatPlaceEndpoint(matchedPlace, kindNames, fallbackCity)
      } else if (fallbackCity) {
        destination = { text: fallbackCity, city: fallbackCity }
      }
    }
  }

  return { origin, destination }
}

/**
 * Chooses vertical placement (`above` / `below` / `hidden`) for origin and destination address pills
 * so they face away from each other and never collide on short routes.
 */
export function layoutEndpointPills(
  origin: { x: number; y: number } | null,
  destination: { x: number; y: number } | null,
): { originPlacement: EndpointPillPlacement; destPlacement: EndpointPillPlacement } {
  if (!destination) {
    return { originPlacement: origin ? 'below' : 'hidden', destPlacement: 'hidden' }
  }
  if (!origin) {
    return { originPlacement: 'hidden', destPlacement: 'above' }
  }
  const dist = Math.hypot(origin.x - destination.x, origin.y - destination.y)
  if (dist < ENDPOINT_MIN_SCREEN_GAP) {
    return { originPlacement: 'hidden', destPlacement: 'above' }
  }
  if (origin.y < destination.y) {
    return { originPlacement: 'above', destPlacement: 'below' }
  }
  return { originPlacement: 'below', destPlacement: 'above' }
}

/** Downsamples a route polyline to at most `maxPoints` evenly spaced world points for fast corridor queries. */
export function sampleRoutePoints(points: readonly Point[], maxPoints = 64): Point[] {
  if (points.length <= maxPoints) return [...points]
  const sampled: Point[] = []
  const last = points.length - 1
  for (let i = 0; i < maxPoints; i++) {
    const idx = Math.round((i * last) / (maxPoints - 1))
    sampled.push(points[idx])
  }
  return sampled
}
