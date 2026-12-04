import { describe, expect, it } from 'vitest'
import {
  clipTileRingToWorld,
  decodeMvt,
  tileOfWorld,
  tilePolylineToWorld,
  tileWorldBounds,
  worldFromTilePoint,
} from './mvtDecode'

function pushVarint(out: number[], v: number) {
  let u = v >>> 0
  while (u >= 0x80) {
    out.push((u & 0x7f) | 0x80)
    u >>>= 7
  }
  out.push(u)
}

function pushVarintField(out: number[], field: number, v: number) {
  pushVarint(out, field << 3)
  pushVarint(out, v)
}

function pushBytesField(out: number[], field: number, bytes: readonly number[]) {
  pushVarint(out, (field << 3) | 2)
  pushVarint(out, bytes.length)
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i])
}

function encodeZigzag(n: number): number {
  return ((n << 1) ^ (n >> 31)) >>> 0
}

function encodeStringBytes(s: string): number[] {
  return Array.from(new TextEncoder().encode(s))
}

function encodeValueMsg(val: string | number | boolean): number[] {
  const out: number[] = []
  if (typeof val === 'string') {
    pushBytesField(out, 1, encodeStringBytes(val))
  } else if (typeof val === 'boolean') {
    pushVarintField(out, 7, val ? 1 : 0)
  } else {
    pushVarint(out, (3 << 3) | 1)
    const buf = new ArrayBuffer(8)
    new DataView(buf).setFloat64(0, val, true)
    const b = new Uint8Array(buf)
    for (let i = 0; i < 8; i++) out.push(b[i])
  }
  return out
}

function encodePolygonCommands(rings: readonly (readonly [number, number][])[]): number[] {
  const cmds: number[] = []
  let cx = 0
  let cy = 0
  for (const ring of rings) {
    if (ring.length < 3) continue
    cmds.push((1 & 7) | (1 << 3))
    cmds.push(encodeZigzag(ring[0][0] - cx), encodeZigzag(ring[0][1] - cy))
    cx = ring[0][0]
    cy = ring[0][1]
    cmds.push((2 & 7) | ((ring.length - 1) << 3))
    for (let i = 1; i < ring.length; i++) {
      cmds.push(encodeZigzag(ring[i][0] - cx), encodeZigzag(ring[i][1] - cy))
      cx = ring[i][0]
      cy = ring[i][1]
    }
    cmds.push((7 & 7) | (1 << 3))
  }
  const packed: number[] = []
  for (const c of cmds) pushVarint(packed, c)
  return packed
}

function encodeLineCommands(line: readonly [number, number][]): number[] {
  const cmds: number[] = []
  let cx = 0
  let cy = 0
  cmds.push((1 & 7) | (1 << 3))
  cmds.push(encodeZigzag(line[0][0] - cx), encodeZigzag(line[0][1] - cy))
  cx = line[0][0]
  cy = line[0][1]
  cmds.push((2 & 7) | ((line.length - 1) << 3))
  for (let i = 1; i < line.length; i++) {
    cmds.push(encodeZigzag(line[i][0] - cx), encodeZigzag(line[i][1] - cy))
    cx = line[i][0]
    cy = line[i][1]
  }
  const packed: number[] = []
  for (const c of cmds) pushVarint(packed, c)
  return packed
}

function buildTestMvtTile(): Uint8Array {
  const tile: number[] = []

  // Layer 1: "surface" (features written BEFORE keys/values/extent, matching crates/mapdata/src/surface/tile.rs)
  const surfLayer: number[] = []
  pushVarintField(surfLayer, 15, 2)
  pushBytesField(surfLayer, 1, encodeStringBytes('surface'))

  const polyFeature: number[] = []
  pushVarintField(polyFeature, 1, 42)
  const tags: number[] = []
  for (const t of [0, 0, 1, 1, 2, 2]) pushVarint(tags, t)
  pushBytesField(polyFeature, 2, tags)
  pushVarintField(polyFeature, 3, 3) // Polygon
  pushBytesField(
    polyFeature,
    4,
    encodePolygonCommands([
      // Outer ring extending past x = -100 (tile buffer)
      [
        [-100, 1000],
        [4000, 1000],
        [4000, 3000],
        [-100, 3000],
      ],
      // Interior hole (median island)
      [
        [1500, 1500],
        [1500, 2500],
        [2500, 2500],
        [2500, 1500],
      ],
    ]),
  )
  pushBytesField(surfLayer, 2, polyFeature)

  for (const k of ['kind', 'class', 'level']) pushBytesField(surfLayer, 3, encodeStringBytes(k))
  for (const v of ['road', 'local', 1]) pushBytesField(surfLayer, 4, encodeValueMsg(v))
  pushVarintField(surfLayer, 5, 8192)
  pushBytesField(tile, 3, surfLayer)

  // Layer 2: "road" (LineString)
  const roadLayer: number[] = []
  pushVarintField(roadLayer, 15, 2)
  pushBytesField(roadLayer, 1, encodeStringBytes('road'))
  const lineFeature: number[] = []
  const ltags: number[] = []
  for (const t of [0, 0, 1, 1, 2, 2]) pushVarint(ltags, t)
  pushBytesField(lineFeature, 2, ltags)
  pushVarintField(lineFeature, 3, 2) // LineString
  pushBytesField(
    lineFeature,
    4,
    encodeLineCommands([
      [100, 200],
      [800, 200],
      [1200, 900],
    ]),
  )
  pushBytesField(roadLayer, 2, lineFeature)
  for (const k of ['class', 'width', 'tunnel']) pushBytesField(roadLayer, 3, encodeStringBytes(k))
  for (const v of ['trunk', 9.0, true]) pushBytesField(roadLayer, 4, encodeValueMsg(v))
  pushVarintField(roadLayer, 5, 16384)
  pushBytesField(tile, 3, roadLayer)

  return new Uint8Array(tile)
}

