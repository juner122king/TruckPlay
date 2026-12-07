import { describe, expect, it } from 'vitest'
import {
  type AssistSurfacePolygon,
  buildSyntheticJunctionSnapshot,
  extractRoadMarkings,
  extrudeFallbackRoadPolygons,
  inferLaneCountFromWidth,
  type RawRoadLine,
  suppressInternalSurfaceSeams,
} from './assistMapTiles'

function makeRoad(
  pts: readonly [number, number][],
  width: number,
  roadClass: RawRoadLine['roadClass'] = 'local',
  extra?: Partial<Pick<RawRoadLine, 'lanes' | 'driveWidth' | 'oneway'>>,
): RawRoadLine {
  const coords = new Float32Array(pts.length * 2)
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < pts.length; i++) {
    coords[i * 2] = pts[i][0]
    coords[i * 2 + 1] = pts[i][1]
    minX = Math.min(minX, pts[i][0])
    maxX = Math.max(maxX, pts[i][0])
    minZ = Math.min(minZ, pts[i][1])
    maxZ = Math.max(maxZ, pts[i][1])
  }
  return { coords, width, roadClass, tunnel: false, ...extra, minX, minZ, maxX, maxZ }
}

describe('assistMapTiles', () => {
  it('calibrates SCS lane count accurately so 2-lane roads are never drawn as 4 lanes', () => {
    expect(inferLaneCountFromWidth(5.5)).toBe(1)
    expect(inferLaneCountFromWidth(6.0)).toBe(1)
    expect(inferLaneCountFromWidth(8.0)).toBe(2)
    expect(inferLaneCountFromWidth(9.0)).toBe(2)
    expect(inferLaneCountFromWidth(10.5)).toBe(2)
    expect(inferLaneCountFromWidth(13.5)).toBe(3)
    expect(inferLaneCountFromWidth(16.0)).toBe(4)
    expect(inferLaneCountFromWidth(18.0)).toBe(4)
  })

  it('draws only a single centerline on 2-lane T-junctions and keeps the intersection center clear', () => {
    const roadCx = 0
    const jZ = -30
    const lines: RawRoadLine[] = [
      // Vertical 2-lane approach road (9.0 m wide)
      makeRoad(
        [
          [roadCx, 40],
          [roadCx, jZ],
        ],
        9.0,
        'local',
      ),
      // Horizontal 2-lane cross-road (9.0 m wide)
      makeRoad(
        [
          [-120, jZ],
          [120, jZ],
        ],
        9.0,
        'local',
      ),
      // Short curved junction-internal left-turn connector (`RoadLine::junction`)
      makeRoad(
        [
          [0, jZ + 8],
          [-2, jZ + 3],
          [-5, jZ + 1],
          [-8, jZ],
        ],
        8.0,
        'local',
      ),
    ]

    const { ets, ats } = extractRoadMarkings(lines)
    const etsDashes = ets.filter((m) => m.style === 'dashWhite')
    expect(etsDashes.length).toBeGreaterThan(0)

    let hasSouthArm = false
    let hasWestArm = false
    let hasEastArm = false

    for (const chunk of etsDashes) {
      const s = chunk.segments
      for (let i = 0; i < s.length; i += 4) {
        const mx = (s[i] + s[i + 2]) * 0.5
        const mz = (s[i + 1] + s[i + 3]) * 0.5
        // Zero dashes inside the intersection core (radius 6m around crossing)
        expect(Math.hypot(mx - roadCx, mz - jZ)).toBeGreaterThan(6.0)
        // Every dash on a 2-lane road lies on the road centerline (either x≈0 or z≈jZ), never offset by ±4.5m
        const onVertical = Math.abs(mx - roadCx) < 0.3 && mz > jZ + 6
        const onHorizontal = Math.abs(mz - jZ) < 0.3 && Math.abs(mx - roadCx) > 6
        expect(onVertical || onHorizontal).toBe(true)
        if (onVertical) hasSouthArm = true
        if (onHorizontal && mx < -10) hasWestArm = true
        if (onHorizontal && mx > 10) hasEastArm = true
      }
    }

    expect(hasSouthArm).toBe(true)
    expect(hasWestArm).toBe(true)
    expect(hasEastArm).toBe(true)

    // ATS non-motorway 2-lane roads produce double yellow centerlines
    const atsYellow = ats.filter((m) => m.style === 'centerYellow')
    expect(atsYellow.length).toBeGreaterThan(0)
  })

  it('extrudes fallback road polygons from tiles when surfaces are absent and builds synthetic scenes', () => {
    const polys = extrudeFallbackRoadPolygons([
      makeRoad(
        [
          [0, 0],
          [0, -50],
        ],
        9.0,
      ),
    ])
    expect(polys).toHaveLength(1)
    expect(polys[0].maxX - polys[0].minX).toBeCloseTo(9.0, 1)
    expect(polys[0].maxZ - polys[0].minZ).toBeCloseTo(50.0, 1)

    const tj = buildSyntheticJunctionSnapshot('tjunction', 1200, -3400)
    expect(tj.hasSurfaceTiles).toBe(true)
    expect(tj.surfaceTiles[0].polygons).toHaveLength(1)
    expect(tj.roadTiles[0].markingsEts.length).toBeGreaterThan(0)

    const cr = buildSyntheticJunctionSnapshot('crossroad', 1200, -3400)
    expect(cr.hasSurfaceTiles).toBe(true)
    expect(cr.surfaceTiles[0].polygons[0].rings[0].coords.length).toBeGreaterThan(20)

    const rb = buildSyntheticJunctionSnapshot('roundabout', 1200, -3400)
    expect(rb.hasSurfaceTiles).toBe(true)
    // Outer ring + inner central island cutout hole
    expect(rb.surfaceTiles[0].polygons[0].rings).toHaveLength(2)
    expect(rb.roadTiles[0].markingsEts.length).toBeGreaterThan(0)

    const ramp = buildSyntheticJunctionSnapshot('ramp', 1200, -3400)
    expect(ramp.hasSurfaceTiles).toBe(true)
    expect(ramp.surfaceTiles[0].polygons.some((p) => p.level === 1)).toBe(true)
    expect(ramp.surfaceTiles[0].edges.length).toBe(2)
  })

  it('deduplicates overlapping roundabout curves and avoids ATS double-yellow inside one-way rings', () => {
    const rMid = 20
    const makeArc = (a0: number, a1: number, steps: number): [number, number][] => {
      const pts: [number, number][] = []
      for (let i = 0; i <= steps; i++) {
        const a = a0 + (a1 - a0) * (i / steps)
        pts.push([Math.cos(a) * rMid, Math.sin(a) * rMid])
      }
      return pts
    }

    const singleArc = makeRoad(makeArc(0, Math.PI * 2, 48), 9.0, 'local')
    const singleResult = extractRoadMarkings([singleArc])
    const singleCount = singleResult.ets.reduce((sum, c) => sum + c.segments.length / 4, 0)

    // Stack 3 overlapping `(from, to)` roundabout curves as SCS `mod.rs` exports
    const stackedResult = extractRoadMarkings([
      singleArc,
      makeRoad(makeArc(0, Math.PI * 1.5, 36), 9.0, 'local'),
      makeRoad(makeArc(Math.PI * 0.5, Math.PI * 2, 36), 9.0, 'local'),
    ])
    const stackedCount = stackedResult.ets.reduce((sum, c) => sum + c.segments.length / 4, 0)

    expect(singleCount).toBeGreaterThan(4)
    // Deduplication keeps segment count virtually identical to a single ring (no 2x/3x doubled dashes)
    expect(stackedCount).toBeLessThanOrEqual(singleCount + 2)
    // One-way roundabout ring must never draw ATS opposing-traffic double-yellow lines
    expect(stackedResult.ats.filter((m) => m.style === 'centerYellow')).toHaveLength(0)
    expect(stackedResult.ats.filter((m) => m.style === 'dashWhite').length).toBeGreaterThan(0)
  })

  it('suppresses overlapping ramp merge markings in shallow-angle highway gores while keeping mainline continuous', () => {
    // 3-lane motorway running straight North along x = 0 (`width = 13.5 m`, 2 interior dividers at x ≈ ±2.1 m)
    const mainline = makeRoad(
      [
        [0, 60],
        [0, -160],
      ],
      13.5,
      'motorway',
    )
    // 2-lane off-ramp diverging at ~16 deg from inside the mainline corridor (`x = 2` -> `x = 30`)
    const ramp = makeRoad(
      [
        [2.0, 0],
        [4.5, -20],
        [9.0, -40],
        [16.0, -65],
        [28.0, -105],
      ],
      8.6,
      'trunk',
    )

    const { ets } = extractRoadMarkings([mainline, ramp])
    const dashes = ets.filter((m) => m.style === 'dashWhite')

    let rampInsideGoreCount = 0
    let rampClearBodyCount = 0
    let mainlineThroughGoreCount = 0

    for (const chunk of dashes) {
      const s = chunk.segments
      for (let i = 0; i < s.length; i += 4) {
        const mx = (s[i] + s[i + 2]) * 0.5
        const mz = (s[i + 1] + s[i + 3]) * 0.5
        const dx = Math.abs(s[i + 2] - s[i])
        const dz = Math.abs(s[i + 3] - s[i + 1])
        const isMainline = dx < 0.2 && dz > 0.5
        if (isMainline && mz <= 0 && mz >= -40) {
          mainlineThroughGoreCount++
        } else if (!isMainline) {
          if (mx < 7.0) rampInsideGoreCount++
          if (mx > 13.0) rampClearBodyCount++
        }
      }
    }

    expect(mainlineThroughGoreCount).toBeGreaterThan(2)
    expect(rampInsideGoreCount).toBe(0)
    expect(rampClearBodyCount).toBeGreaterThan(0)
  })

  it('treats ATS divided dual-carriageway trunk roads as one-way (white dashes, no double yellow)', () => {
    const rightWay = makeRoad(
      [
        [8, 60],
        [8, -120],
      ],
      9.0,
      'trunk',
    )
    const leftWay = makeRoad(
      [
        [-8, 60],
        [-8, -120],
      ],
      9.0,
      'trunk',
    )

    const { ats } = extractRoadMarkings([rightWay, leftWay])
    expect(ats.filter((m) => m.style === 'centerYellow')).toHaveLength(0)
    expect(ats.filter((m) => m.style === 'dashWhite').length).toBeGreaterThan(0)
  })

  it('compensates legacy motorway shoulders and single-lane ramps without extra phantom lanes', () => {
    // Legacy single-carriageway motorway ramp with left emergency shoulder (8.5 m / 9.5 m) -> 1 lane
    expect(inferLaneCountFromWidth(8.5, { roadClass: 'motorway', isDividedTwin: false, isRampLike: true })).toBe(1)
    expect(inferLaneCountFromWidth(9.5, { roadClass: 'motorway', isDividedTwin: false, isRampLike: true })).toBe(1)
    // Legacy hardcoded prefab motorway ramp connector (16.0 m) -> 1 lane when ramp-like
    expect(inferLaneCountFromWidth(16.0, { roadClass: 'motorway', isDividedTwin: false, isRampLike: true })).toBe(1)
    // Legacy divided 2-lane motorway with shoulders (12.5..13.5 m) -> 2 lanes (not 3)
    expect(inferLaneCountFromWidth(12.5, { roadClass: 'motorway', isDividedTwin: true })).toBe(2)
    expect(inferLaneCountFromWidth(13.5, { roadClass: 'motorway', isDividedTwin: true })).toBe(2)
    // Legacy divided 3-lane motorway with shoulders (17.5..18.0 m) -> 3 lanes (not 4)
    expect(inferLaneCountFromWidth(18.0, { roadClass: 'motorway', isDividedTwin: true })).toBe(3)

    // Legacy 1-lane motorway ramp emits 0 dashed dividers
    const legacyRamp = makeRoad(
      [
        [0, 40],
        [12, -20],
        [36, -65],
      ],
      8.5,
      'motorway',
    )
    const legacyRes = extractRoadMarkings([legacyRamp])
    expect(legacyRes.hasDriveMeta).toBe(false)
    expect(legacyRes.ets.filter((m) => m.style === 'dashWhite')).toHaveLength(0)
  })

  it('emits authoritative drivable corridors, true lane edges, and zero interior dashes on 1-lane motorway ramps', () => {
    // 1-lane motorway ramp with left shoulder (8.5 m total surface, 4.5 m driving lane)
    const ramp = makeRoad(
      [
        [0, 50],
        [0, -100],
      ],
      8.5,
      'motorway',
      { lanes: 1, driveWidth: 4.5, oneway: true },
    )
    const res = extractRoadMarkings([ramp])
    expect(res.hasDriveMeta).toBe(true)
    expect(res.ets.filter((m) => m.style === 'dashWhite')).toHaveLength(0)
    expect(res.ats.filter((m) => m.style === 'centerYellow')).toHaveLength(0)

    const edges = res.ets.filter((m) => m.style === 'edgeWhite')
    expect(edges.length).toBeGreaterThan(0)
    const xs = new Set<number>()
    for (const chunk of edges) {
      for (let i = 0; i < chunk.segments.length; i += 4) {
        xs.add(Number(chunk.segments[i].toFixed(2)))
      }
    }
    expect([...xs].sort((a, b) => a - b)).toEqual([-2.25, 2.25])
    expect(res.driveCorridors.length).toBeGreaterThan(0)
    expect(res.driveCorridors[0].maxX - res.driveCorridors[0].minX).toBeCloseTo(4.5, 2)

    // 2-lane motorway with shoulders (13.5 m surface, 9.0 m driving width): 1 centerline dash + ±4.5 m edgeWhite
    const hwy2 = makeRoad(
      [
        [0, 60],
        [0, -120],
      ],
      13.5,
      'motorway',
      { lanes: 2, driveWidth: 9.0, oneway: true },
    )
    const hwy2Res = extractRoadMarkings([hwy2])
    const dashXs = new Set<number>()
    for (const chunk of hwy2Res.ets.filter((m) => m.style === 'dashWhite')) {
      for (let i = 0; i < chunk.segments.length; i += 4) {
        dashXs.add(Number(chunk.segments[i].toFixed(2)))
      }
    }
    expect([...dashXs]).toEqual([0])

    // Synthetic ramp demo scene exposes drive metadata and 1-lane off-ramp with zero interior dashes
    const synthRamp = buildSyntheticJunctionSnapshot('ramp', 1200, -3400)
    expect(synthRamp.roadTiles[0].hasDriveMeta).toBe(true)
    expect(synthRamp.roadTiles[0].driveCorridors.length).toBeGreaterThan(0)
  })

  it('keeps through-motorway bridge markings continuous across perpendicular grade-separated underpasses', () => {
    const motorway = makeRoad(
      [
        [0, 80],
        [0, -80],
      ],
      12.5,
      'motorway',
      { lanes: 2, driveWidth: 9.0, oneway: true },
    )
    const underpass = makeRoad(
      [
        [-80, 0],
        [80, 0],
      ],
      9.0,
      'local',
    )
    const res = extractRoadMarkings([motorway, underpass])
    // Motorway edgeWhite lines must remain continuous right over z = 0 (no 30 m overpass gap!)
    const edgesOverBridge = res.ets
      .filter((m) => m.style === 'edgeWhite')
      .flatMap((c) => {
        const out: number[] = []
        for (let i = 0; i < c.segments.length; i += 4) {
          const z0 = c.segments[i + 1]
          const z1 = c.segments[i + 3]
          if (Math.min(z0, z1) <= 2 && Math.max(z0, z1) >= -2) out.push(c.segments[i])
        }
        return out
      })
    expect(edgesOverBridge.length).toBeGreaterThanOrEqual(2)
  })

  it('shifts legacy divided motorways inward toward the median and inherits connected widths on 16 m prefabs', () => {
    // Legacy 2+2 divided motorway (`w = 12.5 m`, 3.5 m outer shoulders):
    // Right carriageway centered at x = +8.0, left twin at x = -8.0 (median at x = 0)
    const rightMain = makeRoad(
      [
        [8.0, 60],
        [8.0, 0],
      ],
      12.5,
      'motorway',
    )
    // Legacy 16.0 m prefab bridge connector continuing from rightMain (`z = 0 -> -60`)
    const rightPrefab = makeRoad(
      [
        [8.0, 0],
        [8.0, -60],
      ],
      16.0,
      'motorway',
    )
    const leftMain = makeRoad(
      [
        [-8.0, 60],
        [-8.0, -60],
      ],
      12.5,
      'motorway',
    )

    const res = extractRoadMarkings([rightMain, rightPrefab, leftMain])
    expect(res.hasDriveMeta).toBe(false)
    expect(res.driveCorridors.length).toBeGreaterThan(0)

    // Right carriageway (including its 16 m prefab!) must have ONLY 1 dashed divider shifted inward (< 8.0 -> ~6.53)
    // and left twin must shift inward (> -8.0 -> ~-6.53)
    const rightDashXs = new Set<number>()
    const leftDashXs = new Set<number>()
    for (const chunk of res.ets.filter((m) => m.style === 'dashWhite')) {
      for (let i = 0; i < chunk.segments.length; i += 4) {
        const mx = Number(((chunk.segments[i] + chunk.segments[i + 2]) * 0.5).toFixed(2))
        if (mx > 0) rightDashXs.add(mx)
        else leftDashXs.add(mx)
      }
    }
    expect(rightDashXs.size).toBe(1)
    expect(leftDashXs.size).toBe(1)
    const rx = [...rightDashXs][0]
    const lx = [...leftDashXs][0]
    expect(rx).toBeLessThan(7.0)
    expect(rx).toBeGreaterThan(6.0)
    expect(lx).toBeGreaterThan(-7.0)
    expect(lx).toBeLessThan(-6.0)

    // Corridor chunks are <= 10 m long and carry start/mid/end probes for short overpass decks
    for (const cor of res.driveCorridors) {
      expect(Math.hypot(cor.endX - cor.startX, cor.endZ - cor.startZ)).toBeLessThanOrEqual(12.5)
      expect(Number.isFinite(cor.startX) && Number.isFinite(cor.endZ)).toBe(true)
    }
  })

  it('suppresses internal transverse seam edges between touching level-0 road surface polygons', () => {
    const makeRectPoly = (z0: number, z1: number): AssistSurfacePolygon => {
      // 4 edges: 0: left (-5,z0)->(-5,z1), 1: top (-5,z1)->(5,z1), 2: right (5,z1)->(5,z0), 3: bottom (5,z0)->(-5,z0)
      const coords = new Float32Array([-5, z0, -5, z1, 5, z1, 5, z0])
      const borderFlags = new Uint8Array(4)
      return {
        kind: 'road',
        roadClass: 'motorway',
        level: 0,
        rings: [{ coords, borderFlags, minX: -5, maxX: 5, minZ: Math.min(z0, z1), maxZ: Math.max(z0, z1) }],
        minX: -5,
        maxX: 5,
        minZ: Math.min(z0, z1),
        maxZ: Math.max(z0, z1),
      }
    }
    const south = makeRectPoly(20, 0)
    const north = makeRectPoly(0, -20)
    suppressInternalSurfaceSeams([south, north])

    // Shared transverse seam at z = 0 (`south` edge 1 and `north` edge 3) must be suppressed (`1`)
    expect(south.rings[0].borderFlags[1]).toBe(1)
    expect(north.rings[0].borderFlags[3]).toBe(1)
    // True left/right outer curbs (`edge 0` and `edge 2`) must remain unsuppressed (`0`)
    expect(south.rings[0].borderFlags[0]).toBe(0)
    expect(south.rings[0].borderFlags[2]).toBe(0)
    expect(north.rings[0].borderFlags[0]).toBe(0)
    expect(north.rings[0].borderFlags[2]).toBe(0)
  })
})
