import { seaTile } from '../../cabin/maps/seaTiles'
import { type ClusterMapManifest, loadClusterMapManifest } from '../views/clusterMapStyle'
import {
  clipTileRingToWorld,
  decodeMvtBuffer,
  tileOfWorld,
  tilePolylineToWorld,
  type WorldPolyline,
  type WorldRing,
} from './mvtDecode'

export type AssistRoadClass = 'motorway' | 'trunk' | 'local' | 'minor'
export type AssistSurfaceKind = 'road' | 'tunnel' | 'quiet'
export type AssistMarkingStyle = 'dashWhite' | 'centerYellow' | 'centerSolid' | 'edgeWhite'
export type AssistDemoKind = 'tjunction' | 'crossroad' | 'roundabout' | 'ramp'

export interface AssistSurfacePolygon {
  kind: AssistSurfaceKind
  roadClass: AssistRoadClass
  level: number
  rings: WorldRing[]
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export interface AssistSurfaceEdge {
  level: number
  line: WorldPolyline
}

export interface AssistMarkingSegments {
  style: AssistMarkingStyle
  /** Packed world-space segments `[ax, az, bx, bz, ...]` in SCS metres. */
  segments: Float32Array
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export interface AssistDriveCorridor {
  roadClass: AssistRoadClass
  tunnel: boolean
  /** Closed world-space polygon `[x0, z0, ...]` in SCS metres (~10 m chunks sharing exact boundary edges). */
  coords: Float32Array
  startX: number
  startZ: number
  midX: number
  midZ: number
  endX: number
  endZ: number
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export interface DecodedSurfaceTile {
  key: string
  tx: number
  ty: number
  zoom: number
  polygons: AssistSurfacePolygon[]
  edges: AssistSurfaceEdge[]
}

export interface DecodedRoadTile {
  key: string
  tx: number
  ty: number
  zoom: number
  hasDriveMeta: boolean
  markingsEts: AssistMarkingSegments[]
  markingsAts: AssistMarkingSegments[]
  driveCorridors: AssistDriveCorridor[]
  fallbackPolygons: AssistSurfacePolygon[]
}

export interface RawRoadLine {
  coords: Float32Array
  width: number
  roadClass: AssistRoadClass
  tunnel: boolean
  /** Authoritative drivable lane count exported by `mapdata` (absent on legacy tiles). */
  lanes?: number
  /** Authoritative drivable lane width in metres excluding shoulders (absent on legacy tiles). */
  driveWidth?: number
  /** Authoritative directionality exported by `mapdata` (absent on legacy tiles). */
  oneway?: boolean
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export interface AssistMapSnapshot {
  hasSurfaceTiles: boolean
  surfaceTiles: readonly DecodedSurfaceTile[]
  roadTiles: readonly DecodedRoadTile[]
}

const SURFACE_ZOOM = 15
const DEFAULT_ROAD_ZOOM = 14
const SURFACE_LRU_LIMIT = 12
const ROAD_LRU_LIMIT = 8
const FETCH_RADIUS_M = 230
const SURFACE_LAYER_FILTER = new Set(['surface', 'surface_edge'])
const ROAD_LAYER_FILTER = new Set(['road'])

/** SCS game lane spacing (metres) from `crates/mapdata/src/lanes.rs` (`GAME_LANE = 4.5`). */
export const SCS_GAME_LANE_M = 4.5
const LANE_CALIBRATION_MARGIN_M = 0.6
const LANE_CALIBRATION_UNIT_M = 4.35
const MOTORWAY_SHOULDER_ALLOWANCE_M = 2.8
const TRUNK_SHOULDER_ALLOWANCE_M = 2.4
const CORRIDOR_CHUNK_M = 10.0
const MOTORWAY_ENDPOINT_CLEAR_M = 14.0

const DASH_LENGTH_M = 4.2
const DASH_CYCLE_M = 11.5
const SOLID_STEP_M = 7.5
const JUNCTION_COS_LIMIT = 0.78 // ~39 deg minimum crossing angle (prevents false clearing along curved rings)
const JUNCTION_GRID_CELL = 24
const OVERLAP_COS_LIMIT = 0.72 // ~44 deg max angle for parallel/converging carriageway deduplication
const OVERLAP_GRID_CELL = 16
const DIVIDED_MIN_SEP_M = 9.0
const DIVIDED_MAX_SEP_M = 28.0
const DIVIDED_COS_LIMIT = 0.94 // ~20 deg max angle for paired divided carriageways

function parseRoadClass(val: unknown): AssistRoadClass {
  if (val === 'motorway' || val === 'trunk' || val === 'local' || val === 'minor') return val
  return 'local'
}

export interface LaneInferContext {
  roadClass?: AssistRoadClass
  isDividedTwin?: boolean
  isRampLike?: boolean
}

/**
 * Infers the physical lane count of a single carriageway polyline from its exported `width` (metres).
 * Calibrated against `crates/mapdata/src/lanes.rs` (`GAME_LANE = 4.5 m`) and road templates, with
 * shoulder compensation on legacy motorway/trunk tiles so emergency shoulders are not counted as extra lanes:
 * - `local`/`minor`: ~5..7.0 m -> 1 lane, ~7.1..11.4 m -> 2 lanes, ~11.5..15.7 m -> 3 lanes, ~15.8..20.1 m -> 4 lanes
 * - `motorway`: subtracts standard highway shoulder allowance; single-carriageway ramps < 10.5 m -> 1 lane
 */
export function inferLaneCountFromWidth(width: number, context?: LaneInferContext): number {
  if (!Number.isFinite(width) || width < 6.8) return 1
  const roadClass = context?.roadClass
  if (roadClass === 'motorway') {
    if (!context?.isDividedTwin) {
      if (width < 10.5) return 1
      if (context?.isRampLike && Math.abs(width - 16.0) < 0.25) return 1
    } else if (width < 10.5) {
      return width >= 8.2 ? 2 : 1
    }
    const effective = Math.max(0, width - MOTORWAY_SHOULDER_ALLOWANCE_M - LANE_CALIBRATION_MARGIN_M)
    return Math.max(1, Math.min(6, Math.round(effective / LANE_CALIBRATION_UNIT_M)))
  }
  if (roadClass === 'trunk') {
    if (context?.isDividedTwin) {
      if (width < 10.3) return width >= 8.2 ? 2 : 1
      const effective = Math.max(0, width - TRUNK_SHOULDER_ALLOWANCE_M - LANE_CALIBRATION_MARGIN_M)
      return Math.max(1, Math.min(6, Math.round(effective / LANE_CALIBRATION_UNIT_M)))
    }
    if (context?.isRampLike && (width < 8.4 || Math.abs(width - 12.0) < 0.25)) {
      return 1
    }
  }
  const effective = Math.max(0, width - LANE_CALIBRATION_MARGIN_M)
  return Math.max(1, Math.min(6, Math.round(effective / LANE_CALIBRATION_UNIT_M)))
}

interface SegRecord {
  lineIdx: number
  segIdx: number
  roadClass: AssistRoadClass
  nearEndpoint: boolean
  ax: number
  az: number
  bx: number
  bz: number
  dx: number
  dz: number
  halfW: number
}

interface ClearingZone {
  x: number
  z: number
  r2: number
}

function closestSegmentDistanceSq(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): { distSq: number; mx: number; mz: number } {
  const ux = bx - ax
  const uz = bz - az
  const vx = dx - cx
  const vz = dz - cz
  const wx = ax - cx
  const wz = az - cz

  const a = ux * ux + uz * uz
  const b = ux * vx + uz * vz
  const c = vx * vx + vz * vz
  const d = ux * wx + uz * wz
  const e = vx * wx + vz * wz
  const denom = a * c - b * b

  let sN: number
  let sD = denom
  let tN: number
  let tD = denom

  if (denom < 1e-6) {
    sN = 0
    sD = 1
    tN = e
    tD = c
  } else {
    sN = b * e - c * d
    tN = a * e - b * d
    if (sN < 0) {
      sN = 0
      tN = e
      tD = c
    } else if (sN > sD) {
      sN = sD
      tN = e + b
      tD = c
    }
  }

  if (tN < 0) {
    tN = 0
    if (-d < 0) {
      sN = 0
    } else if (-d > a) {
      sN = sD
    } else {
      sN = -d
      sD = a
    }
  } else if (tN > tD) {
    tN = tD
    if (-d + b < 0) {
      sN = 0
    } else if (-d + b > a) {
      sN = sD
    } else {
      sN = -d + b
      sD = a
    }
  }

  const sc = Math.abs(sN) < 1e-9 ? 0 : sN / sD
  const tc = Math.abs(tN) < 1e-9 ? 0 : tN / tD
  const px = ax + sc * ux
  const pz = az + sc * uz
  const qx = cx + tc * vx
  const qz = cz + tc * vz
  const rx = px - qx
  const rz = pz - qz
  return {
    distSq: rx * rx + rz * rz,
    mx: (px + qx) * 0.5,
    mz: (pz + qz) * 0.5,
  }
}

function detectJunctionClearings(lines: readonly RawRoadLine[]): ClearingZone[] {
  const grid = new Map<string, SegRecord[]>()
  const records: SegRecord[] = []

  const cellKey = (cx: number, cz: number) => `${cx},${cz}`

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    const coords = line.coords
    const pts = coords.length >>> 1
    if (pts < 2) continue
    const halfW = Math.max(2.5, line.width * 0.5)
    const cumLen = new Float64Array(pts)
    for (let si = 0; si < pts - 1; si++) {
      cumLen[si + 1] =
        cumLen[si] + Math.hypot(coords[(si + 1) * 2] - coords[si * 2], coords[(si + 1) * 2 + 1] - coords[si * 2 + 1])
    }
    const totalLen = cumLen[pts - 1]
    for (let si = 0; si < pts - 1; si++) {
      const ax = coords[si * 2]
      const az = coords[si * 2 + 1]
      const bx = coords[(si + 1) * 2]
      const bz = coords[(si + 1) * 2 + 1]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 0.25) continue
      const midAlong = (cumLen[si] + cumLen[si + 1]) * 0.5
      const nearEndpoint = midAlong <= MOTORWAY_ENDPOINT_CLEAR_M || totalLen - midAlong <= MOTORWAY_ENDPOINT_CLEAR_M
      const rec: SegRecord = {
        lineIdx: li,
        segIdx: si,
        roadClass: line.roadClass,
        nearEndpoint,
        ax,
        az,
        bx,
        bz,
        dx: (bx - ax) / len,
        dz: (bz - az) / len,
        halfW,
      }
      records.push(rec)
      const minCX = Math.floor(Math.min(ax, bx) / JUNCTION_GRID_CELL)
      const maxCX = Math.floor(Math.max(ax, bx) / JUNCTION_GRID_CELL)
      const minCZ = Math.floor(Math.min(az, bz) / JUNCTION_GRID_CELL)
      const maxCZ = Math.floor(Math.max(az, bz) / JUNCTION_GRID_CELL)
      for (let cx = minCX; cx <= maxCX; cx++) {
        for (let cz = minCZ; cz <= maxCZ; cz++) {
          const k = cellKey(cx, cz)
          let bucket = grid.get(k)
          if (!bucket) {
            bucket = []
            grid.set(k, bucket)
          }
          bucket.push(rec)
        }
      }
    }
  }

  const zones: ClearingZone[] = []

  for (let i = 0; i < records.length; i++) {
    const a = records[i]
    const minCX = Math.floor(Math.min(a.ax, a.bx) / JUNCTION_GRID_CELL) - 1
    const maxCX = Math.floor(Math.max(a.ax, a.bx) / JUNCTION_GRID_CELL) + 1
    const minCZ = Math.floor(Math.min(a.az, a.bz) / JUNCTION_GRID_CELL) - 1
    const maxCZ = Math.floor(Math.max(a.az, a.bz) / JUNCTION_GRID_CELL) + 1

    for (let cx = minCX; cx <= maxCX; cx++) {
      for (let cz = minCZ; cz <= maxCZ; cz++) {
        const bucket = grid.get(cellKey(cx, cz))
        if (!bucket) continue
        for (let bi = 0; bi < bucket.length; bi++) {
          const b = bucket[bi]
          if (b.lineIdx <= a.lineIdx) continue

          // Non-parallel crossing check
          const dot = Math.abs(a.dx * b.dx + a.dz * b.dz)
          if (dot >= JUNCTION_COS_LIMIT) continue

          // Through-motorways never have at-grade perpendicular intersections: steep crossings are
          // grade-separated overpasses/underpasses and must NOT erase highway bridge markings.
          if ((a.roadClass === 'motorway' && !a.nearEndpoint) || (b.roadClass === 'motorway' && !b.nearEndpoint)) {
            continue
          }

          const reach = Math.max(a.halfW, b.halfW) + 1.2
          const { distSq, mx, mz } = closestSegmentDistanceSq(a.ax, a.az, a.bx, a.bz, b.ax, b.az, b.bx, b.bz)
          if (distSq > reach * reach) continue

          const radius = Math.max(a.halfW, b.halfW) * 1.45 + 3.0
          // Merge nearby clearing zones to keep point-in-zone checks fast
          let merged = false
          for (let zi = zones.length - 1; zi >= Math.max(0, zones.length - 24); zi--) {
            const z = zones[zi]
            const dx = z.x - mx
            const dz = z.z - mz
            if (dx * dx + dz * dz < 16) {
              if (radius * radius > z.r2) z.r2 = radius * radius
              merged = true
              break
            }
          }
          if (!merged) {
            zones.push({ x: mx, z: mz, r2: radius * radius })
          }
        }
      }
    }
  }

  return zones
}

function buildZoneGrid(zones: readonly ClearingZone[]): Map<string, ClearingZone[]> {
  const grid = new Map<string, ClearingZone[]>()
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i]
    const r = Math.sqrt(z.r2)
    const x0 = Math.floor((z.x - r) / JUNCTION_GRID_CELL)
    const x1 = Math.floor((z.x + r) / JUNCTION_GRID_CELL)
    const z0 = Math.floor((z.z - r) / JUNCTION_GRID_CELL)
    const z1 = Math.floor((z.z + r) / JUNCTION_GRID_CELL)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = `${cx},${cz}`
        let b = grid.get(k)
        if (!b) {
          b = []
          grid.set(k, b)
        }
        b.push(z)
      }
    }
  }
  return grid
}