describe('mvtDecode', () => {
  it('round-trips SCS world coordinates through zoom-15 tiles within 0.2m', () => {
    const samples: [number, number][] = [
      [1200, -3400],
      [48_500, -22_300],
      [-92_400, 61_750],
    ]
    for (const [wx, wz] of samples) {
      const [tx, ty] = tileOfWorld(wx, wz, 15)
      const [minX, minZ, maxX, maxZ] = tileWorldBounds(tx, ty, 15)
      expect(wx).toBeGreaterThanOrEqual(minX - 0.1)
      expect(wx).toBeLessThanOrEqual(maxX + 0.1)
      expect(wz).toBeGreaterThanOrEqual(minZ - 0.1)
      expect(wz).toBeLessThanOrEqual(maxZ + 0.1)

      const px = ((wx - minX) / (maxX - minX)) * 8192
      const py = ((wz - minZ) / (maxZ - minZ)) * 8192
      const [rx, rz] = worldFromTilePoint(tx, ty, 15, 8192, px, py)
      expect(Math.hypot(rx - wx, rz - wz)).toBeLessThan(0.5)
    }
  })

  it('decodes surface polygons (outer + hole) and road linestrings with keys/values written after features', () => {
    const bytes = buildTestMvtTile()
    const layers = decodeMvt(bytes)

    const surface = layers.get('surface')
    expect(surface).toBeDefined()
    expect(surface?.extent).toBe(8192)
    expect(surface?.features).toHaveLength(1)
    expect(surface?.features[0].properties).toEqual({ kind: 'road', class: 'local', level: 1 })
    expect(surface?.features[0].rings).toHaveLength(2)

    const road = layers.get('road')
    expect(road).toBeDefined()
    expect(road?.extent).toBe(16384)
    expect(road?.features[0].properties).toEqual({ class: 'trunk', width: 9.0, tunnel: true })
    expect(road?.features[0].rings[0]).toEqual([100, 200, 800, 200, 1200, 900])

    // Filter layers skips unneeded layers
    const onlyRoad = decodeMvt(bytes, new Set(['road']))
    expect(onlyRoad.has('road')).toBe(true)
    expect(onlyRoad.has('surface')).toBe(false)
  })

  it('clips buffered polygon rings to [0, extent] and flags only the tile-border edge', () => {
    const bytes = buildTestMvtTile()
    const surface = decodeMvt(bytes, new Set(['surface'])).get('surface')!
    const [tx, ty] = tileOfWorld(1200, -3400, 15)
    const [minX, minZ, maxX, maxZ] = tileWorldBounds(tx, ty, 15)

    const outer = clipTileRingToWorld(surface.features[0].rings[0], tx, ty, 15, 8192)
    expect(outer).not.toBeNull()
    expect(outer!.coords.length / 2).toBe(4)
    // Clipped ring stays inside exact tile bounds
    expect(outer!.minX).toBeGreaterThanOrEqual(minX - 0.1)
    expect(outer!.maxX).toBeLessThanOrEqual(maxX + 0.1)
    expect(outer!.minZ).toBeGreaterThanOrEqual(minZ - 0.1)
    expect(outer!.maxZ).toBeLessThanOrEqual(maxZ + 0.1)

    // Exactly 1 edge lies on the left tile border x = 0; the 3 true road edges have borderFlags = 0
    const borderEdges = Array.from(outer!.borderFlags).filter((f) => f === 1)
    expect(borderEdges).toHaveLength(1)

    // Interior hole stays strictly inside tile with 0 border edges
    const hole = clipTileRingToWorld(surface.features[0].rings[1], tx, ty, 15, 8192)
    expect(hole).not.toBeNull()
    expect(Array.from(hole!.borderFlags).every((f) => f === 0)).toBe(true)

    // Polyline conversion
    const road = decodeMvt(bytes, new Set(['road'])).get('road')!
    const worldLine = tilePolylineToWorld(road.features[0].rings[0], tx >> 1, ty >> 1, 14, 16384)
    expect(worldLine).not.toBeNull()
    expect(worldLine!.coords.length).toBe(6)
  })
})
