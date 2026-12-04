import { METRES_PER_DEGREE } from '../../cabin/maps/projection'

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const TWO_PI = Math.PI * 2
const HALF_PI = Math.PI / 2
const BORDER_EPS = 1.5

export type MvtValue = string | number | boolean

export interface MvtFeature {
  id: number
  type: 1 | 2 | 3
  properties: Record<string, MvtValue>
  /** Raw decoded tile-space rings/polylines (`[x0, y0, x1, y1, ...]`). */
  rings: number[][]
}

export interface MvtLayer {
  name: string
  extent: number
  features: MvtFeature[]
}

export interface WorldRing {
  /** Interleaved SCS world coordinates `[x0, z0, x1, z1, ...]` in metres. */
  coords: Float32Array
  /** Per-edge flag (`edge i` connects vertex `i` to `(i + 1) % n`): `1` = tile clip border, `0` = true curb edge. */
  borderFlags: Uint8Array
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export interface WorldPolyline {
  /** Interleaved SCS world coordinates `[x0, z0, x1, z1, ...]` in metres. */
  coords: Float32Array
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

const textDecoder = new TextDecoder()

/** Maps an SCS world point `(x, z)` (metres) to the Web Mercator tile `(tx, ty)` at `zoom`. */
export function tileOfWorld(x: number, z: number, zoom: number): [number, number] {
  const pole = 90 * METRES_PER_DEGREE
  const clampedZ = Number.isFinite(z) ? Math.max(-pole, Math.min(pole, z)) : 0
  const safeX = Number.isFinite(x) ? x : 0
  const lat = (-clampedZ / METRES_PER_DEGREE) * DEG_TO_RAD
  const mx = (safeX / METRES_PER_DEGREE + 180) / 360
  const my = 0.5 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / TWO_PI
  const scale = 2 ** zoom
  const last = scale - 1
  const tx = Math.max(0, Math.min(last, Math.floor(mx * scale)))
  const ty = Math.max(0, Math.min(last, Math.floor(my * scale)))
  return [tx, ty]
}

/** Inverse of `crates/mapdata/src/surface/tile.rs`: converts tile-local `(px, py)` into SCS world `(x, z)` metres. */
export function worldFromTilePoint(
  tx: number,
  ty: number,
  zoom: number,
  extent: number,
  px: number,
  py: number,
): [number, number] {
  const scale = 2 ** zoom
  const mx = (tx + px / extent) / scale
  const my = (ty + py / extent) / scale
  const x = (mx * 360 - 180) * METRES_PER_DEGREE
  const lat = (2 * Math.atan(Math.exp((0.5 - my) * TWO_PI)) - HALF_PI) * RAD_TO_DEG
  const z = -lat * METRES_PER_DEGREE
  return [x, z]
}

/** Computes the ground bounding box `[minX, minZ, maxX, maxZ]` of tile `(tx, ty)` at `zoom`. */
export function tileWorldBounds(tx: number, ty: number, zoom: number): [number, number, number, number] {
  const [x0, z0] = worldFromTilePoint(tx, ty, zoom, 1, 0, 0)
  const [x1, z1] = worldFromTilePoint(tx, ty, zoom, 1, 1, 1)
  return [Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1)]
}

class PbfReader {
  readonly buf: Uint8Array
  readonly view: DataView
  pos: number
  readonly end: number

  constructor(buf: Uint8Array, start = 0, end = buf.byteLength) {
    this.buf = buf
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    this.pos = start
    this.end = end
  }

  readVarint(): number {
    let lo = 0
    let shift = 0
    while (this.pos < this.end) {
      const b = this.buf[this.pos++]
      if (shift < 28) {
        lo |= (b & 0x7f) << shift
      } else {
        // Fallback to floating-point accumulation for >28-bit unsigned varints (e.g. feature IDs).
        let acc = (lo >>> 0) + (b & 0x7f) * 2 ** shift
        if ((b & 0x80) === 0) return acc
        shift += 7
        while (this.pos < this.end) {
          const nb = this.buf[this.pos++]
          acc += (nb & 0x7f) * 2 ** shift
          if ((nb & 0x80) === 0) return acc
          shift += 7
        }
        return acc
      }
      if ((b & 0x80) === 0) return lo >>> 0
      shift += 7
    }
    return lo >>> 0
  }

