import { offsetLine, type Point, roadCurve } from '../../cabin/maps/route'

const TWO_PI = Math.PI * 2
const AGAINST_DOT = -0.5

/** Maximum samples stored in a `RoadSpine` typed buffer. */
export const MAX_SPINE_SAMPLES = 64

/**
 * Non-uniform arc-length sample stations (metres, relative to ego cab).
 * Denser near the camera where perspective magnification is highest, tapering smoothly to 176 m.
 */
export const SPINE_S: readonly number[] = [
  // -14 .. 24 m (2.0 m steps, 20 points)
  -14, -12, -10, -8, -6, -4, -2, 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24,
  // 27 .. 60 m (3.0 m steps, 12 points)
  27, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57, 60,
  // 64.5 .. 132 m (4.5 m steps, 16 points)
  64.5, 69, 73.5, 78, 82.5, 87, 91.5, 96, 100.5, 105, 109.5, 114, 118.5, 123, 127.5, 132,
  // 140 .. 176 m (6.0 m steps, 6 points)
  140, 146, 152, 158, 164, 176,
]

export const ELEVATION_GAIN = 0.55
export const ELEVATION_MAX = 5.0

const STEER_CURVATURE_GAIN = 0.025
const MAX_FALLBACK_CURVATURE = 0.022 // min visual radius ~45.5 m
const MAX_ARC_ANGLE = 1.25 // ~71.6 deg before C1 tangent continuation
const ROUTE_FULL_DIST = 12.0
const ROUTE_FADE_DIST = 26.0
const MAX_LANE_ANCHOR = 8.0
/** Max ego lateral offset from route centerline kept in world-aligned mode (covers 2/3/4-lane 4.5 m highways). */
const MAX_WORLD_LANE_ANCHOR = 7.5
/** Lead-in before the actual bend vertex where ego-lane anchor starts easing into the intersection turn (metres). */
const WORLD_TURN_LEAD_M = 4.0
/** Distance past the bend onset over which ego-lane anchor finishes converging to the post-turn world path (metres). */
const WORLD_TURN_THROUGH_M = 18.0
/** Slightly wider transition window for shallow highway exit ramps (`exit-*` / `keep-*` / `slight-*`). */
const WORLD_EXIT_LEAD_M = 14.0
const WORLD_EXIT_THROUGH_M = 14.0
/** Minimum heading deflection (cos(18 deg)) inside a `routePaths` junction span to treat it as a turn/exit rather than a straight-on highway prefab. */
const JUNCTION_TURN_COS = Math.cos((18 * Math.PI) / 180)
/** Local onset threshold (cos(12 deg)) used to pinpoint the exact vertex where a turn actually begins curving. */
const BEND_ONSET_COS = Math.cos((12 * Math.PI) / 180)
/** Minimum heading deflection (cos(30 deg)) across a 16 m span along `poly` to detect an un-pathed sharp intersection/ramp bend. */
const SHARP_BEND_COS = Math.cos((30 * Math.PI) / 180)
const SHARP_BEND_WINDOW_M = 16.0
const TELEPORT_RESET_DIST = 40.0
const MIN_YAW_STEP_M = 0.15

const SHALLOW_EXIT_NAV_TURNS = new Set([
  'exit-left',
  'exit-right',
  'keep-left',
  'keep-right',
  'slight-left',
  'slight-right',
])

/** `[x, z, fx, fz, distanceLeft, height]` as sent by the host `route` message. */
export type RawRouteNode = [number, number, number, number, number, number]

export interface RoadSpine {
  s: Float64Array
  cx: Float64Array
  cy: Float64Array
  cz: Float64Array
  tx: Float64Array
  tz: Float64Array
  nx: Float64Array
  nz: Float64Array
  length: number
  routeWeight: number
  curvature: number
  sinPitch: number
  maxVisibleS: number
  /** Remaining arc-length (metres ahead of ego) to the true end of the GPS route (`Infinity` while mid-route; `0` when off-route). */
  routeEndS: number
}

export interface SpineSample {
  right: number
  up: number
  forward: number
  nx: number
  nz: number
  /** Local road tangent yaw in ego frame (radians, left positive — matches `AssistVehicle.relYaw`). */
  yaw: number
}

export interface SpineProjection {
  s: number
  lateral: number
  up: number
  tangentYaw: number
}

interface LocalWorldPolyline {
  x: Float64Array
  z: Float64Array
  y: Float64Array
  cumS: Float64Array
  /** Cumulative arc-length stations (`cumS`) where non-straight `routePaths` junction/turn/exit spans begin. */
  turnStarts: Float64Array
  /** True when the local window reaches the final node of the active route. */
  reachesRouteEnd: boolean
  length: number
}

export interface LocalRouteCache {
  routeNodes: readonly RawRouteNode[] | null
  routePaths: ReadonlyMap<number, [number, number][]> | null
  routeShifts: ReadonlyMap<number, number> | null
  winStart: number
  winEnd: number
  polyline: LocalWorldPolyline | null
}

export interface RoadMotionEstimator {
  initialized: boolean
  lastPx: number
  lastPz: number
  lastHeading: number
  lastRouteId: number | null
  yawCurvature: number
  smoothCurvature: number
  smoothPitch: number
  hasLaneAnchor: boolean
  smoothLaneAnchor: number
}

