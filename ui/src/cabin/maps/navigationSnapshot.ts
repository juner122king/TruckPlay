import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { type ClockStyle, formatGameTime, formatTripDistance, formatTripTime } from '../../shared/format'
import { cabClock, type JobInfo, type SemaphoreInfo, type Telemetry } from '../../shared/host'
import { calculateTripProgress } from '../dashboard/tripProgress'
import { useClockStyle } from '../state/hooks'
import { type LiveState, useLive } from '../state/store'
import { type Strings, useText } from '../state/text'
import { computeUpcomingCorridor, type CorridorRoute, type UpcomingCorridor } from './corridor'
import { gameGuidanceDistancesOf } from './guidanceDistance'
import { type MapLabel, useMapData } from './mapData'
import { nextStop } from './nextStop'
import { type Destination, type DestinationKind, usePlaces } from './places'
import { indexPlacesByNode, rawTargetsOf, resolveTargetPlaceMeta } from './routeTargets'
import { nearestSpeedCameraAhead, type NearestSpeedCamera, type SpeedCamera } from './speedCameras'
import { nearestTrafficLightAhead, type NearestTrafficLight } from './trafficLights'

interface UpcomingCache {
  telemetry: Telemetry | null
  route: CorridorRoute | null
  routeNext: number
  value: UpcomingCorridor | null
}

let upcomingCache: UpcomingCache | null = null

/** Computes and memoizes the upcoming corridor polyline once per `(telemetry, route, routeNext)` tuple. */
export function upcomingCorridorFor(
  telemetry: Telemetry | null,
  route: CorridorRoute | null,
  routeNext: number,
): UpcomingCorridor | null {
  if (
    upcomingCache &&
    upcomingCache.telemetry === telemetry &&
    upcomingCache.route === route &&
    upcomingCache.routeNext === routeNext
  ) {
    return upcomingCache.value
  }
  const value = computeUpcomingCorridor(telemetry, route, routeNext)
  upcomingCache = { telemetry, route, routeNext, value }
  return value
}

interface LightCache {
  semaphores: readonly SemaphoreInfo[]
  telemetry: Telemetry | null
  route: CorridorRoute | null
  routeNext: number
  value: NearestTrafficLight | null
}

let lightCache: LightCache | null = null

/** Reference-memoized nearest traffic light ahead, sharing the upcoming route polyline with speed cameras. */
export function nearestLightFor(
  semaphores: readonly SemaphoreInfo[],
  telemetry: Telemetry | null,
  route: CorridorRoute | null = null,
  routeNext = 0,
): NearestTrafficLight | null {
  if (
    lightCache &&
    lightCache.semaphores === semaphores &&
    lightCache.telemetry === telemetry &&
    lightCache.route === route &&
    lightCache.routeNext === routeNext
  ) {
    return lightCache.value
  }
  const upcoming = route ? upcomingCorridorFor(telemetry, route, routeNext) : undefined
  const value = nearestTrafficLightAhead(semaphores, telemetry, route, routeNext, upcoming)
  lightCache = { semaphores, telemetry, route, routeNext, value }
  return value
}

interface CameraCache {
  cameras: readonly SpeedCamera[]
  telemetry: Telemetry | null
  route: CorridorRoute | null
  routeNext: number
  value: NearestSpeedCamera | null
}

let cameraCache: CameraCache | null = null

/** Reference-memoized nearest fixed speed camera ahead, sharing the upcoming route polyline with traffic lights. */
export function nearestCameraFor(
  cameras: readonly SpeedCamera[],
  telemetry: Telemetry | null,
  route: CorridorRoute | null = null,
  routeNext = 0,
): NearestSpeedCamera | null {
  if (
    cameraCache &&
    cameraCache.cameras === cameras &&
    cameraCache.telemetry === telemetry &&
    cameraCache.route === route &&
    cameraCache.routeNext === routeNext
  ) {
    return cameraCache.value
  }
  const upcoming = route ? upcomingCorridorFor(telemetry, route, routeNext) : undefined
  const value = nearestSpeedCameraAhead(cameras, telemetry, route, routeNext, upcoming)
  cameraCache = { cameras, telemetry, route, routeNext, value }
  return value
}