  readSVarint(): number {
    const v = this.readVarint()
    // Standard protobuf zigzag decode (32-bit safe for MVT deltas).
    return (v >>> 1) ^ -(v & 1)
  }

  readFloat(): number {
    const val = this.view.getFloat32(this.pos, true)
    this.pos += 4
    return val
  }

  readDouble(): number {
    const val = this.view.getFloat64(this.pos, true)
    this.pos += 8
    return val
  }

  readString(len: number): string {
    const str = textDecoder.decode(this.buf.subarray(this.pos, this.pos + len))
    this.pos += len
    return str
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarint()
        break
      case 1:
        this.pos += 8
        break
      case 2: {
        const len = this.readVarint()
        this.pos += len
        break
      }
      case 5:
        this.pos += 4
        break
      default:
        this.pos = this.end
        break
    }
  }
}

function readValue(buf: Uint8Array, start: number, end: number): MvtValue {
  const r = new PbfReader(buf, start, end)
  while (r.pos < r.end) {
    const tag = r.readVarint()
    const field = tag >>> 3
    const wire = tag & 7
    switch (field) {
      case 1: {
        const len = r.readVarint()
        return r.readString(len)
      }
      case 2:
        return r.readFloat()
      case 3:
        return r.readDouble()
      case 4:
        return r.readVarint() | 0
      case 5:
        return r.readVarint()
      case 6:
        return r.readSVarint()
      case 7:
        return r.readVarint() !== 0
      default:
        r.skip(wire)
        break
    }
  }
  return ''
}

function decodeGeometry(buf: Uint8Array, start: number, end: number): number[][] {
  const r = new PbfReader(buf, start, end)
  const rings: number[][] = []
  let current: number[] | null = null
  let cx = 0
  let cy = 0

  while (r.pos < r.end) {
    const cmdInt = r.readVarint()
    const id = cmdInt & 7
    const count = cmdInt >>> 3

    if (id === 1) {
      // MoveTo
      for (let i = 0; i < count; i++) {
        cx += r.readSVarint()
        cy += r.readSVarint()
        if (current && current.length > 0) rings.push(current)
        current = [cx, cy]
      }
    } else if (id === 2) {
      // LineTo
      if (!current) current = [cx, cy]
      for (let i = 0; i < count; i++) {
        cx += r.readSVarint()
        cy += r.readSVarint()
        current.push(cx, cy)
      }
    } else if (id === 7) {
      // ClosePath
      if (current && current.length >= 4) {
        rings.push(current)
      }
      current = null
    } else {
      break
    }
  }
  if (current && current.length > 0) {
    rings.push(current)
  }
  return rings
}

function decodeFeature(
  buf: Uint8Array,
  start: number,
  end: number,
  keys: readonly string[],
  values: readonly MvtValue[],
): MvtFeature | null {
  const r = new PbfReader(buf, start, end)
  let id = 0
  let geomType = 0
  let tagsStart = -1
  let tagsEnd = -1
  let geomStart = -1
  let geomEnd = -1

  while (r.pos < r.end) {
    const tag = r.readVarint()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 1 && wire === 0) {
      id = r.readVarint()
    } else if (field === 2 && wire === 2) {
      const len = r.readVarint()
      tagsStart = r.pos
      tagsEnd = r.pos + len
      r.pos = tagsEnd
    } else if (field === 3 && wire === 0) {
      geomType = r.readVarint()
    } else if (field === 4 && wire === 2) {
      const len = r.readVarint()
      geomStart = r.pos
      geomEnd = r.pos + len
      r.pos = geomEnd
    } else {
      r.skip(wire)
    }
  }

  if ((geomType !== 1 && geomType !== 2 && geomType !== 3) || geomStart < 0 || geomEnd <= geomStart) {
    return null
  }

  const properties: Record<string, MvtValue> = {}
  if (tagsStart >= 0 && tagsEnd > tagsStart) {
    const tr = new PbfReader(buf, tagsStart, tagsEnd)
    while (tr.pos < tr.end) {
      const kIdx = tr.readVarint()
      if (tr.pos >= tr.end) break
      const vIdx = tr.readVarint()
      const key = keys[kIdx]
      if (key !== undefined && vIdx < values.length) {
        properties[key] = values[vIdx]
      }
    }
  }

  const rings = decodeGeometry(buf, geomStart, geomEnd)
  if (rings.length === 0) return null

  return {
    id,
    type: geomType,
    properties,
    rings,
  }
}

