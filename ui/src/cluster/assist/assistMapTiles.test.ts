import { describe, expect, it } from 'vitest'
import {
  buildSyntheticJunctionSnapshot,
  extractRoadMarkings,
  extrudeFallbackRoadPolygons,
  inferLaneCountFromWidth,
  type RawRoadLine,
} from './assistMapTiles'

function makeRoad(
  pts: readonly [number, number][],
  width: number,
  roadClass: RawRoadLine['roadClass'] = 'local',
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
  return { coords, width, roadClass, tunnel: false, minX, minZ, maxX, maxZ }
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
})