export interface BuildRoadSpineParams {
  px: number
  py: number
  pz: number
  headingTurns: number
  pitchTurns: number
  speed: number
  steering: number
  dt: number
  paused: boolean
  routeId: number | null
  routeNodes: readonly RawRouteNode[] | null
  routePaths: ReadonlyMap<number, [number, number][]>
  routeShifts: ReadonlyMap<number, number>
  routeNext: number
  snapSmoothing?: boolean
  /** When true (real vector map tiles active), keep the route world-aligned through upcoming turns/exits while preserving ego-lane anchoring on open multi-lane roads. */
  worldAligned?: boolean
  /** Signed lateral offset (metres, right positive) from ego truck to its current painted lane center, measured from real map tiles. */
  laneCenterInEgoRight?: number | null
  /** Upcoming navigation maneuver kind (e.g. `'exit-right'`, `'left'`, `'roundabout'`). */
  navTurn?: string | null
  /** Forward distance (metres) to the upcoming navigation maneuver. */
  navDistanceToTurn?: number | null
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function wrapAngleRad(rad: number): number {
  let a = rad % TWO_PI
  if (a > Math.PI) a -= TWO_PI
  if (a < -Math.PI) a += TWO_PI
  return a
}

/** Softly scales & saturates raw vertical elevation delta (metres) so hills look natural without clipping the HUD. */
export function scaleElevation(rawDeltaY: number): number {
  if (!Number.isFinite(rawDeltaY) || rawDeltaY === 0) return 0
  return ELEVATION_MAX * Math.tanh((rawDeltaY * ELEVATION_GAIN) / ELEVATION_MAX)
}

export function createRoadSpine(): RoadSpine {
  const s = new Float64Array(MAX_SPINE_SAMPLES)
  for (let i = 0; i < SPINE_S.length; i++) s[i] = SPINE_S[i]
  return {
    s,
    cx: new Float64Array(MAX_SPINE_SAMPLES),
    cy: new Float64Array(MAX_SPINE_SAMPLES),
    cz: new Float64Array(MAX_SPINE_SAMPLES),
    tx: new Float64Array(MAX_SPINE_SAMPLES),
    tz: new Float64Array(MAX_SPINE_SAMPLES),
    nx: new Float64Array(MAX_SPINE_SAMPLES),
    nz: new Float64Array(MAX_SPINE_SAMPLES),
    length: SPINE_S.length,
    routeWeight: 0,
    curvature: 0,
    sinPitch: 0,
    maxVisibleS: SPINE_S[SPINE_S.length - 1],
    routeEndS: 0,
  }
}

export function createLocalRouteCache(): LocalRouteCache {
  return {
    routeNodes: null,
    routePaths: null,
    routeShifts: null,
    winStart: -1,
    winEnd: -1,
    polyline: null,
  }
}

export function createRoadMotionEstimator(): RoadMotionEstimator {
  return {
    initialized: false,
    lastPx: 0,
    lastPz: 0,
    lastHeading: 0,
    lastRouteId: null,
    yawCurvature: 0,
    smoothCurvature: 0,
    smoothPitch: 0,
    hasLaneAnchor: false,
    smoothLaneAnchor: 0,
  }
}

function nodeHeight(nodes: readonly RawRouteNode[], idx: number): number {
  const h = nodes[idx]?.[5]
  return typeof h === 'number' && Number.isFinite(h) ? h : 0
}

function nodeSlope(nodes: readonly RawRouteNode[], idx: number): number {
  const n = nodes.length
  const h = nodeHeight(nodes, idx)
  const hasPrev = idx > 0
  const hasNext = idx + 1 < n
  let dPrev = 0
  let dNext = 0
  if (hasPrev) {
    const len = Math.max(0.5, Math.hypot(nodes[idx][0] - nodes[idx - 1][0], nodes[idx][1] - nodes[idx - 1][1]))
    dPrev = (h - nodeHeight(nodes, idx - 1)) / len
  }
  if (hasNext) {
    const len = Math.max(0.5, Math.hypot(nodes[idx + 1][0] - nodes[idx][0], nodes[idx + 1][1] - nodes[idx][1]))
    dNext = (nodeHeight(nodes, idx + 1) - h) / len
  }
  if (hasPrev && hasNext) {
    if (dPrev * dNext <= 0) return 0
    return (2 * dPrev * dNext) / (dPrev + dNext)
  }
  return hasNext ? dNext : dPrev
}

function orientedForward(nodes: readonly RawRouteNode[], idx: number): Point {
  const cur = nodes[idx]
  const fx = Number.isFinite(cur[2]) ? cur[2] : 0
  const fz = Number.isFinite(cur[3]) ? cur[3] : -1
  let tx = 0
  let tz = 0
  if (idx > 0) {
    const dx = cur[0] - nodes[idx - 1][0]
    const dz = cur[1] - nodes[idx - 1][1]
    const l = Math.hypot(dx, dz)
    if (l > 1e-4) {
      tx += dx / l
      tz += dz / l
    }
  }
  if (idx + 1 < nodes.length) {
    const dx = nodes[idx + 1][0] - cur[0]
    const dz = nodes[idx + 1][1] - cur[1]
    const l = Math.hypot(dx, dz)
    if (l > 1e-4) {
      tx += dx / l
      tz += dz / l
    }
  }
  const fl = Math.hypot(fx, fz)
  if (fl < 1e-4) {
    const tl = Math.hypot(tx, tz)
    return tl > 1e-4 ? [tx / tl, tz / tl] : [0, -1]
  }
  const ufx = fx / fl
  const ufz = fz / fl
  return ufx * tx + ufz * tz < 0 ? [-ufx, -ufz] : [ufx, ufz]
}

function resolveLocalWindow(nodes: readonly RawRouteNode[], routeNext: number): { winStart: number; winEnd: number } {
  const n = nodes.length
  const anchor = clamp(Math.floor(routeNext), 0, n - 1)
  let winStart = anchor
  let backDist = 0
  while (winStart > 0 && anchor - winStart < 6 && backDist < 80) {
    const a = nodes[winStart - 1]
    const b = nodes[winStart]
    backDist += Math.hypot(b[0] - a[0], b[1] - a[1])
    winStart--
  }
  let winEnd = anchor
  let fwdDist = 0
  while (winEnd + 1 < n && winEnd - anchor < 28 && fwdDist < 260) {
    const a = nodes[winEnd]
    const b = nodes[winEnd + 1]
    fwdDist += Math.hypot(b[0] - a[0], b[1] - a[1])
    winEnd++
  }
  if (winEnd === winStart && winEnd + 1 < n) winEnd++
  if (winEnd === winStart && winStart > 0) winStart--
  return { winStart, winEnd }
}

function getLocalRoutePolyline(
  cache: LocalRouteCache,
  routeNodes: readonly RawRouteNode[] | null,
  routePaths: ReadonlyMap<number, [number, number][]>,
  routeShifts: ReadonlyMap<number, number>,
  routeNext: number,
): LocalWorldPolyline | null {
  if (!routeNodes || routeNodes.length < 2) {
    cache.routeNodes = null
    cache.polyline = null
    return null
  }
  const { winStart, winEnd } = resolveLocalWindow(routeNodes, routeNext)
  if (
    cache.routeNodes === routeNodes &&
    cache.routePaths === routePaths &&
    cache.routeShifts === routeShifts &&
    cache.winStart === winStart &&
    cache.winEnd === winEnd
  ) {
    return cache.polyline
  }

  const xs: number[] = []
  const zs: number[] = []
  const ys: number[] = []
  const turnStartIdx: number[] = []

  for (let i = winStart; i < winEnd; i++) {
    const a = routeNodes[i]
    const b = routeNodes[i + 1]
    if (!Number.isFinite(a[0]) || !Number.isFinite(a[1]) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) {
      continue
    }
    const path = routePaths.get(i)
    const isResolvedJunction = Boolean(path && path.length >= 2)
    let pts: Point[]
    if (isResolvedJunction && path) {
      pts = path
    } else {
      const f0 = orientedForward(routeNodes, i)
      const f1 = orientedForward(routeNodes, i + 1)
      const curve = roadCurve([a[0], a[1]], f0, [b[0], b[1]], f1)
      const s0 = routeShifts.get(i) ?? 0
      const s1 = routeShifts.get(i + 1) ?? 0
      pts = s0 === 0 && s1 === 0 ? curve : offsetLine(curve, s0, s1)
    }

    // Detect non-straight `routePaths` junction/exit/roundabout spans (ignoring straight-through highway prefabs),
    // and pinpoint the exact vertex where the bend actually starts rather than the straight prefab entry node.
    let pendingTurnPtOffset = -1
    if (isResolvedJunction && pts.length >= 2) {
      let inTx = 0
      let inTz = 0
      if (xs.length >= 2) {
        const dx = xs[xs.length - 1] - xs[xs.length - 2]
        const dz = zs[zs.length - 1] - zs[zs.length - 2]
        const l = Math.hypot(dx, dz)
        if (l > 0.25) {
          inTx = dx / l
          inTz = dz / l
        }
      }
      if (inTx === 0 && inTz === 0) {
        for (let k = 1; k < pts.length; k++) {
          const dx = pts[k][0] - pts[k - 1][0]
          const dz = pts[k][1] - pts[k - 1][1]
          const l = Math.hypot(dx, dz)
          if (l > 0.25) {
            inTx = dx / l
            inTz = dz / l
            break
          }
        }
      }
      if (inTx !== 0 || inTz !== 0) {
        let minDot = 1
        let onsetK = -1
        for (let k = 1; k < pts.length; k++) {
          const dx = pts[k][0] - pts[k - 1][0]
          const dz = pts[k][1] - pts[k - 1][1]
          const l = Math.hypot(dx, dz)
          if (l < 0.5) continue
          const dot = (dx / l) * inTx + (dz / l) * inTz
          if (dot < minDot) minDot = dot
          if (onsetK < 0 && dot < BEND_ONSET_COS) {
            onsetK = k - 1
          }
        }
        const chordDx = pts[pts.length - 1][0] - pts[0][0]
        const chordDz = pts[pts.length - 1][1] - pts[0][1]
        const chordLen = Math.hypot(chordDx, chordDz)
        if (chordLen > 0.5) {
          const chordDot = (chordDx / chordLen) * inTx + (chordDz / chordLen) * inTz
          if (chordDot < minDot) minDot = chordDot
        }
        if (minDot < JUNCTION_TURN_COS) {
          pendingTurnPtOffset = onsetK >= 0 ? onsetK : 0
        }
      }
    }

    // Compute cumulative arc length along this span for C1 monotone Hermite height interpolation.
    const spanLen: number[] = new Array(pts.length)
    spanLen[0] = 0
    for (let k = 1; k < pts.length; k++) {
      spanLen[k] = spanLen[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])
    }
    const totalL = spanLen[pts.length - 1]
    const h0 = nodeHeight(routeNodes, i)
    const h1 = nodeHeight(routeNodes, i + 1)
    const m0 = nodeSlope(routeNodes, i)
    const m1 = nodeSlope(routeNodes, i + 1)

    for (let k = 0; k < pts.length; k++) {
      const px = pts[k][0]
      const pz = pts[k][1]
      if (!Number.isFinite(px) || !Number.isFinite(pz)) continue
      const isDup = xs.length > 0 && Math.hypot(px - xs[xs.length - 1], pz - zs[zs.length - 1]) < 0.05
      if (!isDup) {
        const u = totalL > 1e-4 ? spanLen[k] / totalL : 0
        const u2 = u * u
        const u3 = u2 * u
        const py =
          (2 * u3 - 3 * u2 + 1) * h0 +
          (u3 - 2 * u2 + u) * (m0 * totalL) +
          (-2 * u3 + 3 * u2) * h1 +
          (u3 - u2) * (m1 * totalL)
        xs.push(px)
        zs.push(pz)
        ys.push(py)
      }
      if (k === pendingTurnPtOffset && xs.length > 0) {
        turnStartIdx.push(xs.length - 1)
      }
    }
  }

