import { useEffect, useState } from 'react'
import { MapResourceCache } from '../../shared/idleResources'
import type { Telemetry } from '../../shared/host'
import { type CorridorRoute, nearestAheadOnCorridor, type UpcomingCorridor } from './corridor'
import { useMapData } from './mapData'

export interface SpeedCamera {
  x: number
  y: number
  z: number
  heading: number
  reverse: boolean
}

const loading = new MapResourceCache<SpeedCamera[]>()
const loadedByUrl = new Map<string, SpeedCamera[] | null>()

/** Fetches and caches fixed speed cameras for `url`. */
export function loadSpeedCameras(url: string): Promise<SpeedCamera[] | null> {
  return loading.load(url, () =>
    fetch(url)
      .then((response) => (response.ok ? (response.json() as Promise<SpeedCamera[]>) : null))
      .then((data) => {
        loadedByUrl.set(url, data)
        return data
      }),
  )
}

/** Ensures `url` is fetched in the background (for non-React frame loops such as `liveMap.ts` and cluster sync). */
export function ensureSpeedCameras(url: string | null): void {
  if (!url || loadedByUrl.has(url)) return
  void loadSpeedCameras(url).catch(() => loadedByUrl.set(url, null))
}

/** Synchronous cache lookup for `liveMap.ts` frame sync and cluster bridge sync. */
export function getLoadedSpeedCameras(url: string | null): readonly SpeedCamera[] {
  return (url && loadedByUrl.get(url)) || []
}

/** Fixed speed cameras of the active map (`null` when unavailable, `undefined` while loading). */
export function useSpeedCameras(): SpeedCamera[] | null | undefined {
  const map = useMapData()
  const url = map?.speedCameras ?? null
  const [loaded, setLoaded] = useState<{ url: string; cameras: SpeedCamera[] | null } | null>(null)
  useEffect(() => {
    if (!url) return
    let current = true
    loadSpeedCameras(url).then((cameras) => current && setLoaded({ url, cameras }))
    return () => {
      current = false
    }
  }, [url])
  if (map === undefined) return undefined
  if (!url) return null
  return loaded?.url === url ? loaded.cameras : undefined
}

export interface NearestSpeedCamera {
  camera: SpeedCamera
  distance: number
}

const CAMERA_CELL_SIZE = 4000
const cameraGridCache = new WeakMap<readonly SpeedCamera[], Map<string, SpeedCamera[]>>()
const nearbyCellCache = new WeakMap<readonly SpeedCamera[], { key: string; items: readonly SpeedCamera[] }>()

function cameraGridFor(cameras: readonly SpeedCamera[]): Map<string, SpeedCamera[]> {
  let grid = cameraGridCache.get(cameras)
  if (!grid) {
    grid = new Map()
    for (const camera of cameras) {
      if (!Number.isFinite(camera.x) || !Number.isFinite(camera.z)) continue
      const key = `${Math.floor(camera.x / CAMERA_CELL_SIZE)},${Math.floor(camera.z / CAMERA_CELL_SIZE)}`
      let bucket = grid.get(key)
      if (!bucket) {
        bucket = []
        grid.set(key, bucket)
      }
      bucket.push(camera)
    }
    cameraGridCache.set(cameras, grid)
  }
  return grid
}

function nearbyCameras(cameras: readonly SpeedCamera[], x: number, z: number): readonly SpeedCamera[] {
  // Small maps/test fixtures need no grid overhead.
  if (cameras.length <= 32) return cameras
  const cx = Math.floor(x / CAMERA_CELL_SIZE)
  const cz = Math.floor(z / CAMERA_CELL_SIZE)
  const cellKey = `${cx},${cz}`
  const cached = nearbyCellCache.get(cameras)
  if (cached && cached.key === cellKey) return cached.items
  const grid = cameraGridFor(cameras)
  const out: SpeedCamera[] = []
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const bucket = grid.get(`${cx + dx},${cz + dz}`)
      if (bucket) {
        for (let i = 0; i < bucket.length; i++) out.push(bucket[i])
      }
    }
  }
  nearbyCellCache.set(cameras, { key: cellKey, items: out })
  return out
}

/**
 * Finds the nearest fixed speed camera ahead in the vehicle's driving corridor,
 * using the exact same corridor geometry and rules as `nearestTrafficLightAhead`.
 */
export function nearestSpeedCameraAhead(
  cameras: readonly SpeedCamera[],
  telemetry: Telemetry | null,
  route: CorridorRoute | null = null,
  routeNext = 0,
  precomputedUpcoming?: UpcomingCorridor | null,
): NearestSpeedCamera | null {
  if (!telemetry || cameras.length === 0) return null
  const candidates = nearbyCameras(cameras, telemetry.x, telemetry.z)
  if (candidates.length === 0) return null
  const found = nearestAheadOnCorridor(candidates, telemetry, route, routeNext, () => true, precomputedUpcoming)
  return found ? { camera: found.item, distance: found.distance } : null
}