/** Shared O(1)-cached corridor snapshot for both 70 FPS `liveMap.ts` rendering and 20 Hz React HUDs. */
export function corridorMatchesFor(
  state: Pick<LiveState, 'semaphores' | 'telemetry' | 'route' | 'routeNext'>,
  cameras: readonly SpeedCamera[],
): { light: NearestTrafficLight | null; camera: NearestSpeedCamera | null } {
  return {
    light: nearestLightFor(state.semaphores, state.telemetry, state.route, state.routeNext),
    camera: cameras.length > 0 ? nearestCameraFor(cameras, state.telemetry, state.route, state.routeNext) : null,
  }
}

/** Resets module caches (for deterministic unit tests). */
export function resetNavigationSnapshotCache(): void {
  upcomingCache = null
  lightCache = null
  cameraCache = null
  tripBaseline = { routeId: null, baseline: 0 }
}

export type FuelArrivalStatus = 'none' | 'ok' | 'low' | 'insufficient'

export interface QuantizedTripSnapshot {
  arrival: string
  /** Whole game days crossed between now and estimated arrival (0 = today, 1 = tomorrow `+1`, etc.). */
  arrivalDayDelta: number
  time: string
  stopTime: string | null
  totalTime: string
  distance: string
  progressPercent: number
  stopCount: number
  onJob: boolean
  /** Projected remaining fuel range upon arrival, quantized to flat primitives for shallow equality. */
  fuelStatus: FuelArrivalStatus
  fuelRemainingText: string | null
}

/** Remaining fuel range threshold (km) below which arrival range switches to a low-fuel amber warning. */
const LOW_ARRIVAL_RANGE_KM = 80

let tripBaseline: { routeId: number | null; baseline: number } = { routeId: null, baseline: 0 }

function updateTripBaseline(
  routeId: number | null,
  routeDistances: readonly number[] | null | undefined,
  job: JobInfo | null,
  navigationDistance: number,
): number {
  const initial = Math.max(
    routeDistances?.[0] ?? 0,
    job?.plannedDistanceKm ? job.plannedDistanceKm * 1000 : 0,
    navigationDistance,
  )
  if (tripBaseline.routeId !== routeId) {
    tripBaseline = { routeId, baseline: initial }
  } else if (navigationDistance > tripBaseline.baseline) {
    tripBaseline = { routeId, baseline: navigationDistance }
  }
  return tripBaseline.baseline
}

/** Computes a quantized trip snapshot with only primitive display fields so subscribers don't re-render at 20 Hz. */
export function quantizedTripOf(
  state: Pick<LiveState, 'telemetry' | 'route' | 'routeStops' | 'routeNext' | 'clockShift' | 'mph' | 'job'>,
  text: Strings,
  clock: ClockStyle,
): QuantizedTripSnapshot | null {
  const telemetry = state.telemetry
  if (!telemetry || !Number.isFinite(telemetry.navigationDistance) || telemetry.navigationDistance <= 0) return null
  const minutes = telemetry.navigationTime / 60
  const stop = state.route
    ? nextStop(
        state.routeStops,
        state.route.distances,
        state.routeNext,
        telemetry.navigationDistance,
        telemetry.navigationTime,
      )
    : null
  const totalTime = formatTripTime(minutes, text)
  const stopTime = stop ? formatTripTime(stop.minutes, text) : null
  const baseline = updateTripBaseline(
    state.route?.id ?? null,
    state.route?.distances,
    state.job,
    telemetry.navigationDistance,
  )
  const progressPercent = calculateTripProgress(telemetry.navigationDistance, state.route, state.job, baseline)
  const nowMinutes = cabClock(telemetry, state.clockShift)
  const arriveMinutes = Math.round(nowMinutes + minutes)
  const arrivalDayDelta = Math.max(0, Math.floor(arriveMinutes / 1440) - Math.floor(nowMinutes / 1440))

  let fuelStatus: FuelArrivalStatus = 'none'
  let fuelRemainingText: string | null = null
  if (Number.isFinite(telemetry.fuelRange) && telemetry.fuelRange > 0) {
    const remainingKm = telemetry.fuelRange - telemetry.navigationDistance / 1000
    if (remainingKm <= 0) {
      fuelStatus = 'insufficient'
    } else {
      const quantizedKm = Math.max(1, Math.round(remainingKm))
      fuelStatus = quantizedKm < LOW_ARRIVAL_RANGE_KM ? 'low' : 'ok'
      fuelRemainingText = formatTripDistance(quantizedKm * 1000, text.decimal, state.mph)
    }
  }

  return {
    arrival: formatGameTime(arriveMinutes, clock),
    arrivalDayDelta,
    time: stopTime ? `${stopTime} | ${totalTime}` : totalTime,
    stopTime,
    totalTime,
    distance: formatTripDistance(telemetry.navigationDistance, text.decimal, state.mph),
    progressPercent,
    stopCount: state.routeStops.length,
    onJob: state.job !== null,
    fuelStatus,
    fuelRemainingText,
  }
}