  let polyline: LocalWorldPolyline | null = null
  if (xs.length >= 2) {
    const n = xs.length
    const x = new Float64Array(n)
    const z = new Float64Array(n)
    const y = new Float64Array(n)
    const cumS = new Float64Array(n)
    x[0] = xs[0]
    z[0] = zs[0]
    y[0] = ys[0]
    cumS[0] = 0
    for (let i = 1; i < n; i++) {
      x[i] = xs[i]
      z[i] = zs[i]
      y[i] = ys[i]
      cumS[i] = cumS[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1])
    }
    const turnStarts = new Float64Array(turnStartIdx.length)
    for (let i = 0; i < turnStartIdx.length; i++) {
      const idx = clamp(turnStartIdx[i], 0, n - 1)
      turnStarts[i] = cumS[idx]
    }
    const reachesRouteEnd = winEnd >= routeNodes.length - 1
    polyline = { x, z, y, cumS, turnStarts, reachesRouteEnd, length: n }
  }

  cache.routeNodes = routeNodes
  cache.routePaths = routePaths
  cache.routeShifts = routeShifts
  cache.winStart = winStart
  cache.winEnd = winEnd
  cache.polyline = polyline
  return polyline
}

/**
 * Updates live yaw-rate + steering curvature and chassis pitch smoothing.
 * Computes yaw-rate curvature only on actual telemetry pose steps to stay immune to 20 Hz vs 60 fps mismatch.
 */