function isInsideClearing(grid: Map<string, ClearingZone[]>, x: number, z: number): boolean {
  const cx = Math.floor(x / JUNCTION_GRID_CELL)
  const cz = Math.floor(z / JUNCTION_GRID_CELL)
  const bucket = grid.get(`${cx},${cz}`)
  if (!bucket) return false
  for (let i = 0; i < bucket.length; i++) {
    const zone = bucket[i]
    const dx = x - zone.x
    const dz = z - zone.z
    if (dx * dx + dz * dz <= zone.r2) return true
  }
  return false
}

function polylineLengthAndTurn(coords: Float32Array): { totalLen: number; totalTurn: number } {
  const n = coords.length >>> 1
  let totalLen = 0
  let totalTurn = 0
  let prevDx = 0
  let prevDz = 0
  let hasPrev = false
  for (let i = 0; i < n - 1; i++) {
    const dx = coords[(i + 1) * 2] - coords[i * 2]
    const dz = coords[(i + 1) * 2 + 1] - coords[i * 2 + 1]
    const l = Math.hypot(dx, dz)
    if (l < 0.2) continue
    totalLen += l
    const ux = dx / l
    const uz = dz / l
    if (hasPrev) {
      const dot = Math.max(-1, Math.min(1, prevDx * ux + prevDz * uz))
      totalTurn += Math.acos(dot)
    }
    prevDx = ux
    prevDz = uz
    hasPrev = true
  }
  return { totalLen, totalTurn }
}

interface MarkingCollector {
  dashWhite: number[]
  centerYellow: number[]
  centerSolid: number[]
  edgeWhite: number[]
}

function pushOffsetRunSegments(
  runX: readonly number[],
  runZ: readonly number[],
  offset: number,
  dashed: boolean,
  target: number[],
) {
  const n = runX.length
  if (n < 2) return

  // Compute offset polyline vertices using averaged local normals.
  const ox = new Float64Array(n)
  const oz = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let nx = 0
    let nz = 0
    if (i > 0) {
      const dx = runX[i] - runX[i - 1]
      const dz = runZ[i] - runZ[i - 1]
      const l = Math.hypot(dx, dz)
      if (l > 1e-4) {
        nx += -dz / l
        nz += dx / l
      }
    }
    if (i + 1 < n) {
      const dx = runX[i + 1] - runX[i]
      const dz = runZ[i + 1] - runZ[i]
      const l = Math.hypot(dx, dz)
      if (l > 1e-4) {
        nx += -dz / l
        nz += dx / l
      }
    }
    const nl = Math.hypot(nx, nz)
    if (nl > 1e-4) {
      ox[i] = runX[i] + (nx / nl) * offset
      oz[i] = runZ[i] + (nz / nl) * offset
    } else {
      ox[i] = runX[i]
      oz[i] = runZ[i]
    }
  }

  // Cumulative arc length along offset polyline
  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(ox[i] - ox[i - 1], oz[i] - oz[i - 1])
  }
  const totalLen = cum[n - 1]
  if (totalLen < 2.2) return

  const sampleAt = (s: number): [number, number] => {
    if (s <= 0) return [ox[0], oz[0]]
    if (s >= totalLen) return [ox[n - 1], oz[n - 1]]
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1
      if (cum[mid] <= s) lo = mid
      else hi = mid
    }
    const seg = cum[hi] - cum[lo]
    const t = seg > 1e-6 ? (s - cum[lo]) / seg : 0
    return [ox[lo] + (ox[hi] - ox[lo]) * t, oz[lo] + (oz[hi] - oz[lo]) * t]
  }

  if (dashed) {
    // Anchor dash phase to world coordinates of the start point so adjacent segments stay consistent.
    const startPhase = (((Math.abs(ox[0]) + Math.abs(oz[0])) % DASH_CYCLE_M) + DASH_CYCLE_M) % DASH_CYCLE_M
    let s = startPhase > DASH_LENGTH_M ? DASH_CYCLE_M - startPhase : 0
    while (s + 1.2 < totalLen) {
      const e = Math.min(totalLen, s + DASH_LENGTH_M)
      const [ax, az] = sampleAt(s)
      const [bx, bz] = sampleAt(e)
      target.push(ax, az, bx, bz)
      s += DASH_CYCLE_M
    }
  } else {
    let s = 0
    while (s < totalLen - 0.2) {
      const e = Math.min(totalLen, s + SOLID_STEP_M)
      const [ax, az] = sampleAt(s)
      const [bx, bz] = sampleAt(e)
      target.push(ax, az, bx, bz)
      s = e
    }
  }
}

function buildMarkingChunks(style: AssistMarkingStyle, raw: readonly number[]): AssistMarkingSegments[] {
  if (raw.length < 4) return []
  // Chunk into groups of 64 segments so AABB culling skips distant roads cheaply.
  const SEG_FLOATS = 4
  const CHUNK_SEGS = 64
  const out: AssistMarkingSegments[] = []
  for (let start = 0; start < raw.length; start += CHUNK_SEGS * SEG_FLOATS) {
    const end = Math.min(raw.length, start + CHUNK_SEGS * SEG_FLOATS)
    const segs = new Float32Array(end - start)
    let minX = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxZ = -Infinity
    for (let i = start; i < end; i += 2) {
      const x = raw[i]
      const z = raw[i + 1]
      segs[i - start] = x
      segs[i - start + 1] = z
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    out.push({ style, segments: segs, minX, minZ, maxX, maxZ })
  }
  return out
}

interface EmittedSeg {
  lineIdx: number
  ax: number
  az: number
  bx: number
  bz: number
  dx: number
  dz: number
  halfW: number
}

function roadClassPriority(roadClass: AssistRoadClass): number {
  switch (roadClass) {
    case 'motorway':
      return 4
    case 'trunk':
      return 3
    case 'local':
      return 2
    default:
      return 1
  }
}

function registerEmittedSeg(grid: Map<string, EmittedSeg[]>, seg: EmittedSeg) {
  const x0 = Math.floor(Math.min(seg.ax, seg.bx) / OVERLAP_GRID_CELL)
  const x1 = Math.floor(Math.max(seg.ax, seg.bx) / OVERLAP_GRID_CELL)
  const z0 = Math.floor(Math.min(seg.az, seg.bz) / OVERLAP_GRID_CELL)
  const z1 = Math.floor(Math.max(seg.az, seg.bz) / OVERLAP_GRID_CELL)
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      const k = `${cx},${cz}`
      let b = grid.get(k)
      if (!b) {
        b = []
        grid.set(k, b)
      }
      b.push(seg)
    }
  }
}