/** Quantized trip hook: only triggers React re-renders when formatted arrival/time/distance or integer % changes. */
export function useQuantizedTrip(): QuantizedTripSnapshot | null {
  const text = useText()
  const clock = useClockStyle()
  return useLive(useShallow((state) => quantizedTripOf(state, text, clock)))
}

/** Game-scaled distance (m) below which the next waypoint strip enters its approaching highlight state. */
export const STOP_APPROACHING_GAME_M = 2000

export interface UpcomingStopSnapshot {
  /** 1-based stop index in route order (matching map pin and OverviewStopsCard). */
  number: number
  /** Route node index for matching guidance step and pass detection. */
  nodeIndex: number
  /** Lowercase hex UID when available. */
  uid: string
  /** Resolved place/city title. */
  title: string
  /** Matched place category from `places.json`, if known. */
  placeKind: DestinationKind | null
  /** Formatted game-scaled distance to this stop. */
  distance: string
  /** Quantized game-scaled distance in metres (for proximity checks). */
  distanceMeters: number
  /** Formatted travel time to this stop. */
  time: string
  /** Formatted ETA at this stop. */
  eta: string
  /** Whole game days crossed before reaching this stop (`0` = same day). */
  etaDayDelta: number
  /** True when within approaching range (`<= STOP_APPROACHING_GAME_M`). */
  approaching: boolean
}

export interface ProgressStopMarker {
  number: number
  /** Clamped percentage along the route progress bar (`0..100`). */
  percent: number
  isNext: boolean
}

export interface NavWaypointsSnapshot {
  routeId: number
  next: UpcomingStopSnapshot
  /** Number of upcoming intermediate stops still ahead (including `next`). */
  remainingCount: number
  /** All upcoming intermediate stops projected onto the progress bar. */
  progressStops: readonly ProgressStopMarker[]
}

const EMPTY_LABELS: readonly MapLabel[] = []

function totalDistanceOf(
  navigationDistance: number,
  routeDistances: readonly number[] | null | undefined,
  job: JobInfo | null,
  baseline: number,
): number {
  const plannedFromJob = job?.plannedDistanceKm ? Math.max(0, job.plannedDistanceKm * 1000) : 0
  const plannedFromRoute = routeDistances && routeDistances.length > 0 ? Math.max(0, routeDistances[0]) : 0
  return Math.max(plannedFromJob, plannedFromRoute, Math.max(0, baseline), navigationDistance)
}

/**
 * Computes the quantized next-waypoint summary and progress-bar milestone positions for Navigation mode.
 * Returns `null` when there is no active route or no intermediate stops ahead of the truck.
 */