function decodeLayer(buf: Uint8Array, start: number, end: number, filterLayers?: ReadonlySet<string>): MvtLayer | null {
  const r = new PbfReader(buf, start, end)
  let name = ''
  let extent = 4096
  const keys: string[] = []
  const values: MvtValue[] = []
  const featureSpans: number[] = []

  while (r.pos < r.end) {
    const tag = r.readVarint()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 1 && wire === 2) {
      const len = r.readVarint()
      name = r.readString(len)
      if (filterLayers && !filterLayers.has(name)) {
        return null
      }
    } else if (field === 2 && wire === 2) {
      const len = r.readVarint()
      featureSpans.push(r.pos, r.pos + len)
      r.pos += len
    } else if (field === 3 && wire === 2) {
      const len = r.readVarint()
      keys.push(r.readString(len))
    } else if (field === 4 && wire === 2) {
      const len = r.readVarint()
      values.push(readValue(buf, r.pos, r.pos + len))
      r.pos += len
    } else if (field === 5 && wire === 0) {
      extent = r.readVarint() || 4096
    } else {
      r.skip(wire)
    }
  }

  if (!name || (filterLayers && !filterLayers.has(name))) {
    return null
  }

  const features: MvtFeature[] = []
  for (let i = 0; i < featureSpans.length; i += 2) {
    const feat = decodeFeature(buf, featureSpans[i], featureSpans[i + 1], keys, values)
    if (feat) features.push(feat)
  }

  return { name, extent, features }
}

/**
 * Decodes an uncompressed MVT v2 buffer into a map of layer name -> `MvtLayer`.
 * Pass `filterLayers` to skip parsing layers not needed by the caller.
 */
export function decodeMvt(bytes: Uint8Array, filterLayers?: ReadonlySet<string>): Map<string, MvtLayer> {
  const layers = new Map<string, MvtLayer>()
  if (bytes.byteLength === 0) return layers

  const r = new PbfReader(bytes, 0, bytes.byteLength)
  while (r.pos < r.end) {
    const tag = r.readVarint()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 3 && wire === 2) {
      const len = r.readVarint()
      const layerEnd = Math.min(r.end, r.pos + len)
      const layer = decodeLayer(bytes, r.pos, layerEnd, filterLayers)
      if (layer) {
        const existing = layers.get(layer.name)
        if (existing) {
          existing.features.push(...layer.features)
        } else {
          layers.set(layer.name, layer)
        }
      }
      r.pos = layerEnd
    } else {
      r.skip(wire)
    }
  }
  return layers
}

/** Async wrapper that transparently handles gzip-compressed MVT tiles if ever encountered. */
export async function decodeMvtBuffer(
  buffer: ArrayBuffer,
  filterLayers?: ReadonlySet<string>,
): Promise<Map<string, MvtLayer>> {
  let bytes = new Uint8Array(buffer)
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip')
    const stream = new Blob([bytes]).stream().pipeThrough(ds)
    bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  }
  return decodeMvt(bytes, filterLayers)
}

/**
 * Sutherland–Hodgman clip of a closed 2D ring (`[x0, y0, ...]`) against a single axis-aligned half-plane.
 */
function clipRingAxis(ring: readonly number[], axis: 0 | 1, bound: number, keepGreater: boolean): number[] {
  const n = ring.length >>> 1
  if (n < 3) return []

  const out: number[] = []
  let prevX = ring[(n - 1) * 2]
  let prevY = ring[(n - 1) * 2 + 1]
  let prevVal = axis === 0 ? prevX : prevY
  let prevIn = keepGreater ? prevVal >= bound : prevVal <= bound

  for (let i = 0; i < n; i++) {
    const curX = ring[i * 2]
    const curY = ring[i * 2 + 1]
    const curVal = axis === 0 ? curX : curY
    const curIn = keepGreater ? curVal >= bound : curVal <= bound

    if (curIn !== prevIn) {
      const denom = curVal - prevVal
      const t = Math.abs(denom) > 1e-9 ? (bound - prevVal) / denom : 0
      const ix = prevX + (curX - prevX) * t
      const iy = prevY + (curY - prevY) * t
      out.push(axis === 0 ? bound : ix, axis === 1 ? bound : iy)
    }
    if (curIn) {
      out.push(curX, curY)
    }

    prevX = curX
    prevY = curY
    prevVal = curVal
    prevIn = curIn
  }

  return out
}