/**
 * Checks whether a sub-segment `(ax, az) -> (bx, bz)` of `lineIdx` overlaps an already-emitted
 * higher-priority carriageway in a nearly parallel / shallow-merge direction (e.g. duplicate
 * roundabout `(from, to)` curves, highway gore/taper ramps, or multi-lane toll-plaza fans).
 */
function overlapsEmittedCarriageway(
  grid: Map<string, EmittedSeg[]>,
  lineIdx: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  dx: number,
  dz: number,
  halfW: number,
): boolean {
  const mx = (ax + bx) * 0.5
  const mz = (az + bz) * 0.5
  const cx0 = Math.floor(mx / OVERLAP_GRID_CELL)
  const cz0 = Math.floor(mz / OVERLAP_GRID_CELL)
  for (let cx = cx0 - 1; cx <= cx0 + 1; cx++) {
    for (let cz = cz0 - 1; cz <= cz0 + 1; cz++) {
      const bucket = grid.get(`${cx},${cz}`)
      if (!bucket) continue
      for (let i = 0; i < bucket.length; i++) {
        const other = bucket[i]
        if (other.lineIdx === lineIdx) continue
        const dot = Math.abs(dx * other.dx + dz * other.dz)
        if (dot < OVERLAP_COS_LIMIT) continue
        const reach = Math.max(halfW, other.halfW) + 1.2
        const { distSq } = closestSegmentDistanceSq(ax, az, bx, bz, other.ax, other.az, other.bx, other.bz)
        if (distSq <= reach * reach) return true
      }
    }
  }
  return false
}

/**
 * Detects paired one-way carriageways of divided highways (both motorway mainlines and divided
 * trunk expressways), recording both whether each line has a parallel twin and which normal side
 * (`+1` or `-1` along `(-dz, dx)`) faces the central median. Works identically for RHT and LHT.
 */
function detectDividedTwinInfo(lines: readonly RawRoadLine[]): { isTwin: Uint8Array; medianSide: Int8Array } {
  const isTwin = new Uint8Array(lines.length)
  const medianSide = new Int8Array(lines.length)
  if (lines.length < 2) return { isTwin, medianSide }

  interface TwinSeg {
    lineIdx: number
    roadClass: AssistRoadClass
    ax: number
    az: number
    bx: number
    bz: number
    dx: number
    dz: number
    len: number
  }

  const grid = new Map<string, TwinSeg[]>()
  const segs: TwinSeg[] = []

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    if ((line.roadClass !== 'motorway' && line.roadClass !== 'trunk') || line.width < 6.8) continue
    const coords = line.coords
    const pts = coords.length >>> 1
    for (let i = 0; i < pts - 1; i++) {
      const ax = coords[i * 2]
      const az = coords[i * 2 + 1]
      const bx = coords[(i + 1) * 2]
      const bz = coords[(i + 1) * 2 + 1]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 3.0) continue
      const rec: TwinSeg = {
        lineIdx: li,
        roadClass: line.roadClass,
        ax,
        az,
        bx,
        bz,
        dx: (bx - ax) / len,
        dz: (bz - az) / len,
        len,
      }
      segs.push(rec)
      const x0 = Math.floor(Math.min(ax, bx) / 32)
      const x1 = Math.floor(Math.max(ax, bx) / 32)
      const z0 = Math.floor(Math.min(az, bz) / 32)
      const z1 = Math.floor(Math.max(az, bz) / 32)
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const k = `${cx},${cz}`
          let b = grid.get(k)
          if (!b) {
            b = []
            grid.set(k, b)
          }
          b.push(rec)
        }
      }
    }
  }

  const matchedLen = new Float64Array(lines.length)
  const medianVote = new Float64Array(lines.length)
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i]
    const mx = (a.ax + a.bx) * 0.5
    const mz = (a.az + a.bz) * 0.5
    const cx0 = Math.floor(mx / 32)
    const cz0 = Math.floor(mz / 32)
    let bestLat = Infinity
    let bestSigned = 0
    for (let cx = cx0 - 1; cx <= cx0 + 1; cx++) {
      for (let cz = cz0 - 1; cz <= cz0 + 1; cz++) {
        const bucket = grid.get(`${cx},${cz}`)
        if (!bucket) continue
        for (let bi = 0; bi < bucket.length; bi++) {
          const b = bucket[bi]
          if (b.lineIdx === a.lineIdx || b.roadClass !== a.roadClass) continue
          const dot = Math.abs(a.dx * b.dx + a.dz * b.dz)
          if (dot < DIVIDED_COS_LIMIT) continue
          // Project midpoint of `a` onto segment `b` to verify longitudinal overlap & lateral separation
          const vx = mx - b.ax
          const vz = mz - b.az
          const proj = vx * b.dx + vz * b.dz
          if (proj < -4 || proj > b.len + 4) continue
          const lat = Math.abs(vx * -b.dz + vz * b.dx)
          if (lat >= DIVIDED_MIN_SEP_M && lat <= DIVIDED_MAX_SEP_M && lat < bestLat) {
            bestLat = lat
            const qx = b.ax + b.dx * proj
            const qz = b.az + b.dz * proj
            // Vector from `a` toward `b` (median) projected onto `a`'s positive normal `(-a.dz, a.dx)`
            bestSigned = (qx - mx) * -a.dz + (qz - mz) * a.dx
          }
        }
      }
    }
    if (bestLat < Infinity) {
      matchedLen[a.lineIdx] += a.len
      if (Math.abs(bestSigned) > 0.5) {
        medianVote[a.lineIdx] += (bestSigned > 0 ? 1 : -1) * a.len
      }
      if (matchedLen[a.lineIdx] >= 18.0) {
        isTwin[a.lineIdx] = 1
      }
    }
  }

  for (let li = 0; li < lines.length; li++) {
    if (isTwin[li] && Math.abs(medianVote[li]) >= 6.0) {
      medianSide[li] = medianVote[li] > 0 ? 1 : -1
    }
  }

  return { isTwin, medianSide }
}

/**
 * On legacy tiles (`builder <= 48`), prefab junction connectors on motorways carry the hardcoded
 * `RoadClass::Motorway.typical_width() == 16.0 m`, causing 2-lane (`12.5 m`) or 1-lane (`8.0 m`)
 * motorway prefabs to inflate to 3 lanes. Inherit the width of directly connected real road lines.
 */
function resolveLegacyPrefabMotorwayWidths(lines: readonly RawRoadLine[]): Float64Array {
  const resolved = new Float64Array(lines.length)
  for (let i = 0; i < lines.length; i++) resolved[i] = lines[i].width

  interface EndpointInfo {
    x: number
    z: number
    width: number
  }
  const realEndpoints: EndpointInfo[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.roadClass !== 'motorway' || l.lanes !== undefined) continue
    if (Math.abs(l.width - 16.0) < 0.25) continue
    const pts = l.coords.length >>> 1
    if (pts < 2) continue
    realEndpoints.push({ x: l.coords[0], z: l.coords[1], width: l.width })
    realEndpoints.push({ x: l.coords[(pts - 1) * 2], z: l.coords[(pts - 1) * 2 + 1], width: l.width })
  }
  if (realEndpoints.length === 0) return resolved

  const SNAP_R2 = 8.0 * 8.0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.roadClass !== 'motorway' || l.lanes !== undefined) continue
    if (Math.abs(l.width - 16.0) >= 0.25) continue
    const pts = l.coords.length >>> 1
    if (pts < 2) continue
    const sx = l.coords[0]
    const sz = l.coords[1]
    const ex = l.coords[(pts - 1) * 2]
    const ez = l.coords[(pts - 1) * 2 + 1]
    let minConnected = Infinity
    for (let j = 0; j < realEndpoints.length; j++) {
      const ep = realEndpoints[j]
      const ds = (ep.x - sx) * (ep.x - sx) + (ep.z - sz) * (ep.z - sz)
      const de = (ep.x - ex) * (ep.x - ex) + (ep.z - ez) * (ep.z - ez)
      if (ds <= SNAP_R2 || de <= SNAP_R2) {
        if (ep.width < minConnected) minConnected = ep.width
      }
    }
    if (minConnected < Infinity) {
      resolved[i] = minConnected
    }
  }
  return resolved
}

/** Shifts a world-space polyline laterally by `offset` metres along its local averaged normal `(-dz, dx)`. */
function shiftPolyline(coords: Float32Array, offset: number): Float32Array {
  if (Math.abs(offset) < 1e-3) return coords
  const pts = coords.length >>> 1
  if (pts < 2) return coords
  const out = new Float32Array(coords.length)
  for (let i = 0; i < pts; i++) {
    let nx = 0
    let nz = 0
    if (i > 0) {
      const dx = coords[i * 2] - coords[(i - 1) * 2]
      const dz = coords[i * 2 + 1] - coords[(i - 1) * 2 + 1]
      const l = Math.hypot(dx, dz)
      if (l > 1e-4) {
        nx += -dz / l
        nz += dx / l
      }
    }
    if (i + 1 < pts) {
      const dx = coords[(i + 1) * 2] - coords[i * 2]
      const dz = coords[(i + 1) * 2 + 1] - coords[i * 2 + 1]
      const l = Math.hypot(dx, dz)
      if (l > 1e-4) {
        nx += -dz / l
        nz += dx / l
      }
    }
    const nl = Math.hypot(nx, nz)
    if (nl > 1e-4) {
      out[i * 2] = coords[i * 2] + (nx / nl) * offset
      out[i * 2 + 1] = coords[i * 2 + 1] + (nz / nl) * offset
    } else {
      out[i * 2] = coords[i * 2]
      out[i * 2 + 1] = coords[i * 2 + 1]
    }
  }
  return out
}