export function updateRoadMotion(
  est: RoadMotionEstimator,
  px: number,
  pz: number,
  headingTurns: number,
  pitchTurns: number,
  speed: number,
  steering: number,
  dt: number,
  paused: boolean,
  routeId: number | null,
  snap = false,
): void {
  const safeSteer = Number.isFinite(steering) ? clamp(steering, -1, 1) : 0
  const safePitch = Number.isFinite(pitchTurns) ? clamp(pitchTurns * TWO_PI, -0.35, 0.35) : 0
  const steerCurv = clamp(-safeSteer * STEER_CURVATURE_GAIN, -MAX_FALLBACK_CURVATURE, MAX_FALLBACK_CURVATURE) || 0

  if (routeId !== est.lastRouteId) {
    est.lastRouteId = routeId
    est.hasLaneAnchor = false
  }

  if (!est.initialized || snap) {
    est.initialized = true
    est.lastPx = px
    est.lastPz = pz
    est.lastHeading = headingTurns
    est.yawCurvature = steerCurv
    est.smoothCurvature = steerCurv
    est.smoothPitch = safePitch
    return
  }

  if (paused) return

  const distMoved = Math.hypot(px - est.lastPx, pz - est.lastPz)
  if (distMoved > TELEPORT_RESET_DIST) {
    est.lastPx = px
    est.lastPz = pz
    est.lastHeading = headingTurns
    est.yawCurvature = steerCurv
    est.smoothCurvature = steerCurv
    est.smoothPitch = safePitch
    est.hasLaneAnchor = false
    return
  }

  if (distMoved >= MIN_YAW_STEP_M) {
    if (speed > 0.5) {
      const dHeadRad = wrapAngleRad((headingTurns - est.lastHeading) * TWO_PI)
      const rawYawCurv = clamp(-dHeadRad / distMoved, -MAX_FALLBACK_CURVATURE, MAX_FALLBACK_CURVATURE)
      est.yawCurvature += (rawYawCurv - est.yawCurvature) * 0.45
    } else {
      est.yawCurvature = steerCurv
    }
    est.lastPx = px
    est.lastPz = pz
    est.lastHeading = headingTurns
  }

  // Blend yaw-rate curvature with responsive steering lead above 2 m/s; pure steering when slow/reversing.
  const yawWeight = speed <= 2.0 ? 0 : speed >= 6.0 ? 0.85 : ((speed - 2.0) / 4.0) * 0.85
  const targetCurv = clamp(
    est.yawCurvature * yawWeight + steerCurv * (1 - yawWeight),
    -MAX_FALLBACK_CURVATURE,
    MAX_FALLBACK_CURVATURE,
  )

  const alphaCurv = 1 - Math.exp(-Math.max(0.001, dt) / 0.24)
  const alphaPitch = 1 - Math.exp(-Math.max(0.001, dt) / 0.25)
  est.smoothCurvature += (targetCurv - est.smoothCurvature) * alphaCurv
  est.smoothPitch += (safePitch - est.smoothPitch) * alphaPitch
}

// Module-level scratch for polyline interpolation (zero GC)
const polyTmp = { wx: 0, wz: 0, wy: 0, wtx: 0, wtz: -1 }