/**
 * Clips a closed polygon ring strictly to `[0, extent] × [0, extent]` in tile space,
 * removes duplicate/degenerate vertices, converts to SCS world `(x, z)` metres,
 * and marks any edge lying on the tile clip boundary with `borderFlags[i] = 1`.
 */
export function clipTileRingToWorld(
  ring: readonly number[],
  tx: number,
  ty: number,
  zoom: number,
  extent: number,
): WorldRing | null {
  let clipped: readonly number[] = ring
  // Fast check: skip clipping if all vertices are already strictly inside [0, extent].
  let needsClip = false
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i]
    const y = ring[i + 1]
    if (x < 0 || x > extent || y < 0 || y > extent) {
      needsClip = true
      break
    }
  }
  if (needsClip) {
    clipped = clipRingAxis(clipped, 0, 0, true)
    clipped = clipRingAxis(clipped, 0, extent, false)
    clipped = clipRingAxis(clipped, 1, 0, true)
    clipped = clipRingAxis(clipped, 1, extent, false)
  }

  // Deduplicate consecutive identical points in tile space.
  const dedup: number[] = []
  const rawCount = clipped.length >>> 1
  for (let i = 0; i < rawCount; i++) {
    const x = clipped[i * 2]
    const y = clipped[i * 2 + 1]
    if (dedup.length >= 2) {
      const lx = dedup[dedup.length - 2]
      const ly = dedup[dedup.length - 1]
      if (Math.abs(x - lx) < 1e-4 && Math.abs(y - ly) < 1e-4) continue
    }
    dedup.push(x, y)
  }
  if (dedup.length >= 4) {
    const fx = dedup[0]
    const fy = dedup[1]
    const lx = dedup[dedup.length - 2]
    const ly = dedup[dedup.length - 1]
    if (Math.abs(fx - lx) < 1e-4 && Math.abs(fy - ly) < 1e-4) {
      dedup.length -= 2
    }
  }

  const count = dedup.length >>> 1
  if (count < 3) return null

  // Reject zero-area slivers after clipping.
  let area2 = 0
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count
    area2 += dedup[i * 2] * dedup[j * 2 + 1] - dedup[j * 2] * dedup[i * 2 + 1]
  }
  if (Math.abs(area2) < 1.0) return null

  const coords = new Float32Array(count * 2)
  const borderFlags = new Uint8Array(count)
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity

  for (let i = 0; i < count; i++) {
    const ax = dedup[i * 2]
    const ay = dedup[i * 2 + 1]
    const j = (i + 1) % count
    const bx = dedup[j * 2]
    const by = dedup[j * 2 + 1]

    const onBorder =
      (ax <= BORDER_EPS && bx <= BORDER_EPS) ||
      (ax >= extent - BORDER_EPS && bx >= extent - BORDER_EPS) ||
      (ay <= BORDER_EPS && by <= BORDER_EPS) ||
      (ay >= extent - BORDER_EPS && by >= extent - BORDER_EPS)
    borderFlags[i] = onBorder ? 1 : 0

    const [wx, wz] = worldFromTilePoint(tx, ty, zoom, extent, ax, ay)
    coords[i * 2] = wx
    coords[i * 2 + 1] = wz
    if (wx < minX) minX = wx
    if (wx > maxX) maxX = wx
    if (wz < minZ) minZ = wz
    if (wz > maxZ) maxZ = wz
  }

  return { coords, borderFlags, minX, minZ, maxX, maxZ }
}

/** Converts a tile-space polyline (`[x0, y0, ...]`) into SCS world metres with bounding box. */
export function tilePolylineToWorld(
  line: readonly number[],
  tx: number,
  ty: number,
  zoom: number,
  extent: number,
): WorldPolyline | null {
  const count = line.length >>> 1
  if (count < 2) return null

  const coords = new Float32Array(count * 2)
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity

  for (let i = 0; i < count; i++) {
    const [wx, wz] = worldFromTilePoint(tx, ty, zoom, extent, line[i * 2], line[i * 2 + 1])
    coords[i * 2] = wx
    coords[i * 2 + 1] = wz
    if (wx < minX) minX = wx
    if (wx > maxX) maxX = wx
    if (wz < minZ) minZ = wz
    if (wz > maxZ) maxZ = wz
  }

  return { coords, minX, minZ, maxX, maxZ }
}