function appendDriveCorridors(
  coords: Float32Array,
  driveWidth: number,
  roadClass: AssistRoadClass,
  tunnel: boolean,
  out: AssistDriveCorridor[],
) {
  const rawPts = coords.length >>> 1
  if (rawPts < 2) return

  // Subdivide long thinned straight segments so every corridor chunk is <= CORRIDOR_CHUNK_M
  // and reliably intersects short `level > 0` overpass bridge decks.
  const subX: number[] = [coords[0]]
  const subZ: number[] = [coords[1]]
  for (let i = 1; i < rawPts; i++) {
    const ax = coords[(i - 1) * 2]
    const az = coords[(i - 1) * 2 + 1]
    const bx = coords[i * 2]
    const bz = coords[i * 2 + 1]
    const segLen = Math.hypot(bx - ax, bz - az)
    if (segLen < 1e-4) continue
    const steps = Math.max(1, Math.ceil(segLen / CORRIDOR_CHUNK_M))
    for (let s = 1; s <= steps; s++) {
      const t = s / steps
      subX.push(ax + (bx - ax) * t)
      subZ.push(az + (bz - az) * t)
    }
  }
  const pts = subX.length
  if (pts < 2) return

  const halfW = Math.max(1.8, driveWidth * 0.5)
  const leftX = new Float32Array(pts)
  const leftZ = new Float32Array(pts)
  const rightX = new Float32Array(pts)
  const rightZ = new Float32Array(pts)

  for (let i = 0; i < pts; i++) {
    let nx = 0
    let nz = 0
    if (i > 0) {
      const dx = subX[i] - subX[i - 1]
      const dz = subZ[i] - subZ[i - 1]
      const l = Math.hypot(dx, dz)
      if (l > 1e-4) {
        nx += -dz / l
        nz += dx / l
      }
    }
    if (i + 1 < pts) {
      const dx = subX[i + 1] - subX[i]
      const dz = subZ[i + 1] - subZ[i]
      const l = Math.hypot(dx, dz)
      if (l > 1e-4) {
        nx += -dz / l
        nz += dx / l
      }
    }
    const nl = Math.hypot(nx, nz) || 1
    const ox = (nx / nl) * halfW
    const oz = (nz / nl) * halfW
    leftX[i] = subX[i] - ox
    leftZ[i] = subZ[i] - oz
    rightX[i] = subX[i] + ox
    rightZ[i] = subZ[i] + oz
  }

  let chunkStart = 0
  let chunkLen = 0
  for (let i = 1; i < pts; i++) {
    chunkLen += Math.hypot(subX[i] - subX[i - 1], subZ[i] - subZ[i - 1])
    if (chunkLen >= CORRIDOR_CHUNK_M - 0.5 || i === pts - 1) {
      const span = i - chunkStart + 1
      if (span >= 2) {
        const ring = new Float32Array(span * 4)
        let minX = Infinity
        let minZ = Infinity
        let maxX = -Infinity
        let maxZ = -Infinity
        for (let k = 0; k < span; k++) {
          const idx = chunkStart + k
          const lx = leftX[idx]
          const lz = leftZ[idx]
          ring[k * 2] = lx
          ring[k * 2 + 1] = lz
          if (lx < minX) minX = lx
          if (lx > maxX) maxX = lx
          if (lz < minZ) minZ = lz
          if (lz > maxZ) maxZ = lz
        }
        for (let k = 0; k < span; k++) {
          const idx = i - k
          const rx = rightX[idx]
          const rz = rightZ[idx]
          ring[(span + k) * 2] = rx
          ring[(span + k) * 2 + 1] = rz
          if (rx < minX) minX = rx
          if (rx > maxX) maxX = rx
          if (rz < minZ) minZ = rz
          if (rz > maxZ) maxZ = rz
        }
        const midIdx = chunkStart + (span >> 1)
        out.push({
          roadClass,
          tunnel,
          coords: ring,
          startX: subX[chunkStart],
          startZ: subZ[chunkStart],
          midX: subX[midIdx],
          midZ: subZ[midIdx],
          endX: subX[i],
          endZ: subZ[i],
          minX,
          minZ,
          maxX,
          maxZ,
        })
      }
      chunkStart = i
      chunkLen = 0
    }
  }
}

/**
 * Generates intersection-cleared, overlap-deduplicated ETS2 and ATS lane markings (plus authoritative
 * drivable-corridor polygons when `lanes` / `driveWidth` metadata is present) from decoded `road` LineStrings.
 */
export function extractRoadMarkings(lines: readonly RawRoadLine[]): {
  hasDriveMeta: boolean
  ets: AssistMarkingSegments[]
  ats: AssistMarkingSegments[]
  driveCorridors: AssistDriveCorridor[]
} {
  if (lines.length === 0) return { hasDriveMeta: false, ets: [], ats: [], driveCorridors: [] }
  const zones = detectJunctionClearings(lines)
  const zoneGrid = buildZoneGrid(zones)

  const hasDriveMeta = lines.some((l) => l.lanes !== undefined && l.driveWidth !== undefined)
  const dividedInfo = detectDividedTwinInfo(lines)
  const effectiveWidths = hasDriveMeta ? null : resolveLegacyPrefabMotorwayWidths(lines)

  const laneCounts = new Int32Array(lines.length)
  const driveWidths = new Float64Array(lines.length)
  const totalLens = new Float64Array(lines.length)
  const totalTurns = new Float64Array(lines.length)
  const order = new Int32Array(lines.length)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const effWidth = effectiveWidths ? effectiveWidths[i] : line.width
    const { totalLen, totalTurn } = polylineLengthAndTurn(line.coords)
    totalLens[i] = totalLen
    totalTurns[i] = totalTurn
    const isRampLike = totalTurn > 0.35 || (totalLen > 6 && totalTurn / totalLen > 0.006) || totalLen < 80

    if (typeof line.lanes === 'number' && Number.isFinite(line.lanes) && line.lanes >= 1) {
      laneCounts[i] = Math.min(8, Math.round(line.lanes))
    } else {
      laneCounts[i] = inferLaneCountFromWidth(effWidth, {
        roadClass: line.roadClass,
        isDividedTwin: dividedInfo.isTwin[i] === 1,
        isRampLike,
      })
    }

    if (typeof line.driveWidth === 'number' && Number.isFinite(line.driveWidth) && line.driveWidth > 1.5) {
      driveWidths[i] = line.driveWidth
    } else {
      const lanes = laneCounts[i]
      if (line.roadClass === 'motorway') {
        driveWidths[i] = Math.min(effWidth, lanes * SCS_GAME_LANE_M)
      } else {
        driveWidths[i] = Math.min(lanes * SCS_GAME_LANE_M, Math.max(lanes * 3.4, effWidth - 0.8))
      }
    }
    order[i] = i
  }

  // Process longer / wider primary carriageways before shorter prefab junction/roundabout connectors
  // so duplicate overlapping arcs and shallow ramp merge tails are cleanly suppressed.
  order.sort((a, b) => {
    const scoreA = roadClassPriority(lines[a].roadClass) * 1000 + lines[a].width * 12 + Math.min(totalLens[a], 400)
    const scoreB = roadClassPriority(lines[b].roadClass) * 1000 + lines[b].width * 12 + Math.min(totalLens[b], 400)
    return scoreB - scoreA
  })

  const emittedGrid = new Map<string, EmittedSeg[]>()

  const etsCol: MarkingCollector = { dashWhite: [], centerYellow: [], centerSolid: [], edgeWhite: [] }
  const atsCol: MarkingCollector = { dashWhite: [], centerYellow: [], centerSolid: [], edgeWhite: [] }
  const driveCorridors: AssistDriveCorridor[] = []

  const runX: number[] = []
  const runZ: number[] = []

  const flushRun = (
    lanes: number,
    driveW: number,
    roadClass: AssistRoadClass,
    oneWayLike: boolean,
    emitDriveEdges: boolean,
  ) => {
    if (runX.length < 2) {
      runX.length = 0
      runZ.length = 0
      return
    }
    if (emitDriveEdges) {
      const edgeOff = driveW * 0.5
      pushOffsetRunSegments(runX, runZ, -edgeOff, false, etsCol.edgeWhite)
      pushOffsetRunSegments(runX, runZ, edgeOff, false, etsCol.edgeWhite)
      pushOffsetRunSegments(runX, runZ, -edgeOff, false, atsCol.edgeWhite)
      pushOffsetRunSegments(runX, runZ, edgeOff, false, atsCol.edgeWhite)
    }
    if (lanes >= 2) {
      const laneStep = Math.min(SCS_GAME_LANE_M, Math.max(3.2, driveW / lanes))
      const isOneWay = roadClass === 'motorway' || oneWayLike

      if (lanes === 2) {
        // 2-lane road: ONLY 1 center divider (never 4 lanes!)
        pushOffsetRunSegments(runX, runZ, 0, true, etsCol.dashWhite)
        if (isOneWay) {
          pushOffsetRunSegments(runX, runZ, 0, true, atsCol.dashWhite)
        } else {
          pushOffsetRunSegments(runX, runZ, -0.13, false, atsCol.centerYellow)
          pushOffsetRunSegments(runX, runZ, 0.13, false, atsCol.centerYellow)
        }
      } else if (lanes === 3) {
        const off = laneStep * 0.5
        pushOffsetRunSegments(runX, runZ, -off, true, etsCol.dashWhite)
        pushOffsetRunSegments(runX, runZ, off, true, etsCol.dashWhite)
        pushOffsetRunSegments(runX, runZ, -off, true, atsCol.dashWhite)
        pushOffsetRunSegments(runX, runZ, off, true, atsCol.dashWhite)
      } else if (lanes === 4) {
        if (isOneWay) {
          pushOffsetRunSegments(runX, runZ, 0, true, etsCol.dashWhite)
          pushOffsetRunSegments(runX, runZ, 0, true, atsCol.dashWhite)
        } else {
          pushOffsetRunSegments(runX, runZ, 0, false, etsCol.centerSolid)
          pushOffsetRunSegments(runX, runZ, -0.14, false, atsCol.centerYellow)
          pushOffsetRunSegments(runX, runZ, 0.14, false, atsCol.centerYellow)
        }
        pushOffsetRunSegments(runX, runZ, -laneStep, true, etsCol.dashWhite)
        pushOffsetRunSegments(runX, runZ, laneStep, true, etsCol.dashWhite)
        pushOffsetRunSegments(runX, runZ, -laneStep, true, atsCol.dashWhite)
        pushOffsetRunSegments(runX, runZ, laneStep, true, atsCol.dashWhite)
      } else {
        // 5-8 lane wide carriageways
        const halfSpan = (lanes - 1) * laneStep * 0.5
        for (let k = 0; k < lanes - 1; k++) {
          const off = -halfSpan + k * laneStep
          pushOffsetRunSegments(runX, runZ, off, true, etsCol.dashWhite)
          pushOffsetRunSegments(runX, runZ, off, true, atsCol.dashWhite)
        }
      }
    }
    runX.length = 0
    runZ.length = 0
  }

  for (let oi = 0; oi < order.length; oi++) {
    const li = order[oi]
    const line = lines[li]
    const lanes = laneCounts[li]
    const driveW = driveWidths[li]
    const effWidth = effectiveWidths ? effectiveWidths[li] : line.width
    const hasExplicit = typeof line.lanes === 'number' && typeof line.driveWidth === 'number'
    const isOneWay =
      typeof line.oneway === 'boolean'
        ? line.oneway
        : line.roadClass === 'motorway' ||
          dividedInfo.isTwin[li] === 1 ||
          totalTurns[li] > 1.05 ||
          (totalLens[li] > 12 && totalTurns[li] / totalLens[li] > 0.014)
    const excessShoulder = effWidth - driveW
    const hasShoulder = excessShoulder >= 1.0
    const legacyDividedShoulder =
      !hasExplicit &&
      line.roadClass === 'motorway' &&
      dividedInfo.isTwin[li] === 1 &&
      dividedInfo.medianSide[li] !== 0 &&
      excessShoulder >= 1.5
    const emitCorridor = (hasExplicit && line.roadClass === 'motorway') || legacyDividedShoulder
    const emitDriveEdges =
      (hasExplicit && (line.roadClass === 'motorway' || (line.roadClass === 'trunk' && hasShoulder))) ||
      legacyDividedShoulder

    if (lanes < 2 && !emitDriveEdges) continue

    const rawCoords = line.coords
    const pts = rawCoords.length >>> 1
    if (pts < 2) continue

    const totalLen = totalLens[li]
    const totalTurn = totalTurns[li]

    // Filter out short high-curvature junction-internal turning connectors (`RoadLine::junction`)
    if (totalLen < 42 && totalTurn > 0.72) {
      const midIdx = pts >>> 1
      if (isInsideClearing(zoneGrid, rawCoords[midIdx * 2], rawCoords[midIdx * 2 + 1])) {
        continue
      }
    }

    // On legacy divided motorways (`builder <= 48`), shift the surface-centered polyline inward
    // toward the central median so lane dividers and driving edges align with true driving lanes.
    const coords = legacyDividedShoulder
      ? shiftPolyline(rawCoords, Math.min(excessShoulder * 0.42, 1.75) * dividedInfo.medianSide[li])
      : rawCoords

    if (emitCorridor) {
      appendDriveCorridors(coords, driveW, line.roadClass, line.tunnel, driveCorridors)
    }

    const halfW = Math.max(2.5, (hasExplicit ? driveW : line.width) * 0.5)

    runX.length = 0
    runZ.length = 0

    for (let i = 0; i < pts - 1; i++) {
      const ax = coords[i * 2]
      const az = coords[i * 2 + 1]
      const bx = coords[(i + 1) * 2]
      const bz = coords[(i + 1) * 2 + 1]
      const segLen = Math.hypot(bx - ax, bz - az)
      if (segLen < 0.2) continue
      const udx = (bx - ax) / segLen
      const udz = (bz - az) / segLen

      const steps = Math.max(1, Math.ceil(segLen / 4.0))
      for (let s = 0; s < steps; s++) {
        const t0 = s / steps
        const t1 = (s + 1) / steps
        const p0x = ax + (bx - ax) * t0
        const p0z = az + (bz - az) * t0
        const p1x = ax + (bx - ax) * t1
        const p1z = az + (bz - az) * t1
        const mx = (p0x + p1x) * 0.5
        const mz = (p0z + p1z) * 0.5

        if (
          isInsideClearing(zoneGrid, mx, mz) ||
          overlapsEmittedCarriageway(emittedGrid, li, p0x, p0z, p1x, p1z, udx, udz, halfW)
        ) {
          flushRun(lanes, driveW, line.roadClass, isOneWay, emitDriveEdges)
        } else {
          if (runX.length === 0) {
            runX.push(p0x)
            runZ.push(p0z)
          }
          runX.push(p1x)
          runZ.push(p1z)
          registerEmittedSeg(emittedGrid, {
            lineIdx: li,
            ax: p0x,
            az: p0z,
            bx: p1x,
            bz: p1z,
            dx: udx,
            dz: udz,
            halfW,
          })
        }
      }
    }
    flushRun(lanes, driveW, line.roadClass, isOneWay, emitDriveEdges)
  }

  return {
    hasDriveMeta,
    ets: [
      ...buildMarkingChunks('dashWhite', etsCol.dashWhite),
      ...buildMarkingChunks('centerSolid', etsCol.centerSolid),
      ...buildMarkingChunks('edgeWhite', etsCol.edgeWhite),
    ],
    ats: [
      ...buildMarkingChunks('dashWhite', atsCol.dashWhite),
      ...buildMarkingChunks('centerYellow', atsCol.centerYellow),
      ...buildMarkingChunks('edgeWhite', atsCol.edgeWhite),
    ],
    driveCorridors,
  }
}