function sampleWorldPolylineInto(poly: LocalWorldPolyline, targetS: number): void {
  const n = poly.length
  const totalS = poly.cumS[n - 1]
  if (targetS <= 0) {
    const dx = poly.x[1] - poly.x[0]
    const dz = poly.z[1] - poly.z[0]
    const segLen = Math.hypot(dx, dz) || 1
    const tx = dx / segLen
    const tz = dz / segLen
    const grade = (poly.y[1] - poly.y[0]) / segLen
    polyTmp.wx = poly.x[0] + tx * targetS
    polyTmp.wz = poly.z[0] + tz * targetS
    polyTmp.wy = poly.y[0] + grade * targetS
    polyTmp.wtx = tx
    polyTmp.wtz = tz
    return
  }
  if (targetS >= totalS) {
    const dx = poly.x[n - 1] - poly.x[n - 2]
    const dz = poly.z[n - 1] - poly.z[n - 2]
    const segLen = Math.hypot(dx, dz) || 1
    const tx = dx / segLen
    const tz = dz / segLen
    const grade = (poly.y[n - 1] - poly.y[n - 2]) / segLen
    const extra = targetS - totalS
    polyTmp.wx = poly.x[n - 1] + tx * extra
    polyTmp.wz = poly.z[n - 1] + tz * extra
    polyTmp.wy = poly.y[n - 1] + grade * extra
    polyTmp.wtx = tx
    polyTmp.wtz = tz
    return
  }
  // Binary search segment containing targetS
  let lo = 0
  let hi = n - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (poly.cumS[mid] <= targetS) lo = mid
    else hi = mid - 1
  }
  const s0 = poly.cumS[lo]
  const s1 = poly.cumS[lo + 1]
  const span = s1 - s0
  const t = span > 1e-6 ? (targetS - s0) / span : 0
  const dx = poly.x[lo + 1] - poly.x[lo]
  const dz = poly.z[lo + 1] - poly.z[lo]
  const segLen = Math.hypot(dx, dz) || 1
  polyTmp.wx = poly.x[lo] + dx * t
  polyTmp.wz = poly.z[lo] + dz * t
  polyTmp.wy = poly.y[lo] + (poly.y[lo + 1] - poly.y[lo]) * t
  polyTmp.wtx = dx / segLen
  polyTmp.wtz = dz / segLen
}

/**
 * Evaluates a C1-continuous circular arc with linear tangent continuation past `MAX_ARC_ANGLE`.
 * Positive curvature bends right (+x in ego space); negative bends left.
 */
function evalFallbackArc(
  s: number,
  kappa: number,
  sinPitch: number,
  out: { cx: number; cy: number; cz: number },
): void {
  const absK = Math.abs(kappa)
  if (absK < 1e-5) {
    out.cx = 0
    out.cz = s
  } else {
    const R = 1 / kappa
    const rawTheta = kappa * s
    if (Math.abs(rawTheta) <= MAX_ARC_ANGLE) {
      out.cx = R * (1 - Math.cos(rawTheta))
      out.cz = R * Math.sin(rawTheta)
    } else {
      const sign = rawTheta > 0 ? 1 : -1
      const capTheta = sign * MAX_ARC_ANGLE
      const sCap = capTheta / kappa
      const rem = s - sCap
      const cxCap = R * (1 - Math.cos(capTheta))
      const czCap = R * Math.sin(capTheta)
      const txCap = Math.sin(capTheta)
      const tzCap = Math.cos(capTheta)
      out.cx = cxCap + txCap * rem
      out.cz = czCap + tzCap * rem
    }
  }
  out.cy = scaleElevation(s * sinPitch)
}

const arcTmp = { cx: 0, cy: 0, cz: 0 }

const convergeTmp = { s: Infinity, isShallowExit: false }

/**
 * Finds the exact forward arc-length (`s >= 0` relative to `projS`) where the route actually begins
 * bending into a turning junction, roundabout, sharp ramp curve, or shallow diverging highway exit.
 * Never triggers prematurely on straight approach roads before a stop line.
 */
function findWorldConvergenceInto(
  poly: LocalWorldPolyline,
  projS: number,
  maxLookaheadS: number,
  navTurn: string | null | undefined,
  navDistanceToTurn: number | null | undefined,
): void {
  let best = Infinity
  let isShallowExit = false

  // 1. Exact bend-onset vertices inside non-straight `routePaths` junction/turn/exit spans
  const turns = poly.turnStarts
  for (let i = 0; i < turns.length; i++) {
    const relS = turns[i] - projS
    if (relS >= -6 && relS <= maxLookaheadS) {
      const clamped = relS < 0 ? 0 : relS
      if (clamped < best) {
        best = clamped
        isShallowExit = false
      }
    }
  }

  // 2. Shallow highway exit / fork maneuver hint (for gentle diverging ramps whose bend starts subtly)
  if (
    navTurn &&
    SHALLOW_EXIT_NAV_TURNS.has(navTurn) &&
    typeof navDistanceToTurn === 'number' &&
    Number.isFinite(navDistanceToTurn) &&
    navDistanceToTurn >= 0 &&
    navDistanceToTurn <= maxLookaheadS
  ) {
    if (navDistanceToTurn < best) {
      best = navDistanceToTurn
      isShallowExit = true
    }
  }

  // 3. Geometric sharp-bend scan along `poly` (30 deg deflection within 16 m), then refine to the exact
  //    bend-onset station (`dot < cos(12 deg)`) so the straight approach road before a corner stays anchored.
  const totalS = poly.cumS[poly.length - 1]
  const scanLimit = Math.min(best, maxLookaheadS, totalS - projS - SHARP_BEND_WINDOW_M)
  for (let s = 0; s <= scanLimit; s += 4) {
    sampleWorldPolylineInto(poly, projS + s)
    const tx0 = polyTmp.wtx
    const tz0 = polyTmp.wtz
    sampleWorldPolylineInto(poly, projS + s + SHARP_BEND_WINDOW_M)
    const dot = tx0 * polyTmp.wtx + tz0 * polyTmp.wtz
    if (dot < SHARP_BEND_COS) {
      let onsetS = s + SHARP_BEND_WINDOW_M
      for (let r = s + 2; r <= s + SHARP_BEND_WINDOW_M; r += 2) {
        sampleWorldPolylineInto(poly, projS + r)
        if (tx0 * polyTmp.wtx + tz0 * polyTmp.wtz < BEND_ONSET_COS) {
          onsetS = r
          break
        }
      }
      if (onsetS < best) {
        best = onsetS
        isShallowExit = false
      }
      break
    }
  }

  convergeTmp.s = best
  convergeTmp.isShallowExit = isShallowExit
}