export function navWaypointsOf(
  state: Pick<
    LiveState,
    'telemetry' | 'route' | 'routeNext' | 'routeStops' | 'routeTargets' | 'clockShift' | 'mph' | 'job'
  >,
  places: readonly Destination[] | null | undefined,
  labels: readonly MapLabel[],
  text: Strings,
  clock: ClockStyle,
): NavWaypointsSnapshot | null {
  const { route, telemetry } = state
  if (!route || !telemetry || !Number.isFinite(telemetry.navigationDistance) || telemetry.navigationDistance <= 0) {
    return null
  }
  const allTargets = rawTargetsOf(state)
  if (allTargets.length <= 1) return null
  const intermediates = allTargets.slice(0, allTargets.length - 1)

  const game =
    gameGuidanceDistancesOf(state) ??
    (route.distances.length > 0 ? { distances: route.distances, distanceLeft: telemetry.navigationDistance } : null)
  if (!game || game.distanceLeft <= 0) return null

  const upcoming: { target: (typeof intermediates)[number]; number: number; nodeIndex: number; distance: number }[] = []
  for (let i = 0; i < intermediates.length; i++) {
    const target = intermediates[i]
    if (target.nodeIndex === null || target.nodeIndex < state.routeNext) continue
    const remFromStop = game.distances[target.nodeIndex]
    if (remFromStop === undefined || !Number.isFinite(remFromStop)) continue
    const dist = game.distanceLeft - remFromStop
    if (dist <= 0) continue
    upcoming.push({ target, number: i + 1, nodeIndex: target.nodeIndex, distance: dist })
  }
  if (upcoming.length === 0) return null

  const first = upcoming[0]
  const placeMap = indexPlacesByNode(places)
  const meta = resolveTargetPlaceMeta(first.target, false, placeMap, labels, text)
  const share = Math.min(1, first.distance / game.distanceLeft)
  const minutes = (telemetry.navigationTime / 60) * share
  const nowMinutes = cabClock(telemetry, state.clockShift)
  const stopArriveMinutes = Math.round(nowMinutes + minutes)
  const etaDayDelta = Math.max(0, Math.floor(stopArriveMinutes / 1440) - Math.floor(nowMinutes / 1440))

  const baseline = updateTripBaseline(route.id, route.distances, state.job, telemetry.navigationDistance)
  const totalDistance = totalDistanceOf(telemetry.navigationDistance, route.distances, state.job, baseline)
  const truckProgress = calculateTripProgress(telemetry.navigationDistance, route, state.job, baseline)
  const minStopPercent = Math.min(96, truckProgress + 2)

  const progressStops: ProgressStopMarker[] = upcoming.map((entry, idx) => {
    const entryShare = Math.min(1, entry.distance / game.distanceLeft)
    const remainingAtStop = telemetry.navigationDistance * (1 - entryShare)
    const rawPercent = totalDistance > 0 ? Math.round(((totalDistance - remainingAtStop) / totalDistance) * 100) : 50
    const percent = Math.max(minStopPercent, Math.min(96, rawPercent))
    return { number: entry.number, percent, isNext: idx === 0 }
  })

  const quantizedMeters =
    first.distance < 1000 ? Math.round(first.distance / 50) * 50 : Math.round(first.distance / 100) * 100

  return {
    routeId: route.id,
    next: {
      number: first.number,
      nodeIndex: first.nodeIndex,
      uid: first.target.uid.toLowerCase(),
      title: meta.title,
      placeKind: meta.placeKind,
      distance: formatTripDistance(first.distance, text.decimal, state.mph),
      distanceMeters: quantizedMeters,
      time: formatTripTime(minutes, text),
      eta: formatGameTime(stopArriveMinutes, clock),
      etaDayDelta,
      approaching: first.distance <= STOP_APPROACHING_GAME_M,
    },
    remainingCount: upcoming.length,
    progressStops,
  }
}

/**
 * Quantized hook for active navigation waypoints: subscribes only to flat formatted primitives and
 * integer progress-bar percentages so `NavGuidancePanel` does not re-render at 20 Hz telemetry cadence.
 */
export function useNavWaypoints(): NavWaypointsSnapshot | null {
  const text = useText()
  const clock = useClockStyle()
  const places = usePlaces()
  const mapData = useMapData()
  const labels = mapData?.labels ?? EMPTY_LABELS

  const flat = useLive(
    useShallow((state) => {
      const snap = navWaypointsOf(state, places, labels, text, clock)
      if (!snap) return null
      return {
        routeId: snap.routeId,
        number: snap.next.number,
        nodeIndex: snap.next.nodeIndex,
        uid: snap.next.uid,
        title: snap.next.title,
        placeKind: snap.next.placeKind,
        distance: snap.next.distance,
        distanceMeters: snap.next.distanceMeters,
        time: snap.next.time,
        eta: snap.next.eta,
        etaDayDelta: snap.next.etaDayDelta,
        approaching: snap.next.approaching,
        remainingCount: snap.remainingCount,
        progressKey: snap.progressStops.map((s) => `${s.number}:${s.percent}`).join(','),
      }
    }),
  )

  return useMemo<NavWaypointsSnapshot | null>(() => {
    if (!flat) return null
    const progressStops: ProgressStopMarker[] = flat.progressKey
      ? flat.progressKey.split(',').map((entry, idx) => {
          const [num, pct] = entry.split(':')
          return { number: Number(num), percent: Number(pct), isNext: idx === 0 }
        })
      : []
    return {
      routeId: flat.routeId,
      next: {
        number: flat.number,
        nodeIndex: flat.nodeIndex,
        uid: flat.uid,
        title: flat.title,
        placeKind: flat.placeKind,
        distance: flat.distance,
        distanceMeters: flat.distanceMeters,
        time: flat.time,
        eta: flat.eta,
        etaDayDelta: flat.etaDayDelta,
        approaching: flat.approaching,
      },
      remainingCount: flat.remainingCount,
      progressStops,
    }
  }, [flat])
}