/** Extrudes `road` polylines into fallback road polygons for older maps lacking `surfaces` tiles. */
export function extrudeFallbackRoadPolygons(lines: readonly RawRoadLine[]): AssistSurfacePolygon[] {
  const out: AssistSurfacePolygon[] = []
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    const pts = line.coords.length >>> 1
    if (pts < 2) continue
    const halfW = Math.max(2.6, line.width * 0.5)
    const leftX = new Float32Array(pts)
    const leftZ = new Float32Array(pts)
    const rightX = new Float32Array(pts)
    const rightZ = new Float32Array(pts)

    for (let i = 0; i < pts; i++) {
      let nx = 0
      let nz = 0
      if (i > 0) {
        const dx = line.coords[i * 2] - line.coords[(i - 1) * 2]
        const dz = line.coords[i * 2 + 1] - line.coords[(i - 1) * 2 + 1]
        const l = Math.hypot(dx, dz)
        if (l > 1e-4) {
          nx += -dz / l
          nz += dx / l
        }
      }
      if (i + 1 < pts) {
        const dx = line.coords[(i + 1) * 2] - line.coords[i * 2]
        const dz = line.coords[(i + 1) * 2 + 1] - line.coords[i * 2 + 1]
        const l = Math.hypot(dx, dz)
        if (l > 1e-4) {
          nx += -dz / l
          nz += dx / l
        }
      }
      const nl = Math.hypot(nx, nz) || 1
      const ox = (nx / nl) * halfW
      const oz = (nz / nl) * halfW
      leftX[i] = line.coords[i * 2] - ox
      leftZ[i] = line.coords[i * 2 + 1] - oz
      rightX[i] = line.coords[i * 2] + ox
      rightZ[i] = line.coords[i * 2 + 1] + oz
    }

    const nVerts = pts * 2
    const coords = new Float32Array(nVerts * 2)
    const borderFlags = new Uint8Array(nVerts)
    let minX = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxZ = -Infinity

    for (let i = 0; i < pts; i++) {
      const x = leftX[i]
      const z = leftZ[i]
      coords[i * 2] = x
      coords[i * 2 + 1] = z
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    borderFlags[pts - 1] = 1 // End cap
    for (let i = 0; i < pts; i++) {
      const ri = pts - 1 - i
      const x = rightX[ri]
      const z = rightZ[ri]
      coords[(pts + i) * 2] = x
      coords[(pts + i) * 2 + 1] = z
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    borderFlags[nVerts - 1] = 1 // Start cap

    out.push({
      kind: line.tunnel ? 'tunnel' : 'road',
      roadClass: line.roadClass,
      level: 0,
      rings: [{ coords, borderFlags, minX, minZ, maxX, maxZ }],
      minX,
      minZ,
      maxX,
      maxZ,
    })
  }
  return out
}

function pointInSurfaceRing(x: number, z: number, ring: WorldRing): boolean {
  if (x < ring.minX || x > ring.maxX || z < ring.minZ || z > ring.maxZ) return false
  const coords = ring.coords
  const n = coords.length >>> 1
  if (n < 3) return false
  let inside = false
  let j = n - 1
  for (let i = 0; i < n; i++) {
    const xi = coords[i * 2]
    const zi = coords[i * 2 + 1]
    const xj = coords[j * 2]
    const zj = coords[j * 2 + 1]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside
    }
    j = i
  }
  return inside
}

function pointInSurfacePoly(x: number, z: number, poly: AssistSurfacePolygon): boolean {
  if (x < poly.minX || x > poly.maxX || z < poly.minZ || z > poly.maxZ) return false
  let inside = false
  for (let ri = 0; ri < poly.rings.length; ri++) {
    if (pointInSurfaceRing(x, z, poly.rings[ri])) inside = !inside
  }
  return inside
}

/**
 * Suppresses internal transverse seam edges between touching `level === 0` drivable (`road`/`tunnel`)
 * surface polygons within a tile (e.g. `raised=false <-> raised=true` bridge approaches, tunnel
 * portals, road-class transitions, or `cut_up` splits) so no fake white bars are stroked across roads.
 */
export function suppressInternalSurfaceSeams(polygons: readonly AssistSurfacePolygon[]): void {
  const drivable: AssistSurfacePolygon[] = []
  for (let i = 0; i < polygons.length; i++) {
    const p = polygons[i]
    if (p.level === 0 && p.kind !== 'quiet') drivable.push(p)
  }
  if (drivable.length < 2) return

  const PROBE_M = 0.45
  const MARGIN_M = 0.8
  for (let ai = 0; ai < drivable.length; ai++) {
    const polyA = drivable[ai]
    const neighbors: AssistSurfacePolygon[] = []
    for (let bi = 0; bi < drivable.length; bi++) {
      if (bi === ai) continue
      const polyB = drivable[bi]
      if (
        polyB.maxX < polyA.minX - MARGIN_M ||
        polyB.minX > polyA.maxX + MARGIN_M ||
        polyB.maxZ < polyA.minZ - MARGIN_M ||
        polyB.minZ > polyA.maxZ + MARGIN_M
      ) {
        continue
      }
      neighbors.push(polyB)
    }
    if (neighbors.length === 0) continue

    for (let ri = 0; ri < polyA.rings.length; ri++) {
      const ring = polyA.rings[ri]
      const coords = ring.coords
      const flags = ring.borderFlags
      const n = coords.length >>> 1
      for (let i = 0; i < n; i++) {
        if (flags[i] !== 0) continue
        const j = i + 1 < n ? i + 1 : 0
        const ax = coords[i * 2]
        const az = coords[i * 2 + 1]
        const bx = coords[j * 2]
        const bz = coords[j * 2 + 1]
        const len = Math.hypot(bx - ax, bz - az)
        if (len < 0.05) continue
        const nx = -(bz - az) / len
        const nz = (bx - ax) / len

        let bothStationsInternal = true
        for (const t of [0.25, 0.75] as const) {
          const px = ax + (bx - ax) * t
          const pz = az + (bz - az) * t
          const p1x = px + nx * PROBE_M
          const p1z = pz + nz * PROBE_M
          const p2x = px - nx * PROBE_M
          const p2z = pz - nz * PROBE_M

          let in1 = pointInSurfacePoly(p1x, p1z, polyA)
          let in2 = pointInSurfacePoly(p2x, p2z, polyA)
          let hitNeighbor = false
          for (let ni = 0; ni < neighbors.length; ni++) {
            const nb = neighbors[ni]
            if (!in1 && pointInSurfacePoly(p1x, p1z, nb)) {
              in1 = true
              hitNeighbor = true
            }
            if (!in2 && pointInSurfacePoly(p2x, p2z, nb)) {
              in2 = true
              hitNeighbor = true
            }
            if (in1 && in2 && hitNeighbor) break
          }
          if (!hitNeighbor) {
            for (let ni = 0; ni < neighbors.length; ni++) {
              const nb = neighbors[ni]
              if (pointInSurfacePoly(p1x, p1z, nb) || pointInSurfacePoly(p2x, p2z, nb)) {
                hitNeighbor = true
                break
              }
            }
          }
          if (!(in1 && in2 && hitNeighbor)) {
            bothStationsInternal = false
            break
          }
        }
        if (bothStationsInternal) {
          flags[i] = 1
        }
      }
    }
  }
}