/**
 * Populates `spine` in-place with ego-space 3D centerline points, tangents, and right-normals.
 * Combines real GPS route Hermite/junction splines (with node heights and lane anchoring) and
 * smooth yaw-rate/steering circular-arc fallback when off-route or in free roam.
 */
export function buildRoadSpineInto(
  spine: RoadSpine,
  cache: LocalRouteCache,
  est: RoadMotionEstimator,
  params: BuildRoadSpineParams,
): void {
  const {
    px,
    pz,
    headingTurns,
    pitchTurns,
    speed,
    steering,
    dt,
    paused,
    routeId,
    routeNodes,
    routePaths,
    routeShifts,
    routeNext,
    snapSmoothing = false,
    worldAligned = false,
    laneCenterInEgoRight = null,
    navTurn = null,
    navDistanceToTurn = null,
  } = params

  updateRoadMotion(est, px, pz, headingTurns, pitchTurns, speed, steering, dt, paused, routeId, snapSmoothing)

  const rad = headingTurns * TWO_PI
  const hSin = Math.sin(rad)
  const hCos = Math.cos(rad)
  const fx = -hSin
  const fz = -hCos
  const rx = hCos
  const rz = -hSin

  const poly = getLocalRoutePolyline(cache, routeNodes, routePaths, routeShifts, routeNext)

  let routeWeight = 0
  let projS = 0
  let projY = 0
  let laneAnchor = 0

  if (poly && poly.length >= 2) {
    let bestDist = Infinity
    let bestS = 0
    let bestX = poly.x[0]
    let bestZ = poly.z[0]
    let bestY = poly.y[0]
    let bestTx = 0
    let bestTz = -1
    let foundAlong = false

    for (let i = 0; i < poly.length - 1; i++) {
      const ax = poly.x[i]
      const az = poly.z[i]
      const bx = poly.x[i + 1]
      const bz = poly.z[i + 1]
      const abx = bx - ax
      const abz = bz - az
      const len2 = abx * abx + abz * abz
      if (len2 < 1e-8) continue
      const len = Math.sqrt(len2)
      const segTx = abx / len
      const segTz = abz / len
      const segDot = segTx * fx + segTz * fz
      if (segDot < AGAINST_DOT) continue

      const rawT = ((px - ax) * abx + (pz - az) * abz) / len2
      const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT
      const qx = ax + abx * t
      const qz = az + abz * t
      const dist = Math.hypot(qx - px, qz - pz)
      if (!foundAlong || dist <= bestDist) {
        foundAlong = true
        bestDist = dist
        bestS = poly.cumS[i] + len * t
        bestX = qx
        bestZ = qz
        bestY = poly.y[i] + (poly.y[i + 1] - poly.y[i]) * t
        bestTx = segTx
        bestTz = segTz
      }
    }

    if (foundAlong) {
      const align = bestTx * fx + bestTz * fz
      const distWeight =
        bestDist <= ROUTE_FULL_DIST
          ? 1
          : bestDist >= ROUTE_FADE_DIST
            ? 0
            : (ROUTE_FADE_DIST - bestDist) / (ROUTE_FADE_DIST - ROUTE_FULL_DIST)
      const alignWeight = align >= 0.35 ? 1 : align <= 0 ? 0 : align / 0.35
      routeWeight = distWeight * alignWeight

      if (routeWeight > 0.001) {
        projS = bestS
        projY = bestY

        // Signed lateral offset from route centerline to ego truck along route right-normal.
        const ex0 = (bestX - px) * rx + (bestZ - pz) * rz
        const ez0 = (bestX - px) * fx + (bestZ - pz) * fz
        const etx0 = bestTx * rx + bestTz * rz
        const etz0 = bestTx * fx + bestTz * fz
        const etLen0 = Math.hypot(etx0, etz0) || 1
        const rnx0 = etz0 / etLen0
        const rnz0 = -etx0 / etLen0
        const egoAnchor = -ex0 * rnx0 - ez0 * rnz0
        const laneSnap =
          worldAligned &&
          typeof laneCenterInEgoRight === 'number' &&
          Number.isFinite(laneCenterInEgoRight) &&
          Math.abs(laneCenterInEgoRight) <= 1.25
            ? laneCenterInEgoRight
            : 0
        const rawLaneAnchor = clamp(egoAnchor + laneSnap, -MAX_LANE_ANCHOR, MAX_LANE_ANCHOR)

        if (!est.hasLaneAnchor || snapSmoothing || Math.abs(rawLaneAnchor - est.smoothLaneAnchor) > 4.0) {
          est.smoothLaneAnchor = rawLaneAnchor
          est.hasLaneAnchor = true
        } else if (!paused) {
          const alphaAnchor = 1 - Math.exp(-Math.max(0.001, dt) / 0.28)
          est.smoothLaneAnchor += (rawLaneAnchor - est.smoothLaneAnchor) * alphaAnchor
        }
        laneAnchor = est.smoothLaneAnchor
      }
    }
  }

  const count = SPINE_S.length
  const maxSpineS = SPINE_S[count - 1]
  const kappa = est.smoothCurvature
  const sinPitch = Math.sin(est.smoothPitch)
  spine.length = count
  spine.routeWeight = routeWeight
  spine.curvature = kappa
  spine.sinPitch = sinPitch
  spine.maxVisibleS = maxSpineS
  spine.routeEndS =
    routeWeight > 0.001 && poly
      ? poly.reachesRouteEnd
        ? Math.max(0, poly.cumS[poly.length - 1] - projS)
        : Infinity
      : 0

  // In world-aligned mode (real vector tiles), keep ego-lane anchoring along straight/curved approach roads
  // right up to the actual bend onset, then ease smoothly through the turn/ramp into the post-turn world path.
  if (worldAligned && routeWeight > 0.001 && poly) {
    findWorldConvergenceInto(poly, projS, maxSpineS, navTurn, navDistanceToTurn)
  } else {
    convergeTmp.s = Infinity
    convergeTmp.isShallowExit = false
  }
  const worldConvergeS = convergeTmp.s
  const leadM = convergeTmp.isShallowExit ? WORLD_EXIT_LEAD_M : WORLD_TURN_LEAD_M
  const throughM = convergeTmp.isShallowExit ? WORLD_EXIT_THROUGH_M : WORLD_TURN_THROUGH_M
  const worldTransStart = Number.isFinite(worldConvergeS) ? Math.max(0, worldConvergeS - leadM) : Infinity
  const worldTransEnd = Number.isFinite(worldConvergeS)
    ? Math.max(worldTransStart + 8, worldConvergeS + throughM)
    : Infinity

  for (let k = 0; k < count; k++) {
    const s = SPINE_S[k]
    spine.s[k] = s

    let cx = 0
    let cy = 0
    let cz = s

    if (routeWeight < 0.999) {
      evalFallbackArc(s, kappa, sinPitch, arcTmp)
      cx = arcTmp.cx
      cy = arcTmp.cy
      cz = arcTmp.cz
    }

    if (routeWeight > 0.001 && poly) {
      sampleWorldPolylineInto(poly, projS + s)
      const dx = polyTmp.wx - px
      const dz = polyTmp.wz - pz
      const ex = dx * rx + dz * rz
      const ez = dx * fx + dz * fz
      const etx = polyTmp.wtx * rx + polyTmp.wtz * rz
      const etz = polyTmp.wtx * fx + polyTmp.wtz * fz
      const etLen = Math.hypot(etx, etz) || 1
      const rnx = etz / etLen
      const rnz = -etx / etLen

      let anchorScale = 1
      if (worldAligned) {
        if (Math.abs(laneAnchor) > MAX_WORLD_LANE_ANCHOR) {
          anchorScale = 0
        } else if (Number.isFinite(worldConvergeS)) {
          if (s >= worldTransEnd) {
            anchorScale = 0
          } else if (s > worldTransStart) {
            const u = 1 - (s - worldTransStart) / (worldTransEnd - worldTransStart)
            anchorScale = u * u * (3 - 2 * u)
          }
        }
      }

      const cxR = ex + laneAnchor * anchorScale * rnx
      const czR = ez + laneAnchor * anchorScale * rnz
      const cyR = scaleElevation(polyTmp.wy - projY)

      if (routeWeight >= 0.999) {
        cx = cxR
        cy = cyR
        cz = czR
      } else {
        const wF = 1 - routeWeight
        cx = cx * wF + cxR * routeWeight
        cy = cy * wF + cyR * routeWeight
        cz = cz * wF + czR * routeWeight
      }
    }

    spine.cx[k] = cx
    spine.cy[k] = cy
    spine.cz[k] = cz
  }

  // Compute smooth unit tangents and right-normals via central differences across the final spine.
  for (let k = 0; k < count; k++) {
    const i0 = k > 0 ? k - 1 : 0
    const i1 = k + 1 < count ? k + 1 : count - 1
    const dx = spine.cx[i1] - spine.cx[i0]
    const dz = spine.cz[i1] - spine.cz[i0]
    const len = Math.hypot(dx, dz)
    const tx = len > 1e-6 ? dx / len : 0
    const tz = len > 1e-6 ? dz / len : 1
    spine.tx[k] = tx
    spine.tz[k] = tz
    spine.nx[k] = tz
    spine.nz[k] = -tx
  }
}