/** Decodes a `surfaces` z15 MVT buffer into world-space polygons + raised edges. */
export async function decodeSurfaceTileBuffer(
  buffer: ArrayBuffer,
  tx: number,
  ty: number,
  zoom: number,
): Promise<DecodedSurfaceTile> {
  const key = `${zoom}/${tx}/${ty}`
  const layers = await decodeMvtBuffer(buffer, SURFACE_LAYER_FILTER)
  const polygons: AssistSurfacePolygon[] = []
  const edges: AssistSurfaceEdge[] = []

  const surfLayer = layers.get('surface')
  if (surfLayer) {
    const ext = surfLayer.extent
    for (let fi = 0; fi < surfLayer.features.length; fi++) {
      const feat = surfLayer.features[fi]
      if (feat.type !== 3) continue
      const kindRaw = feat.properties.kind
      if (kindRaw !== 'road' && kindRaw !== 'tunnel' && kindRaw !== 'quiet') continue
      const levelRaw = feat.properties.level
      const level = typeof levelRaw === 'number' && Number.isFinite(levelRaw) ? Math.max(0, Math.round(levelRaw)) : 0
      const roadClass = parseRoadClass(feat.properties.class)

      const rings: WorldRing[] = []
      let minX = Infinity
      let minZ = Infinity
      let maxX = -Infinity
      let maxZ = -Infinity
      for (let ri = 0; ri < feat.rings.length; ri++) {
        const wr = clipTileRingToWorld(feat.rings[ri], tx, ty, zoom, ext)
        if (!wr) continue
        rings.push(wr)
        if (wr.minX < minX) minX = wr.minX
        if (wr.maxX > maxX) maxX = wr.maxX
        if (wr.minZ < minZ) minZ = wr.minZ
        if (wr.maxZ > maxZ) maxZ = wr.maxZ
      }
      if (rings.length > 0) {
        polygons.push({ kind: kindRaw, roadClass, level, rings, minX, minZ, maxX, maxZ })
      }
    }
  }

  // Painter's order: lower level first, quiet paving under road/tunnel
  polygons.sort((a, b) => {
    if (a.level !== b.level) return a.level - b.level
    const ak = a.kind === 'quiet' ? 0 : 1
    const bk = b.kind === 'quiet' ? 0 : 1
    return ak - bk
  })

  suppressInternalSurfaceSeams(polygons)

  const edgeLayer = layers.get('surface_edge')
  if (edgeLayer) {
    const ext = edgeLayer.extent
    for (let fi = 0; fi < edgeLayer.features.length; fi++) {
      const feat = edgeLayer.features[fi]
      if (feat.type !== 2) continue
      const levelRaw = feat.properties.level
      const level = typeof levelRaw === 'number' && Number.isFinite(levelRaw) ? Math.max(1, Math.round(levelRaw)) : 1
      for (let ri = 0; ri < feat.rings.length; ri++) {
        const line = tilePolylineToWorld(feat.rings[ri], tx, ty, zoom, ext)
        if (line) edges.push({ level, line })
      }
    }
  }

  return { key, tx, ty, zoom, polygons, edges }
}

/** Decodes a `tiles` z14 MVT buffer into intersection-cleared lane markings & fallback polygons. */
export async function decodeRoadTileBuffer(
  buffer: ArrayBuffer,
  tx: number,
  ty: number,
  zoom: number,
  includeFallbackPolygons: boolean,
): Promise<DecodedRoadTile> {
  const key = `${zoom}/${tx}/${ty}`
  const layers = await decodeMvtBuffer(buffer, ROAD_LAYER_FILTER)
  const rawLines: RawRoadLine[] = []

  const roadLayer = layers.get('road')
  if (roadLayer) {
    const ext = roadLayer.extent
    for (let fi = 0; fi < roadLayer.features.length; fi++) {
      const feat = roadLayer.features[fi]
      if (feat.type !== 2) continue
      const roadClass = parseRoadClass(feat.properties.class)
      const widthRaw = feat.properties.width
      const fallbackWidth = roadClass === 'motorway' ? 16 : roadClass === 'trunk' ? 12 : roadClass === 'minor' ? 6 : 8.5
      const width = typeof widthRaw === 'number' && Number.isFinite(widthRaw) && widthRaw > 2 ? widthRaw : fallbackWidth
      const lanesRaw = feat.properties.lanes
      const lanes =
        typeof lanesRaw === 'number' && Number.isFinite(lanesRaw) && lanesRaw >= 1 ? Math.round(lanesRaw) : undefined
      const driveWidthRaw = feat.properties.drive_width
      const driveWidth =
        typeof driveWidthRaw === 'number' && Number.isFinite(driveWidthRaw) && driveWidthRaw > 1.5
          ? driveWidthRaw
          : undefined
      const oneway = typeof feat.properties.oneway === 'boolean' ? feat.properties.oneway : undefined
      const tunnel = feat.properties.tunnel === true

      for (let ri = 0; ri < feat.rings.length; ri++) {
        const wl = tilePolylineToWorld(feat.rings[ri], tx, ty, zoom, ext)
        if (wl) {
          rawLines.push({
            coords: wl.coords,
            width,
            roadClass,
            tunnel,
            lanes,
            driveWidth,
            oneway,
            minX: wl.minX,
            minZ: wl.minZ,
            maxX: wl.maxX,
            maxZ: wl.maxZ,
          })
        }
      }
    }
  }

  const markings = extractRoadMarkings(rawLines)
  return {
    key,
    tx,
    ty,
    zoom,
    hasDriveMeta: markings.hasDriveMeta,
    markingsEts: markings.ets,
    markingsAts: markings.ats,
    driveCorridors: markings.driveCorridors,
    fallbackPolygons: includeFallbackPolygons ? extrudeFallbackRoadPolygons(rawLines) : [],
  }
}

function lruSet<T>(map: Map<string, T>, key: string, value: T, limit: number) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function tileRangeAround(px: number, pz: number, radiusM: number, zoom: number): [number, number, number, number] {
  const [tx0, ty0] = tileOfWorld(px - radiusM, pz - radiusM, zoom)
  const [tx1, ty1] = tileOfWorld(px + radiusM, pz + radiusM, zoom)
  return [Math.min(tx0, tx1), Math.min(ty0, ty1), Math.max(tx0, tx1), Math.max(ty0, ty1)]
}

/**
 * Bounded async LRU tile loader for `AssistCanvas`.
 * Shares the cached manifest from `loadClusterMapManifest` and fetches only tiles overlapping
 * the 230 m frustum around the ego truck. Zero per-frame allocations on cache hits.
 */
export class AssistMapTileCache {
  private mapKey: string | null = null
  private manifest: ClusterMapManifest | null = null
  private manifestLoading = false
  private surfaceTiles = new Map<string, DecodedSurfaceTile>()
  private surfaceInFlight = new Set<string>()
  private roadTiles = new Map<string, DecodedRoadTile>()
  private roadInFlight = new Set<string>()
  private syntheticSnapshot: AssistMapSnapshot | null = null
  private activeSurfaceBuf: DecodedSurfaceTile[] = []
  private activeRoadBuf: DecodedRoadTile[] = []
  private onReady: () => void
  private disposed = false

  constructor(onReady: () => void) {
    this.onReady = onReady
  }

  /** Injects synthetic surface & road tiles (used by unit tests and dev `?assistDemo=` previews). */
  setSyntheticSnapshot(snapshot: AssistMapSnapshot | null): void {
    this.syntheticSnapshot = snapshot
    this.onReady()
  }

  setMap(folder: string | null, built: number | null): void {
    const nextKey = folder ? `${folder}#${built ?? ''}` : null
    if (nextKey === this.mapKey) return
    this.mapKey = nextKey
    this.manifest = null
    this.manifestLoading = false
    this.surfaceTiles.clear()
    this.surfaceInFlight.clear()
    this.roadTiles.clear()
    this.roadInFlight.clear()

    if (!folder) return
    this.manifestLoading = true
    const expectedKey = nextKey
    void loadClusterMapManifest(folder, built).then((manifest) => {
      if (this.disposed || this.mapKey !== expectedKey) return
      this.manifestLoading = false
      this.manifest = manifest
      if (manifest) this.onReady()
    })
  }

  dispose(): void {
    this.disposed = true
    this.surfaceTiles.clear()
    this.surfaceInFlight.clear()
    this.roadTiles.clear()
    this.roadInFlight.clear()
  }

  /**
   * Returns all currently decoded tiles overlapping `[px ± 230 m, pz ± 230 m]`,
   * triggering async fetches for any missing tiles.
   */
  queryAround(px: number, pz: number): AssistMapSnapshot {
    if (this.syntheticSnapshot) return this.syntheticSnapshot

    const surfOut = this.activeSurfaceBuf
    const roadOut = this.activeRoadBuf
    surfOut.length = 0
    roadOut.length = 0

    const manifest = this.manifest
    if (!manifest || this.manifestLoading || !Number.isFinite(px) || !Number.isFinite(pz)) {
      return { hasSurfaceTiles: false, surfaceTiles: surfOut, roadTiles: roadOut }
    }

    const expectedKey = this.mapKey

    if (manifest.surfaces) {
      const [x0, y0, x1, y1] = tileRangeAround(px, pz, FETCH_RADIUS_M, SURFACE_ZOOM)
      for (let tx = x0; tx <= x1; tx++) {
        for (let ty = y0; ty <= y1; ty++) {
          const key = `${SURFACE_ZOOM}/${tx}/${ty}`
          const hit = this.surfaceTiles.get(key)
          if (hit) {
            surfOut.push(hit)
          } else if (!this.surfaceInFlight.has(key)) {
            this.surfaceInFlight.add(key)
            const url = manifest.surfaces
              .replace('{z}', String(SURFACE_ZOOM))
              .replace('{x}', String(tx))
              .replace('{y}', String(ty))
            void fetch(url)
              .then((res) => (res.ok ? res.arrayBuffer() : new ArrayBuffer(0)))
              .then((buf) => decodeSurfaceTileBuffer(buf, tx, ty, SURFACE_ZOOM))
              .then((decoded) => {
                this.surfaceInFlight.delete(key)
                if (this.disposed || this.mapKey !== expectedKey) return
                lruSet(this.surfaceTiles, key, decoded, SURFACE_LRU_LIMIT)
                this.onReady()
              })
              .catch(() => {
                this.surfaceInFlight.delete(key)
              })
          }
        }
      }
    }

    const roadZoom = Math.min(DEFAULT_ROAD_ZOOM, manifest.maxzoom || DEFAULT_ROAD_ZOOM)
    const [rx0, ry0, rx1, ry1] = tileRangeAround(px, pz, FETCH_RADIUS_M, roadZoom)
    const needFallbackPolys = !manifest.surfaces
    for (let tx = rx0; tx <= rx1; tx++) {
      for (let ty = ry0; ty <= ry1; ty++) {
        const key = `${roadZoom}/${tx}/${ty}`
        const hit = this.roadTiles.get(key)
        if (hit) {
          roadOut.push(hit)
        } else if (!this.roadInFlight.has(key)) {
          this.roadInFlight.add(key)
          const url = manifest.tiles
            .replace('{z}', String(roadZoom))
            .replace('{x}', String(tx))
            .replace('{y}', String(ty))
          void seaTile(url)
            .then((buf) => decodeRoadTileBuffer(buf, tx, ty, roadZoom, needFallbackPolys))
            .then((decoded) => {
              this.roadInFlight.delete(key)
              if (this.disposed || this.mapKey !== expectedKey) return
              lruSet(this.roadTiles, key, decoded, ROAD_LRU_LIMIT)
              this.onReady()
            })
            .catch(() => {
              this.roadInFlight.delete(key)
            })
        }
      }
    }

    const hasSurfaceTiles =
      (manifest.surfaces !== null && surfOut.length > 0) || (needFallbackPolys && roadOut.length > 0)
    return { hasSurfaceTiles, surfaceTiles: surfOut, roadTiles: roadOut }
  }
}

// ---------------------------------------------------------------------------
// Synthetic real-tile junction scenes (used by dev preview `?assistDemo=` and tests)
// ---------------------------------------------------------------------------

function makeWorldRing(points: readonly [number, number][], borderIndices?: ReadonlySet<number>): WorldRing {
  const n = points.length
  const coords = new Float32Array(n * 2)
  const borderFlags = new Uint8Array(n)
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < n; i++) {
    const [x, z] = points[i]
    coords[i * 2] = x
    coords[i * 2 + 1] = z
    borderFlags[i] = borderIndices?.has(i) ? 1 : 0
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { coords, borderFlags, minX, minZ, maxX, maxZ }
}

function makeLineCoords(points: readonly [number, number][]): RawRoadLine {
  const coords = new Float32Array(points.length * 2)
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i]
    coords[i * 2] = x
    coords[i * 2 + 1] = z
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { coords, width: 9.0, roadClass: 'local', tunnel: false, minX, minZ, maxX, maxZ }
}

function arcPoints(cx: number, cz: number, r: number, a0: number, a1: number, steps: number): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * (i / steps)
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r])
  }
  return out
}

/**
 * Builds a synthetic world-space MVT-equivalent tile snapshot centered at `(cx, cz)` heading North (`-z`):
 * - `'tjunction'`: 2-lane (`9.0 m` wide) approach road meeting a 2-lane (`9.0 m` wide) perpendicular cross-road
 *   with smooth `R = 6.5 m` corner fillets (`jZ = cz - 24`).
 * - `'crossroad'`: 4-lane (`15.6 m` wide) boulevard crossing a 4-lane (`15.6 m` wide) cross-road with
 *   smooth `R = 7.5 m` corner fillets (`jZ = cz - 42`).
 * - `'roundabout'`: 2-lane (`10 m` ring) circular roundabout with `R = 15 m` central island hole, 4 flared
 *   arms, and overlapping `(from, to)` junction arcs to exercise deduplication and 270° path visibility.
 * - `'ramp'`: 3+3 divided motorway with central median, diverging right off-ramp with triangular gore island,
 *   and a crossing `level 1` trunk overpass with `surface_edge` parapets.
 */