/**
 * Samples the 3D ego position and curve-normal at arc-length `s` with perpendicular lateral offset `lateralOffset`.
 */
export function sampleRoadSpineInto(spine: RoadSpine, s: number, lateralOffset: number, out: SpineSample): boolean {
  const n = spine.length
  if (n < 2) return false

  let lo = 0
  let t = 0
  if (s <= spine.s[0]) {
    lo = 0
    t = (s - spine.s[0]) / (spine.s[1] - spine.s[0])
  } else if (s >= spine.s[n - 1]) {
    lo = n - 2
    t = (s - spine.s[n - 2]) / (spine.s[n - 1] - spine.s[n - 2])
  } else {
    let hi = n - 2
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (spine.s[mid] <= s) lo = mid
      else hi = mid - 1
    }
    const span = spine.s[lo + 1] - spine.s[lo]
    t = span > 1e-6 ? (s - spine.s[lo]) / span : 0
  }

  const cx = spine.cx[lo] + (spine.cx[lo + 1] - spine.cx[lo]) * t
  const cy = spine.cy[lo] + (spine.cy[lo + 1] - spine.cy[lo]) * t
  const cz = spine.cz[lo] + (spine.cz[lo + 1] - spine.cz[lo]) * t

  const tClamp = clamp(t, 0, 1)
  const rawTx = spine.tx[lo] + (spine.tx[lo + 1] - spine.tx[lo]) * tClamp
  const rawTz = spine.tz[lo] + (spine.tz[lo + 1] - spine.tz[lo]) * tClamp
  const tLen = Math.hypot(rawTx, rawTz) || 1
  const tx = rawTx / tLen
  const tz = rawTz / tLen
  const nx = tz
  const nz = -tx

  out.right = cx + nx * lateralOffset
  out.up = cy
  out.forward = cz + nz * lateralOffset
  out.nx = nx
  out.nz = nz
  out.yaw = Math.atan2(-tx, tz)
  return true
}