export function buildSyntheticJunctionSnapshot(kind: AssistDemoKind, cx: number, cz: number): AssistMapSnapshot {
  if (kind === 'roundabout') {
    const rcx = cx - 2.25
    const rcz = cz - 50
    const rOut = 25.0
    const rIn = 15.0
    const rMid = (rOut + rIn) * 0.5
    const hw = 4.5
    const fr = 5.5
    const armReach = 150
    const vc = hw + fr
    const uc = Math.sqrt((rOut + fr) * (rOut + fr) - vc * vc)
    const alpha = Math.atan2(vc, uc)

    const outerPts: [number, number][] = []
    const borderIndices = new Set<number>()
    const toWorld = (base: number, u: number, v: number): [number, number] => {
      const c = Math.cos(base)
      const s = Math.sin(base)
      return [rcx + u * c - v * s, rcz + u * s + v * c]
    }

    for (let k = 0; k < 4; k++) {
      const base = k * (Math.PI / 2)
      const arcStart = base - Math.PI / 2 + alpha
      const arcEnd = base - alpha
      const arcSteps = 7
      for (let i = 0; i <= arcSteps; i++) {
        const a = arcStart + (arcEnd - arcStart) * (i / arcSteps)
        outerPts.push([rcx + Math.cos(a) * rOut, rcz + Math.sin(a) * rOut])
      }
      // Left concave fillet from outer circle tangency to straight arm left edge
      const filletSteps = 5
      for (let i = 1; i <= filletSteps; i++) {
        const a = Math.PI - alpha + (Math.PI / 2 - (Math.PI - alpha)) * (i / filletSteps)
        outerPts.push(toWorld(base, uc + Math.cos(a) * fr, -vc + Math.sin(a) * fr))
      }
      // Arm far end-cap (mark as border so no transverse curb is drawn across open road ends)
      const capStartIdx = outerPts.length
      outerPts.push(toWorld(base, armReach, -hw))
      borderIndices.add(capStartIdx)
      outerPts.push(toWorld(base, armReach, hw))
      // Right concave fillet back to outer circle tangency
      for (let i = 0; i < filletSteps; i++) {
        const a = -Math.PI / 2 + (-Math.PI + alpha - -Math.PI / 2) * (i / filletSteps)
        outerPts.push(toWorld(base, uc + Math.cos(a) * fr, vc + Math.sin(a) * fr))
      }
    }

    // Inner circular central island cutout ring (`evenodd` hole)
    const holePts: [number, number][] = []
    const holeSteps = 32
    for (let i = 0; i < holeSteps; i++) {
      const a = (i / holeSteps) * Math.PI * 2
      holePts.push([rcx + Math.cos(a) * rIn, rcz + Math.sin(a) * rIn])
    }

    const outerRing = makeWorldRing(outerPts, borderIndices)
    const holeRing = makeWorldRing(holePts)
    const poly: AssistSurfacePolygon = {
      kind: 'road',
      roadClass: 'local',
      level: 0,
      rings: [outerRing, holeRing],
      minX: outerRing.minX,
      minZ: outerRing.minZ,
      maxX: outerRing.maxX,
      maxZ: outerRing.maxZ,
    }

    const ringArc = (a0: number, a1: number, steps: number): [number, number][] => {
      const pts: [number, number][] = []
      for (let i = 0; i <= steps; i++) {
        const a = a0 + (a1 - a0) * (i / steps)
        pts.push([rcx + Math.cos(a) * rMid, rcz + Math.sin(a) * rMid])
      }
      return pts
    }

    // 4 straight approach/exit arms + overlapping `(from, to)` roundabout curves (matching SCS `mod.rs`)
    const rawLines: RawRoadLine[] = [
      {
        ...makeLineCoords([
          [rcx, rcz + armReach],
          [rcx, rcz + rOut],
        ]),
        width: 9.0,
        roadClass: 'local',
      },
      {
        ...makeLineCoords([
          [rcx, rcz - rOut],
          [rcx, rcz - armReach],
        ]),
        width: 9.0,
        roadClass: 'local',
      },
      {
        ...makeLineCoords([
          [rcx - armReach, rcz],
          [rcx - rOut, rcz],
        ]),
        width: 9.0,
        roadClass: 'local',
      },
      {
        ...makeLineCoords([
          [rcx + rOut, rcz],
          [rcx + armReach, rcz],
        ]),
        width: 9.0,
        roadClass: 'local',
      },
      // Full ring & overlapping partial arcs (should deduplicate to a single clean circular divider)
      { ...makeLineCoords(ringArc(0, Math.PI * 2, 48)), width: 9.5, roadClass: 'local' },
      { ...makeLineCoords(ringArc(Math.PI * 0.5, -Math.PI, 32)), width: 9.0, roadClass: 'local' },
      { ...makeLineCoords(ringArc(Math.PI * 0.5, -Math.PI * 0.5, 24)), width: 9.0, roadClass: 'local' },
    ]

    const markings = extractRoadMarkings(rawLines)
    return {
      hasSurfaceTiles: true,
      surfaceTiles: [{ key: 'synth/roundabout', tx: 0, ty: 0, zoom: 15, polygons: [poly], edges: [] }],
      roadTiles: [
        {
          key: 'synth/roundabout',
          tx: 0,
          ty: 0,
          zoom: 14,
          hasDriveMeta: markings.hasDriveMeta,
          markingsEts: markings.ets,
          markingsAts: markings.ats,
          driveCorridors: markings.driveCorridors,
          fallbackPolygons: [],
        },
      ],
    }
  }

  if (kind === 'ramp') {
    const mainLeft = cx - 11.25
    const mainRight = cx + 2.25
    const mainSurfLeft = mainLeft - 2.0
    const mainSurfRight = mainRight + 2.5
    const oppLeft = cx - 31.25
    const oppRight = cx - 13.75
    const zBack = cz + 40
    const zFar = cz - 190

    // Mainline northbound 3-lane carriageway (with left + right shoulders) unioned with 1-lane right off-ramp
    const rampOuterStartZ = cz - 12
    const goreNoseZ = cz - 50
    const rampEndZ = cz - 165
    const rampSlope = 0.36 // ~20 deg exit angle
    const rampSurfWidth = 8.5 // 1 driving lane (4.5 m) + shoulders
    const rampDriveWidth = 4.5
    const rampOuterAt = (z: number): number => {
      if (z >= rampOuterStartZ) return mainSurfRight
      const dz = rampOuterStartZ - z
      if (dz <= 38) {
        // Smooth S-taper widening before divergence
        const u = dz / 38
        return mainSurfRight + rampSurfWidth * (u * u * (3 - 2 * u))
      }
      return mainSurfRight + rampSurfWidth + (dz - 38) * rampSlope
    }
    const rampInnerAt = (z: number): number => {
      const dz = Math.max(0, goreNoseZ - z)
      return mainSurfRight + 0.6 + dz * rampSlope
    }

    const nbPts: [number, number][] = []
    const nbBorder = new Set<number>()
    nbPts.push([mainSurfLeft, zBack])
    nbPts.push([mainSurfLeft, zFar])
    nbBorder.add(nbPts.length - 1)
    nbPts.push([mainSurfRight, zFar])
    nbPts.push([mainSurfRight, goreNoseZ])
    // Ramp inner edge diverging northeast from gore nose
    for (let i = 1; i <= 10; i++) {
      const z = goreNoseZ + (rampEndZ - goreNoseZ) * (i / 10)
      nbPts.push([rampInnerAt(z), z])
    }
    nbBorder.add(nbPts.length - 1)
    // Ramp outer edge returning southwest to mainline taper
    for (let i = 10; i >= 0; i--) {
      const z = rampOuterStartZ + (rampEndZ - rampOuterStartZ) * (i / 10)
      nbPts.push([rampOuterAt(z), z])
    }
    nbPts.push([mainSurfRight, zBack])
    nbBorder.add(nbPts.length - 1)

    const nbRing = makeWorldRing(nbPts, nbBorder)
    const oppRing = makeWorldRing(
      [
        [oppLeft, zBack],
        [oppLeft, zFar],
        [oppRight, zFar],
        [oppRight, zBack],
      ],
      new Set([1, 3]),
    )

    // Crossing `level 1` highway overpass bridge at z ∈ [cz - 106, cz - 94]
    const brZ0 = cz - 106
    const brZ1 = cz - 94
    const brHalfX = 160
    const bridgeRing = makeWorldRing(
      [
        [cx - brHalfX, brZ1],
        [cx - brHalfX, brZ0],
        [cx + brHalfX, brZ0],
        [cx + brHalfX, brZ1],
      ],
      new Set([0, 2]),
    )

    const makeEdgeLine = (z: number): AssistSurfaceEdge => ({
      level: 1,
      line: {
        coords: new Float32Array([cx - brHalfX, z, cx + brHalfX, z]),
        minX: cx - brHalfX,
        maxX: cx + brHalfX,
        minZ: z,
        maxZ: z,
      },
    })

    const rampLinePts: [number, number][] = []
    for (let i = 0; i <= 12; i++) {
      const z = cz - 14 + (rampEndZ - (cz - 14)) * (i / 12)
      const x =
        z >= goreNoseZ
          ? mainRight - 2.0 + ((cz - 14 - z) / (cz - 14 - goreNoseZ)) * 6.4
          : (rampInnerAt(z) + rampOuterAt(z)) * 0.5
      rampLinePts.push([x, z])
    }

    const rawLines: RawRoadLine[] = [
      {
        ...makeLineCoords([
          [cx - 4.5, zBack],
          [cx - 4.5, zFar],
        ]),
        width: 18.0,
        lanes: 3,
        driveWidth: 13.5,
        oneway: true,
        roadClass: 'motorway',
      },
      {
        ...makeLineCoords([
          [cx - 22.5, zBack],
          [cx - 22.5, zFar],
        ]),
        width: 18.0,
        lanes: 3,
        driveWidth: 13.5,
        oneway: true,
        roadClass: 'motorway',
      },
      {
        ...makeLineCoords(rampLinePts),
        width: rampSurfWidth,
        lanes: 1,
        driveWidth: rampDriveWidth,
        oneway: true,
        roadClass: 'motorway',
      },
      {
        ...makeLineCoords([
          [cx - brHalfX, (brZ0 + brZ1) * 0.5],
          [cx + brHalfX, (brZ0 + brZ1) * 0.5],
        ]),
        width: 12.0,
        lanes: 2,
        driveWidth: 9.0,
        oneway: false,
        roadClass: 'trunk',
      },
    ]

    const markings = extractRoadMarkings(rawLines)
    return {
      hasSurfaceTiles: true,
      surfaceTiles: [
        {
          key: 'synth/ramp',
          tx: 0,
          ty: 0,
          zoom: 15,
          polygons: [
            {
              kind: 'road',
              roadClass: 'motorway',
              level: 0,
              rings: [nbRing],
              minX: nbRing.minX,
              minZ: nbRing.minZ,
              maxX: nbRing.maxX,
              maxZ: nbRing.maxZ,
            },
            {
              kind: 'road',
              roadClass: 'motorway',
              level: 0,
              rings: [oppRing],
              minX: oppRing.minX,
              minZ: oppRing.minZ,
              maxX: oppRing.maxX,
              maxZ: oppRing.maxZ,
            },
            {
              kind: 'road',
              roadClass: 'trunk',
              level: 1,
              rings: [bridgeRing],
              minX: bridgeRing.minX,
              minZ: bridgeRing.minZ,
              maxX: bridgeRing.maxX,
              maxZ: bridgeRing.maxZ,
            },
          ],
          edges: [makeEdgeLine(brZ0), makeEdgeLine(brZ1)],
        },
      ],
      roadTiles: [
        {
          key: 'synth/ramp',
          tx: 0,
          ty: 0,
          zoom: 14,
          hasDriveMeta: markings.hasDriveMeta,
          markingsEts: markings.ets,
          markingsAts: markings.ats,
          driveCorridors: markings.driveCorridors,
          fallbackPolygons: [],
        },
      ],
    }
  }

  const isCross = kind === 'crossroad'
  const halfW = isCross ? 7.8 : 4.5
  const r = isCross ? 7.5 : 6.5
  const jZ = cz - (isCross ? 42 : 24)
  // Ego sits centered in its right lane: for 2-lane road (halfW=4.5), road center is at cx - 2.25
  const roadCx = isCross ? cx - 1.95 : cx - 2.25
  const armReach = 180

  const ringPts: [number, number][] = []
  if (isCross) {
    // 4-way intersection polygon with 4 rounded corner fillets (CCW/CW closed outline)
    ringPts.push([roadCx - halfW, cz + 40])
    ringPts.push(...arcPoints(roadCx - halfW - r, jZ + halfW + r, r, 0, -Math.PI / 2, 6))
    ringPts.push([roadCx - armReach, jZ + halfW])
    ringPts.push([roadCx - armReach, jZ - halfW])
    ringPts.push(...arcPoints(roadCx - halfW - r, jZ - halfW - r, r, Math.PI / 2, 0, 6))
    ringPts.push([roadCx - halfW, jZ - armReach])
    ringPts.push([roadCx + halfW, jZ - armReach])
    ringPts.push(...arcPoints(roadCx + halfW + r, jZ - halfW - r, r, Math.PI, Math.PI / 2, 6))
    ringPts.push([roadCx + armReach, jZ - halfW])
    ringPts.push([roadCx + armReach, jZ + halfW])
    ringPts.push(...arcPoints(roadCx + halfW + r, jZ + halfW + r, r, -Math.PI / 2, -Math.PI, 6))
    ringPts.push([roadCx + halfW, cz + 40])
  } else {
    // T-junction polygon: straight top edge of cross-road + 2 rounded lower corner fillets
    ringPts.push([roadCx - halfW, cz + 40])
    ringPts.push(...arcPoints(roadCx - halfW - r, jZ + halfW + r, r, 0, -Math.PI / 2, 6))
    ringPts.push([roadCx - armReach, jZ + halfW])
    ringPts.push([roadCx - armReach, jZ - halfW])
    ringPts.push([roadCx + armReach, jZ - halfW])
    ringPts.push([roadCx + armReach, jZ + halfW])
    ringPts.push(...arcPoints(roadCx + halfW + r, jZ + halfW + r, r, -Math.PI / 2, -Math.PI, 6))
    ringPts.push([roadCx + halfW, cz + 40])
  }

  const ring = makeWorldRing(ringPts)
  const poly: AssistSurfacePolygon = {
    kind: 'road',
    roadClass: isCross ? 'trunk' : 'local',
    level: 0,
    rings: [ring],
    minX: ring.minX,
    minZ: ring.minZ,
    maxX: ring.maxX,
    maxZ: ring.maxZ,
  }

  const roadWidth = halfW * 2
  const roadClass: AssistRoadClass = isCross ? 'trunk' : 'local'
  const rawLines: RawRoadLine[] = [
    {
      ...makeLineCoords([
        [roadCx, cz + 40],
        [roadCx, isCross ? jZ - armReach : jZ],
      ]),
      width: roadWidth,
      roadClass,
    },
    {
      ...makeLineCoords([
        [roadCx - armReach, jZ],
        [roadCx + armReach, jZ],
      ]),
      width: roadWidth,
      roadClass,
    },
  ]

  const markings = extractRoadMarkings(rawLines)

  return {
    hasSurfaceTiles: true,
    surfaceTiles: [{ key: `synth/${kind}`, tx: 0, ty: 0, zoom: 15, polygons: [poly], edges: [] }],
    roadTiles: [
      {
        key: `synth/${kind}`,
        tx: 0,
        ty: 0,
        zoom: 14,
        hasDriveMeta: markings.hasDriveMeta,
        markingsEts: markings.ets,
        markingsAts: markings.ats,
        driveCorridors: markings.driveCorridors,
        fallbackPolygons: [],
      },
    ],
  }
}