/**
 * Projects an ego-space 2D point `(right, forward)` onto the closest point of `spine`.
 * Returns arc-length `s`, signed lateral distance `lateral` (positive = right of centerline),
 * road elevation `up`, and local `tangentYaw` (left positive).
 */
export function projectOntoRoadSpineInto(
  spine: RoadSpine,
  right: number,
  forward: number,
  out: SpineProjection,
): boolean {
  const n = spine.length
  if (n < 2) return false

  let bestDist2 = Infinity
  let bestS = 0
  let bestLat = right
  let bestUp = 0
  let bestYaw = 0

  for (let i = 0; i < n - 1; i++) {
    const ax = spine.cx[i]
    const az = spine.cz[i]
    const bx = spine.cx[i + 1]
    const bz = spine.cz[i + 1]
    const abx = bx - ax
    const abz = bz - az
    const len2 = abx * abx + abz * abz
    if (len2 < 1e-8) continue
    const rawT = ((right - ax) * abx + (forward - az) * abz) / len2
    const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT
    const qx = ax + abx * t
    const qz = az + abz * t
    const dx = right - qx
    const dz = forward - qz
    const d2 = dx * dx + dz * dz
    if (d2 < bestDist2) {
      bestDist2 = d2
      const len = Math.sqrt(len2)
      const tx = abx / len
      const tz = abz / len
      const nx = tz
      const nz = -tx
      bestS = spine.s[i] + (spine.s[i + 1] - spine.s[i]) * t
      bestLat = dx * nx + dz * nz
      bestUp = spine.cy[i] + (spine.cy[i + 1] - spine.cy[i]) * t
      bestYaw = Math.atan2(-tx, tz)
    }
  }

  if (!Number.isFinite(bestDist2)) return false
  out.s = bestS
  out.lateral = bestLat
  out.up = bestUp
  out.tangentYaw = bestYaw
  return true
}

/**
 * Evaluates a smooth 2D ground elevation field at ego-local `forward` distance (metres)
 * so real-tile road surfaces share the exact same vertical hill relief as `roadSpine` and vehicles.
 */
export function sampleGroundUp(spine: RoadSpine, forward: number): number {
  const n = spine.length
  if (n < 2) return 0
  if (spine.routeWeight > 0.05) {
    // Interpolate spine elevation along forward station when near forward progression,
    // softly capped so perpendicular cross-roads never distort vertically.
    if (forward <= spine.s[0]) return spine.cy[0]
    if (forward >= spine.s[n - 1]) return spine.cy[n - 1]
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >>> 1
      if (spine.s[mid] <= forward) lo = mid
      else hi = mid
    }
    const span = spine.s[hi] - spine.s[lo]
    const t = span > 1e-6 ? (forward - spine.s[lo]) / span : 0
    return spine.cy[lo] + (spine.cy[hi] - spine.cy[lo]) * t
  }
  return scaleElevation(forward * spine.sinPitch)
}

export interface SharpTurnHint {
  /** Forward distance (metres) to the intersection center. */
  forward: number
  /** Turn direction: `-1` = left turn, `+1` = right turn. */
  dirSign: -1 | 1
}

/**
 * Detects a sharp (~>= 48 deg) upcoming intersection turn along `spine` within `[6 m, 110 m]`
 * so procedural fallback mode (when map tiles are unavailable) renders a proper T/crossroad instead
 * of bending the entire corridor into an isolated 90-degree ramp.
 */
export function detectSharpRouteTurn(spine: RoadSpine): SharpTurnHint | null {
  if (spine.routeWeight < 0.5 || spine.length < 12) return null
  const n = spine.length
  // Find station near s = 0
  let i0 = 0
  while (i0 < n - 1 && spine.s[i0] < 0) i0++
  const t0x = spine.tx[i0]
  const t0z = spine.tz[i0]

  for (let k = i0 + 1; k < n; k++) {
    const sk = spine.s[k]
    if (sk > 115) break
    if (sk < 6) continue
    const tx = spine.tx[k]
    const tz = spine.tz[k]
    const dot = t0x * tx + t0z * tz
    // cos(48 deg) ≈ 0.669
    if (dot < 0.67) {
      // Cross product in ego (right, forward): t0z*tx - t0x*tz > 0 => turning right (+1), < 0 => turning left (-1)
      const cross = t0z * tx - t0x * tz
      const dirSign: -1 | 1 = cross >= 0 ? 1 : -1
      // Estimate intersection center slightly ahead of where the turn begins
      const turnForward = Math.max(8, spine.cz[k])
      return { forward: turnForward, dirSign }
    }
  }
  return null
}
