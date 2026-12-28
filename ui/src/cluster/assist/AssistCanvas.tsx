import { memo, useEffect, useRef } from 'react'
import {
  TRAFFIC_KIND_BUS,
  TRAFFIC_KIND_CAR,
  TRAFFIC_KIND_PARKED_CAR,
  TRAFFIC_KIND_PARKED_TRUCK,
  TRAFFIC_KIND_TRAILER,
  TRAFFIC_KIND_TRUCK,
  TRAFFIC_KIND_VAN,
  isInHost,
} from '../../shared/host'
import { resolveEffectiveAccent } from '../clusterMeta'
import {
  type AssistVisualAlert,
  type ClusterState,
  assistLiveRef,
  isZhLang,
  setAssistVisualAlert,
} from '../state/clusterStore'
import {
  type AssistAnalysis,
  type AssistVehicle,
  CAM_BACK,
  CAM_HEIGHT,
  CAM_PITCH,
  type FcwLevel,
  type ProjectedPoint,
  analyzeAssistScene,
  computeFcwLevel,
  computeHorizonY,
  evaluateLdw,
  evaluateRedLightBrakeHint,
  projectEgoInto,
  resetDynamicCamera,
  reverseTrajectory,
  setDynamicCamera,
  shouldShowNavRibbon,
  targetDynamicCameraForSpeed,
} from './assistLogic'
import {
  type AssistDriveCorridor,
  AssistMapTileCache,
  type AssistDemoKind,
  type AssistMarkingSegments,
  type AssistSurfacePolygon,
  buildSyntheticJunctionSnapshot,
} from './assistMapTiles'
import {
  MAX_SPINE_SAMPLES,
  type RoadSpine,
  type SpineSample,
  buildRoadSpineInto,
  createLocalRouteCache,
  createRoadMotionEstimator,
  createRoadSpine,
  detectSharpRouteTurn,
  sampleGroundUp,
  sampleRoadSpineInto,
} from './roadSpine'

interface Props {
  state: ClusterState
  preview?: boolean
}

interface SmoothedVeh {
  right: number
  forward: number
  relYaw: number
  lastSeen: number
}

interface PrismPalette {
  roof: string
  side: string
  rear: string
  front: string
  edge?: string
}

interface VehicleDrawPal {
  body: PrismPalette
  bodyUpper: PrismPalette
  cabin: PrismPalette
}

const TWO_PI = Math.PI * 2
const NORMAL_FRAME_MS = 15.5 // ~60fps cap (avoids 120-240Hz overdraw while keeping 60Hz vsync smooth)
const LITE_FRAME_MS = 32.0 // ~30fps cap in Lite mode

// Hoisted static palettes (zero per-frame object allocations)
const BLIND_BODY_PAL: PrismPalette = {
  roof: '#ff6961',
  side: '#c8342d',
  rear: '#9f231e',
  front: '#b32d27',
  edge: 'rgba(255,255,255,0.18)',
}
const BLIND_BODY_UPPER_PAL: PrismPalette = { ...BLIND_BODY_PAL, rear: BLIND_BODY_PAL.side }
const BLIND_CABIN_PAL: PrismPalette = {
  roof: '#ff857d',
  side: '#1a202c',
  rear: '#141923',
  front: '#1e2533',
  edge: 'rgba(255,255,255,0.08)',
}

const LEAD_BODY_PAL: PrismPalette = {
  roof: '#5CAEFF',
  side: '#2B6EC7',
  rear: '#1E55A0',
  front: '#2560B3',
  edge: 'rgba(195,228,255,0.28)',
}
const LEAD_BODY_UPPER_PAL: PrismPalette = { ...LEAD_BODY_PAL, rear: LEAD_BODY_PAL.side }
const LEAD_CABIN_PAL: PrismPalette = {
  roof: '#7DC0FF',
  side: '#172338',
  rear: '#131D2E',
  front: '#1C2B45',
  edge: 'rgba(180,220,255,0.14)',
}

const LEAD_WARN_BODY_PAL: PrismPalette = {
  roof: '#FFB84D',
  side: '#D97B12',
  rear: '#AD5D09',
  front: '#C46C0E',
  edge: 'rgba(255,224,170,0.3)',
}
const LEAD_WARN_BODY_UPPER_PAL: PrismPalette = { ...LEAD_WARN_BODY_PAL, rear: LEAD_WARN_BODY_PAL.side }

const PARKED_BODY_PAL: PrismPalette = {
  roof: '#525C6D',
  side: '#313846',
  rear: '#252B36',
  front: '#2B323F',
  edge: 'rgba(255,255,255,0.07)',
}
const PARKED_BODY_UPPER_PAL: PrismPalette = { ...PARKED_BODY_PAL, rear: PARKED_BODY_PAL.side }
const PARKED_CABIN_PAL: PrismPalette = {
  roof: '#5A6475',
  side: '#171C26',
  rear: '#12161E',
  front: '#1A202B',
  edge: 'rgba(255,255,255,0.05)',
}

const NORMAL_BODY_PAL: PrismPalette = {
  roof: '#B6BFCE',
  side: '#636E80',
  rear: '#485161',
  front: '#556073',
  edge: 'rgba(255,255,255,0.16)',
}
const NORMAL_BODY_UPPER_PAL: PrismPalette = { ...NORMAL_BODY_PAL, rear: NORMAL_BODY_PAL.side }
const NORMAL_CABIN_PAL: PrismPalette = {
  roof: '#C6CEDB',
  side: '#1c2330',
  rear: '#161b26',
  front: '#222a3a',
  edge: 'rgba(255,255,255,0.1)',
}

const EGO_BODY_PAL: PrismPalette = {
  roof: '#C8D0DC',
  side: '#6F798B',
  rear: '#515B6C',
  front: '#606A7C',
  edge: 'rgba(255, 255, 255, 0.2)',
}
const EGO_BODY_UPPER_PAL: PrismPalette = { ...EGO_BODY_PAL, rear: EGO_BODY_PAL.side }
const EGO_CABIN_PAL: PrismPalette = {
  roof: '#D8DFE9',
  side: '#19202d',
  rear: '#141a25',
  front: '#202838',
  edge: 'rgba(255, 255, 255, 0.14)',
}
const EGO_TRAILER_PAL: PrismPalette = {
  roof: '#D5DCE6',
  side: '#7B8596',
  rear: '#576172',
  front: '#697385',
  edge: 'rgba(255, 255, 255, 0.22)',
}

const PAL_BLIND: VehicleDrawPal = { body: BLIND_BODY_PAL, bodyUpper: BLIND_BODY_UPPER_PAL, cabin: BLIND_CABIN_PAL }
const PAL_LEAD: VehicleDrawPal = { body: LEAD_BODY_PAL, bodyUpper: LEAD_BODY_UPPER_PAL, cabin: LEAD_CABIN_PAL }
const PAL_LEAD_WARN: VehicleDrawPal = {
  body: LEAD_WARN_BODY_PAL,
  bodyUpper: LEAD_WARN_BODY_UPPER_PAL,
  cabin: NORMAL_CABIN_PAL,
}
const PAL_PARKED: VehicleDrawPal = { body: PARKED_BODY_PAL, bodyUpper: PARKED_BODY_UPPER_PAL, cabin: PARKED_CABIN_PAL }
const PAL_NORMAL: VehicleDrawPal = { body: NORMAL_BODY_PAL, bodyUpper: NORMAL_BODY_UPPER_PAL, cabin: NORMAL_CABIN_PAL }
const PAL_EGO: VehicleDrawPal = { body: EGO_BODY_PAL, bodyUpper: EGO_BODY_UPPER_PAL, cabin: EGO_CABIN_PAL }
const PAL_EGO_TRAILER: VehicleDrawPal = { body: EGO_TRAILER_PAL, bodyUpper: EGO_TRAILER_PAL, cabin: EGO_CABIN_PAL }

// Preallocated module-level flat scratch buffers (zero GC per frame)
const pTmp0: ProjectedPoint = { x: 0, y: 0, scale: 0 }
const pTmp1: ProjectedPoint = { x: 0, y: 0, scale: 0 }
const pTmp2: ProjectedPoint = { x: 0, y: 0, scale: 0 }
const pTmp3: ProjectedPoint = { x: 0, y: 0, scale: 0 }

const prismWX = new Float64Array(4)
const prismWZ = new Float64Array(4)
const prismBX = new Float64Array(4)
const prismBY = new Float64Array(4)
const prismTX = new Float64Array(4)
const prismTY = new Float64Array(4)
const prismSX = new Float64Array(4)
const prismSY = new Float64Array(4)

const FACE_I = [0, 1, 2, 3] as const
const FACE_J = [1, 2, 3, 0] as const
const FACE_NX = [0, 1, 0, -1] as const
const FACE_NZ = [-1, 0, 1, 0] as const
const visFaceIdx = new Int32Array(4)
const visFaceDist = new Float64Array(4)

// Preallocated ribbon strip buffers (max MAX_SPINE_SAMPLES points each side)
const stripLX = new Float64Array(MAX_SPINE_SAMPLES)
const stripLY = new Float64Array(MAX_SPINE_SAMPLES)
const stripRX = new Float64Array(MAX_SPINE_SAMPLES)
const stripRY = new Float64Array(MAX_SPINE_SAMPLES)

const sTmp0: SpineSample = { right: 0, up: 0, forward: 0, nx: 1, nz: 0, yaw: 0 }
const sTmp1: SpineSample = { right: 0, up: 0, forward: 0, nx: 1, nz: 0, yaw: 0 }
const sTmp2: SpineSample = { right: 0, up: 0, forward: 0, nx: 1, nz: 0, yaw: 0 }

// Reusable mutable palette for faded roadside buildings
const bldgPal: PrismPalette = { roof: '', side: '', rear: '', front: '' }

// Preallocated zero-GC frustum clipping & batched edge/marking scratch buffers
// Dynamically grows up to MAX_CLIP_CAP so giant unioned motorway interchanges never drop silently.
const MAX_CLIP_CAP = 32768
let clipCap = 4096
let clipAX = new Float64Array(clipCap)
let clipAZ = new Float64Array(clipCap)
let clipAF = new Uint8Array(clipCap)
let clipBX = new Float64Array(clipCap)
let clipBZ = new Float64Array(clipCap)
let clipBF = new Uint8Array(clipCap)
let projSX = new Float64Array(clipCap)
let projSY = new Float64Array(clipCap)
let projSF = new Uint8Array(clipCap)

function ensureClipCapacity(needed: number): boolean {
  if (needed <= clipCap) return true
  if (needed > MAX_CLIP_CAP) return false
  let next = clipCap
  while (next < needed && next < MAX_CLIP_CAP) next *= 2
  clipCap = Math.min(next, MAX_CLIP_CAP)
  clipAX = new Float64Array(clipCap)
  clipAZ = new Float64Array(clipCap)
  clipAF = new Uint8Array(clipCap)
  clipBX = new Float64Array(clipCap)
  clipBZ = new Float64Array(clipCap)
  clipBF = new Uint8Array(clipCap)
  projSX = new Float64Array(clipCap)
  projSY = new Float64Array(clipCap)
  projSF = new Uint8Array(clipCap)
  return true
}

const EDGE_TIER_CAP = 4096 // max segments per tier (4 floats each)
const edgeTierBuf = [
  new Float64Array(EDGE_TIER_CAP * 4), // 0: near (< 45 m)
  new Float64Array(EDGE_TIER_CAP * 4), // 1: mid (45..105 m)
  new Float64Array(EDGE_TIER_CAP * 4), // 2: far (> 105 m)
] as const
const edgeTierLen = new Int32Array(3)

const MARK_TIER_CAP = 4096
const markTierBuf = [
  new Float64Array(MARK_TIER_CAP * 4),
  new Float64Array(MARK_TIER_CAP * 4),
  new Float64Array(MARK_TIER_CAP * 4),
] as const
const markTierLen = new Int32Array(3)

const segClipTmp = { r0: 0, f0: 0, r1: 0, f1: 0 }
const leadBadgeTmp = { active: false, x: 0, y: 0, distS: 0 }

const NEAR_FORWARD_CLIP = -18.0
const FAR_FORWARD_CLIP = 190.0
const WORLD_CULL_RADIUS_M = 215.0

function getDevAssistDemoKind(): AssistDemoKind | null {
  if (typeof window === 'undefined' || isInHost()) return null
  const val = new URLSearchParams(window.location.search).get('assistDemo')
  return val === 'tjunction' || val === 'crossroad' || val === 'roundabout' || val === 'ramp' ? val : null
}

/**
 * Clips a closed ego-space polygon `(srcX, srcZ, srcF)` of `n` vertices against a single
 * forward plane (`keepGreater ? z >= bound : z <= bound`). Preserves per-edge border flags and
 * marks newly created frustum-clip edges with `1` so no artificial white curb is stroked across them.
 */
function clipEgoPolygonPlane(
  srcX: Float64Array,
  srcZ: Float64Array,
  srcF: Uint8Array,
  n: number,
  bound: number,
  keepGreater: boolean,
  dstX: Float64Array,
  dstZ: Float64Array,
  dstF: Uint8Array,
): number {
  if (n < 3) return 0
  let out = 0
  const cap = dstX.length
  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0
    const ax = srcX[i]
    const az = srcZ[i]
    const bx = srcX[j]
    const bz = srcZ[j]
    const ef = srcF[i]
    const aIn = keepGreater ? az >= bound : az <= bound
    const bIn = keepGreater ? bz >= bound : bz <= bound

    if (aIn && bIn) {
      if (out < cap) {
        dstX[out] = ax
        dstZ[out] = az
        dstF[out] = ef
        out++
      }
    } else if (aIn && !bIn) {
      if (out < cap) {
        dstX[out] = ax
        dstZ[out] = az
        dstF[out] = ef
        out++
      }
      const denom = bz - az
      const t = Math.abs(denom) > 1e-9 ? (bound - az) / denom : 0
      if (out < cap) {
        dstX[out] = ax + (bx - ax) * t
        dstZ[out] = bound
        dstF[out] = 1
        out++
      }
    } else if (!aIn && bIn) {
      const denom = bz - az
      const t = Math.abs(denom) > 1e-9 ? (bound - az) / denom : 0
      if (out < cap) {
        dstX[out] = ax + (bx - ax) * t
        dstZ[out] = bound
        dstF[out] = ef
        out++
      }
    }
  }
  return out
}

/** Clips an ego-space segment `(r0, f0) -> (r1, f1)` to `forward in [nearF, farF]`. */
function clipEgoSegmentNearFar(r0: number, f0: number, r1: number, f1: number, nearF: number, farF: number): boolean {
  let aR = r0
  let aF = f0
  let bR = r1
  let bF = f1

  if (aF < nearF && bF < nearF) return false
  if (aF > farF && bF > farF) return false

  if (aF < nearF) {
    const t = (nearF - aF) / (bF - aF)
    aR = aR + (bR - aR) * t
    aF = nearF
  } else if (bF < nearF) {
    const t = (nearF - bF) / (aF - bF)
    bR = bR + (aR - bR) * t
    bF = nearF
  }

  if (aF > farF && bF > farF) return false
  if (aF > farF) {
    const t = (farF - aF) / (bF - aF)
    aR = aR + (bR - aR) * t
    aF = farF
  } else if (bF > farF) {
    const t = (farF - bF) / (aF - bF)
    bR = bR + (aR - bR) * t
    bF = farF
  }

  segClipTmp.r0 = aR
  segClipTmp.f0 = aF
  segClipTmp.r1 = bR
  segClipTmp.f1 = bF
  return true
}

function pushTierSeg(
  bufs: readonly Float64Array[],
  lens: Int32Array,
  cap: number,
  tier: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const count = lens[tier]
  if (count >= cap) return
  const b = bufs[tier]
  const off = count * 4
  b[off] = x0
  b[off + 1] = y0
  b[off + 2] = x1
  b[off + 3] = y1
  lens[tier] = count + 1
}

function flushTierStrokes(
  ctx: CanvasRenderingContext2D,
  bufs: readonly Float64Array[],
  lens: Int32Array,
  strokeStyle: CanvasGradient | string,
  nearW: number,
  midW: number,
  farW: number,
  clear = true,
) {
  const widths = [nearW, midW, farW]
  const alphas = [1.0, 0.88, 0.62]
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = strokeStyle
  for (let tier = 2; tier >= 0; tier--) {
    const count = lens[tier]
    if (count === 0) continue
    ctx.globalAlpha = alphas[tier]
    ctx.lineWidth = widths[tier]
    ctx.beginPath()
    const b = bufs[tier]
    for (let i = 0; i < count; i++) {
      const off = i * 4
      ctx.moveTo(b[off], b[off + 1])
      ctx.lineTo(b[off + 2], b[off + 3])
    }
    ctx.stroke()
    if (clear) lens[tier] = 0
  }
  ctx.globalAlpha = 1
}

/**
 * Infers procedural fallback lane counts when real map tiles are not loaded yet.
 * Prevents 2-lane urban/rural roads from rendering as 4 lanes.
 */
function inferFallbackLaneLayout(state: ClusterState): { leftLanes: number; rightLanes: number } {
  const navLanes = state.nav?.lanes
  if (navLanes && navLanes.length > 0) {
    if (navLanes.length === 1) return { leftLanes: 1, rightLanes: 0 }
    return { leftLanes: 2, rightLanes: 1 }
  }
  const limitMs = state.telemetry.navigationSpeedLimit || 0
  if (limitMs > 0 && limitMs <= 15.6) {
    return { leftLanes: 1, rightLanes: 0 }
  }
  return { leftLanes: 2, rightLanes: 1 }
}

// Lane depth bands along road arc-length (4 perspective buckets with smooth horizon fade)
const BAND_BOUNDS = [
  { minS: 112, maxS: 176, widthScale: 0.36, alpha: 0.46 },
  { minS: 58, maxS: 112, widthScale: 0.58, alpha: 0.8 },
  { minS: 18, maxS: 58, widthScale: 0.82, alpha: 0.95 },
  { minS: -14, maxS: 18, widthScale: 1.0, alpha: 1.0 },
] as const

interface GradientCache {
  ctx: CanvasRenderingContext2D
  w: number
  h: number
  accent: string
  farFadeY: number
  bgDay: CanvasGradient
  bgNight: CanvasGradient
  asphalt: CanvasGradient
  blindSpot: CanvasGradient
  navRibbon: CanvasGradient
  playerHeadlight: CanvasGradient | null
  laneEdge: CanvasGradient
  laneDashWhite: CanvasGradient
  laneYellowPrimary: CanvasGradient
  laneYellowSecondary: CanvasGradient
  horizonFeather: CanvasGradient
}

function makeVerticalFadeGradient(
  ctx: CanvasRenderingContext2D,
  topY: number,
  h: number,
  rgb: string,
  maxAlpha: number,
): CanvasGradient {
  const g = ctx.createLinearGradient(0, topY, 0, h * 0.96)
  g.addColorStop(0, `rgba(${rgb}, 0)`)
  g.addColorStop(0.16, `rgba(${rgb}, ${(maxAlpha * 0.48).toFixed(3)})`)
  g.addColorStop(0.5, `rgba(${rgb}, ${(maxAlpha * 0.9).toFixed(3)})`)
  g.addColorStop(1, `rgba(${rgb}, ${maxAlpha.toFixed(3)})`)
  return g
}

function buildGradientCache(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  accent: string,
  farFadeY: number,
): GradientCache {
  const horizonStop = Math.max(0.18, Math.min(0.4, computeHorizonY(w, h) / h))

  const bgDay = ctx.createLinearGradient(0, 0, 0, h)
  bgDay.addColorStop(0, '#000000')
  bgDay.addColorStop(horizonStop, '#020306')
  bgDay.addColorStop(Math.min(0.7, horizonStop + 0.2), '#06080d')
  bgDay.addColorStop(1, '#020305')

  const bgNight = ctx.createLinearGradient(0, 0, 0, h)
  bgNight.addColorStop(0, '#000000')
  bgNight.addColorStop(horizonStop, '#010204')
  bgNight.addColorStop(Math.min(0.7, horizonStop + 0.2), '#04060a')
  bgNight.addColorStop(1, '#010203')

  const asphalt = ctx.createLinearGradient(0, farFadeY, 0, h)
  asphalt.addColorStop(0, 'rgba(20, 24, 31, 0.0)')
  asphalt.addColorStop(0.22, 'rgba(24, 28, 36, 0.72)')
  asphalt.addColorStop(0.68, 'rgba(20, 24, 31, 0.95)')
  asphalt.addColorStop(1, 'rgba(15, 18, 24, 1)')

  const blindSpot = ctx.createLinearGradient(0, h * 0.48, 0, h)
  blindSpot.addColorStop(0, 'rgba(255, 69, 58, 0.04)')
  blindSpot.addColorStop(0.5, 'rgba(255, 69, 58, 0.26)')
  blindSpot.addColorStop(1, 'rgba(255, 69, 58, 0.16)')

  // Saturated full-lane navigation blue (reference-style CarPlay/ADAS lane fill)
  const navRibbon = ctx.createLinearGradient(0, farFadeY, 0, h)
  navRibbon.addColorStop(0, 'rgba(14, 108, 232, 0.0)')
  navRibbon.addColorStop(0.2, 'rgba(16, 114, 240, 0.42)')
  navRibbon.addColorStop(0.62, 'rgba(22, 116, 238, 0.62)')
  navRibbon.addColorStop(1, 'rgba(20, 104, 224, 0.72)')

  let playerHeadlight: CanvasGradient | null = null
  if (projectEgoInto(0, 0.65, 5.5, w, h, pTmp0) && projectEgoInto(-4.0, 0.06, 36, w, h, pTmp1)) {
    playerHeadlight = ctx.createLinearGradient(0, pTmp1.y, 0, pTmp0.y)
    playerHeadlight.addColorStop(0, 'rgba(255, 252, 235, 0.0)')
    playerHeadlight.addColorStop(1, 'rgba(255, 252, 235, 0.11)')
  }

  const horizonY = computeHorizonY(w, h)
  const horizonFeather = ctx.createLinearGradient(0, Math.max(0, horizonY - 26), 0, horizonY + 52)
  horizonFeather.addColorStop(0, 'rgba(0, 0, 0, 0.94)')
  horizonFeather.addColorStop(0.45, 'rgba(0, 0, 0, 0.45)')
  horizonFeather.addColorStop(1, 'rgba(0, 0, 0, 0)')

  return {
    ctx,
    w,
    h,
    accent,
    farFadeY,
    bgDay,
    bgNight,
    asphalt,
    blindSpot,
    navRibbon,
    playerHeadlight,
    laneEdge: makeVerticalFadeGradient(ctx, farFadeY, h, '248, 250, 255', 0.8),
    laneDashWhite: makeVerticalFadeGradient(ctx, farFadeY, h, '240, 244, 252', 0.74),
    laneYellowPrimary: makeVerticalFadeGradient(ctx, farFadeY, h, '255, 198, 22', 0.9),
    laneYellowSecondary: makeVerticalFadeGradient(ctx, farFadeY, h, '255, 198, 22', 0.84),
    horizonFeather,
  }
}

function drawQuad(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
) {
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.lineTo(x3, y3)
  ctx.closePath()
}

function fillRibbonStrip(ctx: CanvasRenderingContext2D, count: number) {
  if (count < 3) return
  ctx.beginPath()
  ctx.moveTo(stripLX[0], stripLY[0])
  for (let i = 1; i < count; i++) ctx.lineTo(stripLX[i], stripLY[i])
  for (let i = count - 1; i >= 0; i--) ctx.lineTo(stripRX[i], stripRY[i])
  ctx.closePath()
  ctx.fill()
}

/**
 * Zero-allocation back-face culled, depth-shaded 3D prism renderer.
 * Uses preallocated flat typed buffers so zero temporary objects/arrays are created per call.
 */
function drawSculptedPrism(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cz: number,
  yBottom: number,
  yTop: number,
  halfW: number,
  halfL: number,
  yaw: number,
  w: number,
  hh: number,
  palette: PrismPalette,
  castShadow = false,
  groundY = 0,
) {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)

  // Local corners: 0=(-hw,-hl), 1=(hw,-hl), 2=(hw,hl), 3=(-hw,hl)
  const hwCos = halfW * cos
  const hwSin = halfW * sin
  const hlSin = halfL * sin
  const hlCos = halfL * cos

  prismWX[0] = cx - hwCos + hlSin
  prismWZ[0] = cz - hwSin - hlCos
  prismWX[1] = cx + hwCos + hlSin
  prismWZ[1] = cz + hwSin - hlCos
  prismWX[2] = cx + hwCos - hlSin
  prismWZ[2] = cz + hwSin + hlCos
  prismWX[3] = cx - hwCos - hlSin
  prismWZ[3] = cz - hwSin + hlCos

  for (let i = 0; i < 4; i++) {
    const wx = prismWX[i]
    const wz = prismWZ[i]
    if (!projectEgoInto(wx, yBottom, wz, w, hh, pTmp0)) return
    prismBX[i] = pTmp0.x
    prismBY[i] = pTmp0.y
    if (!projectEgoInto(wx, yTop, wz, w, hh, pTmp0)) return
    prismTX[i] = pTmp0.x
    prismTY[i] = pTmp0.y
  }

  // Soft ground ambient-occlusion contact shadow
  if (castShadow) {
    const shwCos = hwCos * 1.12
    const shwSin = hwSin * 1.12
    const shlSin = hlSin * 1.06
    const shlCos = hlCos * 1.06
    const sy = groundY + 0.02
    if (
      projectEgoInto(cx - shwCos + shlSin, sy, cz - shwSin - shlCos, w, hh, pTmp0) &&
      projectEgoInto(cx + shwCos + shlSin, sy, cz + shwSin - shlCos, w, hh, pTmp1) &&
      projectEgoInto(cx + shwCos - shlSin, sy, cz + shwSin + shlCos, w, hh, pTmp2) &&
      projectEgoInto(cx - shwCos - shlSin, sy, cz - shwSin + shlCos, w, hh, pTmp3)
    ) {
      prismSX[0] = pTmp0.x
      prismSY[0] = pTmp0.y
      prismSX[1] = pTmp1.x
      prismSY[1] = pTmp1.y
      prismSX[2] = pTmp2.x
      prismSY[2] = pTmp2.y
      prismSX[3] = pTmp3.x
      prismSY[3] = pTmp3.y
      ctx.fillStyle = 'rgba(0, 0, 0, 0.62)'
      drawQuad(ctx, prismSX[0], prismSY[0], prismSX[1], prismSY[1], prismSX[2], prismSY[2], prismSX[3], prismSY[3])
      ctx.fill()
    }
  }

  // Cull back-facing vertical faces against camera (0, -CAM_BACK)
  let visCount = 0
  for (let f = 0; f < 4; f++) {
    const i = FACE_I[f]
    const j = FACE_J[f]
    const mx = (prismWX[i] + prismWX[j]) * 0.5
    const mz = (prismWZ[i] + prismWZ[j]) * 0.5
    const nx = FACE_NX[f]
    const nz = FACE_NZ[f]
    const rnx = nx * cos - nz * sin
    const rnz = nx * sin + nz * cos
    const toCamX = -mx
    const toCamZ = -CAM_BACK - mz
    if (rnx * toCamX + rnz * toCamZ > 0) {
      visFaceIdx[visCount] = f
      visFaceDist[visCount] = toCamX * toCamX + toCamZ * toCamZ
      visCount++
    }
  }

  // Insertion sort descending by distance (at most 2-4 faces)
  for (let a = 1; a < visCount; a++) {
    const keyIdx = visFaceIdx[a]
    const keyDist = visFaceDist[a]
    let b = a - 1
    while (b >= 0 && visFaceDist[b] < keyDist) {
      visFaceIdx[b + 1] = visFaceIdx[b]
      visFaceDist[b + 1] = visFaceDist[b]
      b--
    }
    visFaceIdx[b + 1] = keyIdx
    visFaceDist[b + 1] = keyDist
  }

  const edge = palette.edge
  if (edge) {
    ctx.strokeStyle = edge
    ctx.lineWidth = 0.85
  }

  for (let k = 0; k < visCount; k++) {
    const f = visFaceIdx[k]
    const i = FACE_I[f]
    const j = FACE_J[f]
    ctx.fillStyle = f === 0 ? palette.rear : f === 2 ? palette.front : palette.side
    drawQuad(ctx, prismBX[i], prismBY[i], prismBX[j], prismBY[j], prismTX[j], prismTY[j], prismTX[i], prismTY[i])
    ctx.fill()
    if (edge) ctx.stroke()
  }

  // Sculpted roof (always visible from elevated chase camera)
  ctx.fillStyle = palette.roof
  drawQuad(ctx, prismTX[0], prismTY[0], prismTX[1], prismTY[1], prismTX[2], prismTY[2], prismTX[3], prismTY[3])
  ctx.fill()
  if (edge) ctx.stroke()
}

/** Draws a slim rear LED light bar across the tail of a vehicle using a wide translucent halo stroke instead of shadowBlur. */
function drawRearLightBar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cz: number,
  halfW: number,
  halfL: number,
  y: number,
  yaw: number,
  w: number,
  hh: number,
  color: string,
  braking: boolean,
) {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const tailX = cx + halfL * sin
  const tailZ = cz - halfL * cos

  const lx1 = -halfW * 0.86
  const lx2 = -halfW * 0.44
  const rx1 = halfW * 0.44
  const rx2 = halfW * 0.86

  if (
    !projectEgoInto(tailX + lx1 * cos, y, tailZ + lx1 * sin, w, hh, pTmp0) ||
    !projectEgoInto(tailX + lx2 * cos, y, tailZ + lx2 * sin, w, hh, pTmp1) ||
    !projectEgoInto(tailX + rx1 * cos, y, tailZ + rx1 * sin, w, hh, pTmp2) ||
    !projectEgoInto(tailX + rx2 * cos, y, tailZ + rx2 * sin, w, hh, pTmp3)
  ) {
    return
  }

  const baseW = Math.max(2, pTmp0.scale * 0.14)
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(pTmp0.x, pTmp0.y)
  ctx.lineTo(pTmp1.x, pTmp1.y)
  ctx.moveTo(pTmp2.x, pTmp2.y)
  ctx.lineTo(pTmp3.x, pTmp3.y)

  if (braking) {
    ctx.strokeStyle = 'rgba(255, 69, 58, 0.28)'
    ctx.lineWidth = baseW + 8
    ctx.stroke()
  }
  ctx.strokeStyle = color
  ctx.lineWidth = baseW
  ctx.stroke()
}

/** Draws animated amber 3D turn-signal lamps (rear corners + subtle road bounce) without shadowBlur overhead. */
function drawTurnSignalLights(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cz: number,
  halfW: number,
  halfL: number,
  y: number,
  baseY: number,
  yaw: number,
  w: number,
  hh: number,
  leftOn: boolean,
  rightOn: boolean,
) {
  if (!leftOn && !rightOn) return
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const tailX = cx + halfL * sin
  const tailZ = cz - halfL * cos

  const drawCorner = (sideSign: -1 | 1) => {
    const ox = sideSign * halfW * 0.92
    if (!projectEgoInto(tailX + ox * cos, y, tailZ + ox * sin, w, hh, pTmp0)) return
    const r = Math.max(2.2, pTmp0.scale * 0.14)
    ctx.fillStyle = 'rgba(255, 168, 18, 0.28)'
    ctx.beginPath()
    ctx.arc(pTmp0.x, pTmp0.y, r * 2.7, 0, TWO_PI)
    ctx.fill()
    ctx.fillStyle = '#FFB32C'
    ctx.beginPath()
    ctx.arc(pTmp0.x, pTmp0.y, r, 0, TWO_PI)
    ctx.fill()
    if (
      projectEgoInto(
        tailX + sideSign * (halfW + 0.45) * cos,
        baseY + 0.04,
        tailZ + sideSign * (halfW + 0.45) * sin,
        w,
        hh,
        pTmp1,
      )
    ) {
      ctx.fillStyle = 'rgba(255, 165, 20, 0.14)'
      ctx.beginPath()
      ctx.ellipse(pTmp1.x, pTmp1.y, r * 3.4, r * 1.4, 0, 0, TWO_PI)
      ctx.fill()
    }
  }
  if (leftOn) drawCorner(-1)
  if (rightOn) drawCorner(1)
}

function drawVehicleModel(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cz: number,
  width: number,
  length: number,
  height: number,
  yaw: number,
  kind: number,
  w: number,
  hh: number,
  pal: VehicleDrawPal,
  braking: boolean,
  isLead: boolean,
  isPlayer: boolean,
  accent: string,
  baseY = 0,
  leftBlinkerOn = false,
  rightBlinkerOn = false,
  parked = false,
  fcwLevel: FcwLevel = 'none',
  wetRoad = false,
) {
  const hw = width * 0.48
  const hl = length * 0.48
  const isCar = kind === TRAFFIC_KIND_CAR || kind === TRAFFIC_KIND_PARKED_CAR
  const isVanOrBus = kind === TRAFFIC_KIND_VAN || kind === TRAFFIC_KIND_BUS
  const isTruckCab = kind === TRAFFIC_KIND_TRUCK || kind === TRAFFIC_KIND_PARKED_TRUCK
  const lightY = isCar
    ? baseY + height * 0.44
    : isVanOrBus
      ? baseY + height * 0.3
      : baseY + (isTruckCab ? height * 0.22 : 0.72)

  // Soft wet-road taillight reflection smudge underneath active vehicles in rain
  if (
    wetRoad &&
    !parked &&
    projectEgoInto(cx + (hl + 0.6) * Math.sin(yaw), baseY + 0.02, cz - (hl + 0.6) * Math.cos(yaw), w, hh, pTmp0)
  ) {
    const rw = Math.max(4, hw * pTmp0.scale * 1.1)
    const rh = Math.max(2, pTmp0.scale * 0.42)
    ctx.fillStyle = braking ? 'rgba(255, 69, 58, 0.24)' : 'rgba(255, 82, 70, 0.11)'
    ctx.beginPath()
    ctx.ellipse(pTmp0.x, pTmp0.y + rh * 0.6, rw, rh, 0, 0, TWO_PI)
    ctx.fill()
  }

  if (isCar) {
    // Car / Sedan: lower body + stepped dark-glass greenhouse cabin
    drawSculptedPrism(ctx, cx, cz, baseY + 0.16, baseY + height * 0.56, hw, hl, yaw, w, hh, pal.body, true, baseY)
    drawSculptedPrism(
      ctx,
      cx,
      cz - length * 0.04 * Math.cos(yaw),
      baseY + height * 0.54,
      baseY + height,
      hw * 0.82,
      hl * 0.54,
      yaw,
      w,
      hh,
      pal.cabin,
      false,
      baseY,
    )
    if (!parked) {
      drawRearLightBar(
        ctx,
        cx,
        cz,
        hw,
        hl,
        lightY,
        yaw,
        w,
        hh,
        braking ? '#FF453A' : 'rgba(255, 69, 58, 0.42)',
        braking,
      )
    }
  } else if (isVanOrBus) {
    // Bus / Van: clean tall monolith + panoramic dark glass belt
    drawSculptedPrism(ctx, cx, cz, baseY + 0.22, baseY + height * 0.46, hw, hl, yaw, w, hh, pal.body, true, baseY)
    drawSculptedPrism(
      ctx,
      cx,
      cz,
      baseY + height * 0.45,
      baseY + height * 0.84,
      hw * 0.97,
      hl * 0.96,
      yaw,
      w,
      hh,
      pal.cabin,
      false,
      baseY,
    )
    drawSculptedPrism(
      ctx,
      cx,
      cz,
      baseY + height * 0.83,
      baseY + height,
      hw * 0.96,
      hl * 0.95,
      yaw,
      w,
      hh,
      pal.body,
      false,
      baseY,
    )
    if (!parked) {
      drawRearLightBar(
        ctx,
        cx,
        cz,
        hw,
        hl,
        lightY,
        yaw,
        w,
        hh,
        braking ? '#FF453A' : 'rgba(255, 69, 58, 0.38)',
        braking,
      )
    }
  } else {
    // Semi Tractor / Trailer: sculpted lower chassis + dark glass belt on cab + subtle upper roof deflector
    if (isTruckCab) {
      drawSculptedPrism(ctx, cx, cz, baseY + 0.24, baseY + height * 0.56, hw, hl, yaw, w, hh, pal.body, true, baseY)
      drawSculptedPrism(
        ctx,
        cx,
        cz + length * 0.06 * Math.cos(yaw),
        baseY + height * 0.54,
        baseY + height * 0.78,
        hw * 0.94,
        hl * 0.86,
        yaw,
        w,
        hh,
        pal.cabin,
        false,
        baseY,
      )
      drawSculptedPrism(
        ctx,
        cx,
        cz + length * 0.02 * Math.cos(yaw),
        baseY + height * 0.76,
        baseY + height,
        hw * 0.92,
        hl * 0.82,
        yaw,
        w,
        hh,
        pal.bodyUpper,
        false,
        baseY,
      )
    } else {
      // Trailer (`TRAFFIC_KIND_TRAILER` / `TRAFFIC_KIND_PARKED_TRAILER`)
      drawSculptedPrism(ctx, cx, cz, baseY + 0.34, baseY + height, hw, hl, yaw, w, hh, pal.body, true, baseY)
    }
    if (!parked) {
      drawRearLightBar(
        ctx,
        cx,
        cz,
        hw,
        hl,
        lightY,
        yaw,
        w,
        hh,
        braking ? '#FF453A' : isPlayer ? 'rgba(255, 69, 58, 0.72)' : 'rgba(255, 69, 58, 0.44)',
        braking,
      )
    }
  }

  // Animated 3D amber turn signals / hazard lamps
  drawTurnSignalLights(ctx, cx, cz, hw, hl, lightY, baseY, yaw, w, hh, leftBlinkerOn, rightBlinkerOn)

  // Lead lock contour under lead vehicle (escalates accent -> amber -> red under FCW)
  if (isLead) {
    const cos = Math.cos(yaw)
    const sin = Math.sin(yaw)
    const tailX = cx + (hl + 0.8) * sin
    const tailZ = cz - (hl + 0.8) * cos
    const spanW = hw * 1.2
    if (
      projectEgoInto(tailX - spanW * cos, baseY + 0.04, tailZ - spanW * sin, w, hh, pTmp0) &&
      projectEgoInto(tailX + spanW * cos, baseY + 0.04, tailZ + spanW * sin, w, hh, pTmp1)
    ) {
      ctx.strokeStyle = fcwLevel === 'danger' ? '#FF453A' : fcwLevel === 'caution' ? '#FF9F0A' : accent
      ctx.lineWidth = fcwLevel === 'danger' ? 4.5 : fcwLevel === 'caution' ? 3.6 : 3
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(pTmp0.x, pTmp0.y)
      ctx.lineTo(pTmp1.x, pTmp1.y)
      ctx.stroke()
    }
  }
}

interface SurfaceTileView {
  polygons: readonly AssistSurfacePolygon[]
  edges: readonly {
    level: number
    line: { coords: Float32Array; minX: number; minZ: number; maxX: number; maxZ: number }
  }[]
}

const edgeDirTmp = { dx: 0, dz: 0, found: false }
const laneBracketTmp = { valid: false, laneWidth: 3.7, laneCenterInEgoRight: 0, egoOffsetFromLaneCenter: 0 }

/**
 * Measures the nearest parallel left and right painted lane markings around the ego truck from real
 * vector map tiles (zero heap allocation). Evaluates lateral distance close to the cab (`f ≈ 2 m`)
 * to avoid curve-sagitta bias on sweeping motorway bends.
 */
function measureEgoLaneBracketInto(
  px: number,
  pz: number,
  headingTurns: number,
  isAts: boolean,
  roadTiles: readonly {
    markingsEts: readonly AssistMarkingSegments[]
    markingsAts: readonly AssistMarkingSegments[]
  }[],
): boolean {
  const rad = headingTurns * TWO_PI
  const sinH = Math.sin(rad)
  const cosH = Math.cos(rad)
  const fx = -sinH
  const fz = -cosH
  const rx = cosH
  const rz = -sinH

  let nearLeftDist = Infinity
  let nearRightDist = Infinity

  for (let ti = 0; ti < roadTiles.length; ti++) {
    const list = isAts ? roadTiles[ti].markingsAts : roadTiles[ti].markingsEts
    for (let mi = 0; mi < list.length; mi++) {
      const chunk = list[mi]
      if (
        chunk.style !== 'dashWhite' &&
        chunk.style !== 'edgeWhite' &&
        chunk.style !== 'centerYellow' &&
        chunk.style !== 'centerSolid'
      ) {
        continue
      }
      if (chunk.maxX < px - 24 || chunk.minX > px + 24 || chunk.maxZ < pz - 24 || chunk.minZ > pz + 24) {
        continue
      }
      const segs = chunk.segments
      for (let si = 0; si < segs.length; si += 4) {
        const ax = segs[si] - px
        const az = segs[si + 1] - pz
        const bx = segs[si + 2] - px
        const bz = segs[si + 3] - pz
        const f0 = ax * fx + az * fz
        const f1 = bx * fx + bz * fz
        const fMin = f0 < f1 ? f0 : f1
        const fMax = f0 > f1 ? f0 : f1
        if (fMax < -6 || fMin > 16) continue
        const r0 = ax * rx + az * rz
        const r1 = bx * rx + bz * rz
        const df = f1 - f0
        const dr = r1 - r0
        if (Math.abs(df) < 1.2 || Math.abs(dr / df) > 0.28) continue
        // Interpolate lateral offset near f = 2 m (right ahead of cab nose) to stay immune to road curvature.
        const fSample = fMin > 2 ? fMin : fMax < 2 ? fMax : 2
        const t = (fSample - f0) / df
        const rAt = r0 + dr * t
        if (rAt < 0 && -rAt < nearLeftDist) nearLeftDist = -rAt
        else if (rAt > 0 && rAt < nearRightDist) nearRightDist = rAt
      }
    }
  }

  const totalW = nearLeftDist + nearRightDist
  if (nearLeftDist < 3.4 && nearRightDist < 3.4 && totalW >= 2.8 && totalW <= 5.4) {
    laneBracketTmp.valid = true
    laneBracketTmp.laneWidth = totalW
    laneBracketTmp.laneCenterInEgoRight = (nearRightDist - nearLeftDist) * 0.5
    laneBracketTmp.egoOffsetFromLaneCenter = (nearLeftDist - nearRightDist) * 0.5
    return true
  }
  laneBracketTmp.valid = false
  return false
}

function pointInWorldRing(x: number, z: number, ring: AssistSurfacePolygon['rings'][number]): boolean {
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

function pointInSurfacePolygon(x: number, z: number, poly: AssistSurfacePolygon): boolean {
  if (x < poly.minX || x > poly.maxX || z < poly.minZ || z > poly.maxZ) return false
  let inside = false
  for (let ri = 0; ri < poly.rings.length; ri++) {
    if (pointInWorldRing(x, z, poly.rings[ri])) inside = !inside
  }
  return inside
}

function isPointOnSurfaceLevel(x: number, z: number, surfaceTiles: readonly SurfaceTileView[], lvl: number): boolean {
  for (let ti = 0; ti < surfaceTiles.length; ti++) {
    const polys = surfaceTiles[ti].polygons
    for (let pi = 0; pi < polys.length; pi++) {
      const poly = polys[pi]
      if (poly.level !== lvl || poly.kind === 'quiet') continue
      if (pointInSurfacePolygon(x, z, poly)) return true
    }
  }
  return false
}

function pointInFlatRing(x: number, z: number, coords: Float32Array): boolean {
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

/**
 * Returns true when world point `(x, z)` lies on any real drivable road/tunnel surface or road corridor,
 * excluding `'quiet'` paved non-road areas (company yards/depots, garages, service shops, rest/fuel/parking bays).
 */
function isPointOnAnyDrivableRoad(
  x: number,
  z: number,
  surfaceTiles: readonly SurfaceTileView[],
  roadTiles: readonly { driveCorridors?: readonly AssistDriveCorridor[] }[],
): boolean {
  for (let ti = 0; ti < surfaceTiles.length; ti++) {
    const polys = surfaceTiles[ti].polygons
    for (let pi = 0; pi < polys.length; pi++) {
      const poly = polys[pi]
      if (poly.kind === 'quiet') continue
      if (pointInSurfacePolygon(x, z, poly)) return true
    }
  }
  for (let ti = 0; ti < roadTiles.length; ti++) {
    const corridors = roadTiles[ti].driveCorridors
    if (!corridors) continue
    for (let ci = 0; ci < corridors.length; ci++) {
      const cor = corridors[ci]
      if (x < cor.minX || x > cor.maxX || z < cor.minZ || z > cor.maxZ) continue
      if (pointInFlatRing(x, z, cor.coords)) return true
    }
  }
  return false
}

/**
 * Finds the unit tangent of the closest `surface_edge` bridge railing segment at `lvl`
 * within `maxDist` metres of `(wx, wz)`, writing into `edgeDirTmp` (zero allocation).
 */
function findNearestBridgeEdgeDir(
  wx: number,
  wz: number,
  surfaceTiles: readonly SurfaceTileView[],
  lvl: number,
  maxDist: number,
): boolean {
  let bestDist2 = maxDist * maxDist
  let bestDx = 0
  let bestDz = 0
  let found = false
  for (let ti = 0; ti < surfaceTiles.length; ti++) {
    const edges = surfaceTiles[ti].edges
    for (let ei = 0; ei < edges.length; ei++) {
      const edge = edges[ei]
      if (edge.level !== lvl) continue
      const line = edge.line
      if (
        wx < line.minX - maxDist ||
        wx > line.maxX + maxDist ||
        wz < line.minZ - maxDist ||
        wz > line.maxZ + maxDist
      ) {
        continue
      }
      const coords = line.coords
      const pts = coords.length >>> 1
      for (let vi = 0; vi < pts - 1; vi++) {
        const ax = coords[vi * 2]
        const az = coords[vi * 2 + 1]
        const bx = coords[(vi + 1) * 2]
        const bz = coords[(vi + 1) * 2 + 1]
        const abx = bx - ax
        const abz = bz - az
        const len2 = abx * abx + abz * abz
        if (len2 < 0.04) continue
        const rawT = ((wx - ax) * abx + (wz - az) * abz) / len2
        const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT
        const qx = ax + abx * t
        const qz = az + abz * t
        const d2 = (wx - qx) * (wx - qx) + (wz - qz) * (wz - qz)
        if (d2 < bestDist2) {
          bestDist2 = d2
          const len = Math.sqrt(len2)
          bestDx = abx / len
          bestDz = abz / len
          found = true
        }
      }
    }
  }
  edgeDirTmp.dx = bestDx
  edgeDirTmp.dz = bestDz
  edgeDirTmp.found = found
  return found
}

const EGO_LEVEL_PROBE_S = [0, 8, 16, 26, 38, 52] as const

/**
 * Determines whether the ego truck / navigation path is travelling ON TOP of a `level === lvl`
 * overpass deck vs passing UNDERNEATH it. Uses `surface_edge` parapet alignment (`|dot| >= 0.65`
 * means travelling along the bridge deck; `< 0.65` means crossing beneath the bridge railings).
 */
function isEgoTravellingOnLevel(
  px: number,
  pz: number,
  fx: number,
  fz: number,
  rx: number,
  rz: number,
  spine: RoadSpine,
  surfaceTiles: readonly SurfaceTileView[],
  lvl: number,
): boolean {
  let alignedVotes = 0
  let crossingVotes = 0
  let insideWithoutEdge = false
  for (let i = 0; i < EGO_LEVEL_PROBE_S.length; i++) {
    const probeS = EGO_LEVEL_PROBE_S[i]
    let er = 0
    let ef: number = probeS
    let etx = 0
    let etz = 1
    if (sampleRoadSpineInto(spine, probeS, 0, sTmp0)) {
      er = sTmp0.right
      ef = sTmp0.forward
      etx = -Math.sin(sTmp0.yaw)
      etz = Math.cos(sTmp0.yaw)
    }
    const wx = px + er * rx + ef * fx
    const wz = pz + er * rz + ef * fz
    if (!isPointOnSurfaceLevel(wx, wz, surfaceTiles, lvl)) continue
    const wtx = etx * rx + etz * fx
    const wtz = etx * rz + etz * fz
    if (findNearestBridgeEdgeDir(wx, wz, surfaceTiles, lvl, 26)) {
      const dot = Math.abs(wtx * edgeDirTmp.dx + wtz * edgeDirTmp.dz)
      if (dot >= 0.65) alignedVotes++
      else crossingVotes++
    } else if (probeS <= 8) {
      insideWithoutEdge = true
    }
  }
  if (alignedVotes > 0 && alignedVotes >= crossingVotes) return true
  if (crossingVotes > 0) return false
  return insideWithoutEdge
}

/**
 * Renders real ETS2/ATS vector-tile road surfaces, rounded intersection fillets, roundabouts,
 * cross-roads, ramps, multi-level overpasses, tunnels, and all-direction lane markings in unified
 * 3D pinhole perspective. Zero heap allocations per frame after warmup.
 */
function drawRealRoadNetwork(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  px: number,
  pz: number,
  headingTurns: number,
  isAts: boolean,
  spine: RoadSpine,
  gradCache: GradientCache,
  scene: AssistAnalysis,
  surfaceTiles: readonly SurfaceTileView[],
  roadTiles: readonly {
    hasDriveMeta?: boolean
    markingsEts: readonly AssistMarkingSegments[]
    markingsAts: readonly AssistMarkingSegments[]
    driveCorridors?: readonly AssistDriveCorridor[]
    fallbackPolygons: readonly AssistSurfacePolygon[]
  }[],
  drawNavRibbonAt: (upOff: number, halfW: number) => void,
  drawBlindSpotGlow: (laneCenterX: number) => void,
  laneW: number,
) {
  const rad = headingTurns * TWO_PI
  const hSin = Math.sin(rad)
  const hCos = Math.cos(rad)
  const fx = -hSin
  const fz = -hCos
  const rx = hCos
  const rz = -hSin

  const minWX = px - WORLD_CULL_RADIUS_M
  const maxWX = px + WORLD_CULL_RADIUS_M
  const minWZ = pz - WORLD_CULL_RADIUS_M
  const maxWZ = pz + WORLD_CULL_RADIUS_M

  const useFallbackPolys = surfaceTiles.length === 0
  let hasAuthoritativeDrive = false
  let hasDriveCorridors = false
  if (!useFallbackPolys) {
    for (let ti = 0; ti < roadTiles.length; ti++) {
      if (roadTiles[ti].hasDriveMeta) hasAuthoritativeDrive = true
      const cor = roadTiles[ti].driveCorridors
      if (cor && cor.length > 0) hasDriveCorridors = true
    }
  }
  let maxLevel = 0
  if (!useFallbackPolys) {
    for (let ti = 0; ti < surfaceTiles.length; ti++) {
      const polys = surfaceTiles[ti].polygons
      for (let pi = 0; pi < polys.length; pi++) {
        if (polys[pi].level > maxLevel) maxLevel = polys[pi].level
      }
    }
  }

  // Determine the highest elevated level (`0..maxLevel`) that the ego truck / route is driving ON TOP OF.
  let egoLevel = 0
  if (!useFallbackPolys && maxLevel > 0) {
    for (let lvl = 1; lvl <= maxLevel; lvl++) {
      if (isEgoTravellingOnLevel(px, pz, fx, fz, rx, rz, spine, surfaceTiles, lvl)) {
        egoLevel = lvl
      }
    }
  }

  const drawPolygonListAtLevel = (
    polys: readonly AssistSurfacePolygon[],
    targetLevel: number,
    kindFilter: 'quiet' | 'road' | 'tunnel' | 'drivable',
    collectEdges: boolean,
    translucentOverhead: boolean,
  ) => {
    for (let pi = 0; pi < polys.length; pi++) {
      const poly = polys[pi]
      if (poly.level !== targetLevel) continue
      if (kindFilter === 'quiet' && poly.kind !== 'quiet') continue
      if (kindFilter === 'road' && poly.kind !== 'road') continue
      if (kindFilter === 'tunnel' && poly.kind !== 'tunnel') continue
      if (kindFilter === 'drivable' && poly.kind === 'quiet') continue
      if (poly.maxX < minWX || poly.minX > maxWX || poly.maxZ < minWZ || poly.minZ > maxWZ) continue

      const isMutedShoulder =
        hasAuthoritativeDrive && !useFallbackPolys && poly.roadClass === 'motorway' && kindFilter !== 'quiet'
      let hasAnyRing = false
      ctx.beginPath()

      for (let ri = 0; ri < poly.rings.length; ri++) {
        const ring = poly.rings[ri]
        if (ring.maxX < minWX || ring.minX > maxWX || ring.maxZ < minWZ || ring.minZ > maxWZ) continue

        const rawVerts = ring.coords.length >>> 1
        if (rawVerts < 3 || !ensureClipCapacity(Math.min(MAX_CLIP_CAP, rawVerts * 2 + 64))) continue

        // Transform world (x, z) -> ego (right, forward)
        for (let vi = 0; vi < rawVerts; vi++) {
          const dx = ring.coords[vi * 2] - px
          const dz = ring.coords[vi * 2 + 1] - pz
          clipAX[vi] = dx * rx + dz * rz
          clipAZ[vi] = dx * fx + dz * fz
          clipAF[vi] = ring.borderFlags[vi]
        }

        // Clip against near plane (forward >= -18 m) then far plane (forward <= 190 m)
        const nNear = clipEgoPolygonPlane(
          clipAX,
          clipAZ,
          clipAF,
          rawVerts,
          NEAR_FORWARD_CLIP,
          true,
          clipBX,
          clipBZ,
          clipBF,
        )
        if (nNear < 3) continue
        const nClip = clipEgoPolygonPlane(
          clipBX,
          clipBZ,
          clipBF,
          nNear,
          FAR_FORWARD_CLIP,
          false,
          clipAX,
          clipAZ,
          clipAF,
        )
        if (nClip < 3) continue

        let pCount = 0
        for (let vi = 0; vi < nClip; vi++) {
          const er = clipAX[vi]
          const ef = clipAZ[vi]
          const up = sampleGroundUp(spine, ef) + targetLevel * 0.04
          if (!projectEgoInto(er, up, ef, w, h, pTmp0)) continue
          projSX[pCount] = pTmp0.x
          projSY[pCount] = pTmp0.y
          projSF[pCount] = clipAF[vi]
          pCount++
        }
        if (pCount < 3) continue

        hasAnyRing = true
        ctx.moveTo(projSX[0], projSY[0])
        for (let vi = 1; vi < pCount; vi++) {
          ctx.lineTo(projSX[vi], projSY[vi])
        }
        ctx.closePath()

        if (collectEdges && !isMutedShoulder && pCount === nClip) {
          for (let vi = 0; vi < pCount; vi++) {
            if (projSF[vi] !== 0) continue
            const vj = vi + 1 < pCount ? vi + 1 : 0
            const midF = (clipAZ[vi] + clipAZ[vj]) * 0.5
            const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
            pushTierSeg(edgeTierBuf, edgeTierLen, EDGE_TIER_CAP, tier, projSX[vi], projSY[vi], projSX[vj], projSY[vj])
          }
        }
      }

      if (hasAnyRing) {
        if (kindFilter === 'quiet') {
          ctx.fillStyle = 'rgba(13, 17, 24, 0.52)'
          ctx.fill('evenodd')
        } else {
          if (isMutedShoulder) {
            // Render motorway shoulders/gores as subdued dark pavement beneath the bright driving-lane corridor
            ctx.fillStyle = translucentOverhead ? 'rgba(18, 23, 31, 0.58)' : 'rgba(14, 18, 26, 0.76)'
          } else if (translucentOverhead) {
            ctx.fillStyle = 'rgba(24, 30, 40, 0.76)'
          } else {
            ctx.fillStyle = poly.kind === 'tunnel' ? 'rgba(13, 18, 28, 0.94)' : gradCache.asphalt
          }
          ctx.fill('evenodd')
        }
      }
    }
  }

  const drawMarkingsOfStyle = (
    targetStyle: AssistMarkingSegments['style'],
    strokeGrad: CanvasGradient,
    nearW: number,
    midW: number,
    farW: number,
    overpassLevelFilter: number,
  ) => {
    markTierLen[0] = 0
    markTierLen[1] = 0
    markTierLen[2] = 0
    const upOffset = overpassLevelFilter > 0 ? overpassLevelFilter * 0.04 + 0.025 : 0.025
    for (let ti = 0; ti < roadTiles.length; ti++) {
      const list = isAts ? roadTiles[ti].markingsAts : roadTiles[ti].markingsEts
      for (let mi = 0; mi < list.length; mi++) {
        const chunk = list[mi]
        if (chunk.style !== targetStyle) continue
        if (chunk.maxX < minWX || chunk.minX > maxWX || chunk.maxZ < minWZ || chunk.minZ > maxWZ) continue
        const segs = chunk.segments
        for (let si = 0; si < segs.length; si += 4) {
          const wax = segs[si]
          const waz = segs[si + 1]
          const wbx = segs[si + 2]
          const wbz = segs[si + 3]

          if (overpassLevelFilter > 0) {
            // Only draw segments lying ON this elevated deck and aligned with its bridge parapets
            const wmx = (wax + wbx) * 0.5
            const wmz = (waz + wbz) * 0.5
            if (!isPointOnSurfaceLevel(wmx, wmz, surfaceTiles, overpassLevelFilter)) continue
            if (findNearestBridgeEdgeDir(wmx, wmz, surfaceTiles, overpassLevelFilter, 26)) {
              const sdx = wbx - wax
              const sdz = wbz - waz
              const slen = Math.hypot(sdx, sdz)
              if (slen > 0.1) {
                const dot = Math.abs((sdx / slen) * edgeDirTmp.dx + (sdz / slen) * edgeDirTmp.dz)
                if (dot < 0.65) continue
              }
            }
          }

          const dax = wax - px
          const daz = waz - pz
          const dbx = wbx - px
          const dbz = wbz - pz
          const r0 = dax * rx + daz * rz
          const f0 = dax * fx + daz * fz
          const r1 = dbx * rx + dbz * rz
          const f1 = dbx * fx + dbz * fz
          if (!clipEgoSegmentNearFar(r0, f0, r1, f1, NEAR_FORWARD_CLIP, FAR_FORWARD_CLIP - 5)) continue
          const u0 = sampleGroundUp(spine, segClipTmp.f0) + upOffset
          const u1 = sampleGroundUp(spine, segClipTmp.f1) + upOffset
          if (
            projectEgoInto(segClipTmp.r0, u0, segClipTmp.f0, w, h, pTmp0) &&
            projectEgoInto(segClipTmp.r1, u1, segClipTmp.f1, w, h, pTmp1)
          ) {
            const midF = (segClipTmp.f0 + segClipTmp.f1) * 0.5
            const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
            pushTierSeg(markTierBuf, markTierLen, MARK_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
          }
        }
      }
    }
    flushTierStrokes(ctx, markTierBuf, markTierLen, strokeGrad, nearW, midW, farW)
  }

  const drawDriveCorridors = (overpassLevelFilter: number, translucentOverhead: boolean) => {
    if (!hasDriveCorridors || useFallbackPolys) return
    const upOffset = overpassLevelFilter > 0 ? overpassLevelFilter * 0.04 + 0.008 : 0.008
    for (const tunnelPass of [false, true] as const) {
      let hasAny = false
      ctx.beginPath()
      for (let ti = 0; ti < roadTiles.length; ti++) {
        const corridors = roadTiles[ti].driveCorridors
        if (!corridors) continue
        for (let ci = 0; ci < corridors.length; ci++) {
          const cor = corridors[ci]
          if (cor.tunnel !== tunnelPass) continue
          if (cor.maxX < minWX || cor.minX > maxWX || cor.maxZ < minWZ || cor.minZ > maxWZ) continue

          if (overpassLevelFilter > 0) {
            let probeX = cor.midX
            let probeZ = cor.midZ
            let onDeck = isPointOnSurfaceLevel(cor.midX, cor.midZ, surfaceTiles, overpassLevelFilter)
            if (!onDeck && isPointOnSurfaceLevel(cor.startX, cor.startZ, surfaceTiles, overpassLevelFilter)) {
              probeX = cor.startX
              probeZ = cor.startZ
              onDeck = true
            } else if (!onDeck && isPointOnSurfaceLevel(cor.endX, cor.endZ, surfaceTiles, overpassLevelFilter)) {
              probeX = cor.endX
              probeZ = cor.endZ
              onDeck = true
            }
            if (!onDeck) continue
            if (findNearestBridgeEdgeDir(probeX, probeZ, surfaceTiles, overpassLevelFilter, 26)) {
              const spanHalf = (cor.coords.length >>> 2) - 1
              if (spanHalf >= 1) {
                const sdx = cor.coords[spanHalf * 2] - cor.coords[0]
                const sdz = cor.coords[spanHalf * 2 + 1] - cor.coords[1]
                const slen = Math.hypot(sdx, sdz)
                if (slen > 0.1) {
                  const dot = Math.abs((sdx / slen) * edgeDirTmp.dx + (sdz / slen) * edgeDirTmp.dz)
                  if (dot < 0.65) continue
                }
              }
            }
          }

          const rawVerts = cor.coords.length >>> 1
          if (rawVerts < 3 || !ensureClipCapacity(Math.min(MAX_CLIP_CAP, rawVerts * 2 + 64))) continue
          for (let vi = 0; vi < rawVerts; vi++) {
            const dx = cor.coords[vi * 2] - px
            const dz = cor.coords[vi * 2 + 1] - pz
            clipAX[vi] = dx * rx + dz * rz
            clipAZ[vi] = dx * fx + dz * fz
            clipAF[vi] = 1
          }
          const nNear = clipEgoPolygonPlane(
            clipAX,
            clipAZ,
            clipAF,
            rawVerts,
            NEAR_FORWARD_CLIP,
            true,
            clipBX,
            clipBZ,
            clipBF,
          )
          if (nNear < 3) continue
          const nClip = clipEgoPolygonPlane(
            clipBX,
            clipBZ,
            clipBF,
            nNear,
            FAR_FORWARD_CLIP,
            false,
            clipAX,
            clipAZ,
            clipAF,
          )
          if (nClip < 3) continue

          let pCount = 0
          for (let vi = 0; vi < nClip; vi++) {
            const up = sampleGroundUp(spine, clipAZ[vi]) + upOffset
            if (!projectEgoInto(clipAX[vi], up, clipAZ[vi], w, h, pTmp0)) continue
            projSX[pCount] = pTmp0.x
            projSY[pCount] = pTmp0.y
            pCount++
          }
          if (pCount < 3) continue
          hasAny = true
          ctx.moveTo(projSX[0], projSY[0])
          for (let vi = 1; vi < pCount; vi++) ctx.lineTo(projSX[vi], projSY[vi])
          ctx.closePath()
        }
      }
      if (hasAny) {
        ctx.fillStyle = translucentOverhead
          ? 'rgba(24, 30, 40, 0.82)'
          : tunnelPass
            ? 'rgba(13, 18, 28, 0.94)'
            : gradCache.asphalt
        ctx.fill('nonzero')
      }
    }
  }

  const drawAllMarkings = (overpassLevelFilter: number) => {
    if (hasDriveCorridors) {
      drawMarkingsOfStyle('edgeWhite', gradCache.laneEdge, 2.7, 1.8, 1.05, overpassLevelFilter)
    }
    drawMarkingsOfStyle('dashWhite', gradCache.laneDashWhite, 2.35, 1.55, 0.9, overpassLevelFilter)
    if (isAts) {
      drawMarkingsOfStyle('centerYellow', gradCache.laneYellowPrimary, 2.2, 1.45, 0.85, overpassLevelFilter)
    } else {
      drawMarkingsOfStyle('centerSolid', gradCache.laneEdge, 2.3, 1.5, 0.88, overpassLevelFilter)
    }
  }

  const drawElevatedLevel = (lvl: number, translucentOverhead: boolean) => {
    edgeTierLen[0] = 0
    edgeTierLen[1] = 0
    edgeTierLen[2] = 0
    for (let ti = 0; ti < surfaceTiles.length; ti++) {
      // Elevated deck polygons only cover the slice directly over a crossing lower road, so their
      // front/back cut edges must NOT be stroked as white curbs; true bridge parapets come from `surface_edge`.
      drawPolygonListAtLevel(surfaceTiles[ti].polygons, lvl, 'drivable', false, translucentOverhead)
      const edges = surfaceTiles[ti].edges
      for (let ei = 0; ei < edges.length; ei++) {
        const edge = edges[ei]
        if (edge.level !== lvl) continue
        const line = edge.line
        if (line.maxX < minWX || line.minX > maxWX || line.maxZ < minWZ || line.minZ > maxWZ) continue
        const pts = line.coords.length >>> 1
        for (let vi = 0; vi < pts - 1; vi++) {
          const dax = line.coords[vi * 2] - px
          const daz = line.coords[vi * 2 + 1] - pz
          const dbx = line.coords[(vi + 1) * 2] - px
          const dbz = line.coords[(vi + 1) * 2 + 1] - pz
          const r0 = dax * rx + daz * rz
          const f0 = dax * fx + daz * fz
          const r1 = dbx * rx + dbz * rz
          const f1 = dbx * fx + dbz * fz
          if (!clipEgoSegmentNearFar(r0, f0, r1, f1, NEAR_FORWARD_CLIP, FAR_FORWARD_CLIP)) continue
          const u0 = sampleGroundUp(spine, segClipTmp.f0) + lvl * 0.05
          const u1 = sampleGroundUp(spine, segClipTmp.f1) + lvl * 0.05
          if (
            projectEgoInto(segClipTmp.r0, u0, segClipTmp.f0, w, h, pTmp0) &&
            projectEgoInto(segClipTmp.r1, u1, segClipTmp.f1, w, h, pTmp1)
          ) {
            const midF = (segClipTmp.f0 + segClipTmp.f1) * 0.5
            const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
            pushTierSeg(edgeTierBuf, edgeTierLen, EDGE_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
          }
        }
      }
    }
    drawDriveCorridors(lvl, translucentOverhead)
    // Dark underside shadow casing strictly along true `surface_edge` parapets (never across deck seams)
    flushTierStrokes(
      ctx,
      edgeTierBuf,
      edgeTierLen,
      translucentOverhead ? 'rgba(3, 5, 9, 0.78)' : 'rgba(4, 6, 10, 0.9)',
      5.4,
      3.8,
      2.4,
      false,
    )
    const parapetStroke =
      hasAuthoritativeDrive && !translucentOverhead ? 'rgba(160, 178, 206, 0.22)' : gradCache.laneEdge
    flushTierStrokes(ctx, edgeTierBuf, edgeTierLen, parapetStroke, 2.9, 1.9, 1.15)
    // Redraw bridge-aligned lane markings cleanly on top of the overpass deck
    drawAllMarkings(lvl)
  }

  const drawNavPathRibbon = () => {
    const upBase = egoLevel * 0.04
    const ribbonHalfW = Math.min(1.82, Math.max(1.45, laneW * 0.39))
    drawNavRibbonAt(upBase + 0.032, ribbonHalfW)
  }

  // 1. Quiet paved areas (depots / shoulders / sidewalks) underneath level 0 roads
  if (!useFallbackPolys) {
    for (let ti = 0; ti < surfaceTiles.length; ti++) {
      drawPolygonListAtLevel(surfaceTiles[ti].polygons, 0, 'quiet', false, false)
    }
  }

  // 2. Level 0 ground road surfaces + open-air curbs, then tunnel surfaces + cool-slate tunnel walls
  edgeTierLen[0] = 0
  edgeTierLen[1] = 0
  edgeTierLen[2] = 0
  if (useFallbackPolys) {
    for (let ti = 0; ti < roadTiles.length; ti++) {
      drawPolygonListAtLevel(roadTiles[ti].fallbackPolygons, 0, 'road', true, false)
    }
  } else {
    for (let ti = 0; ti < surfaceTiles.length; ti++) {
      drawPolygonListAtLevel(surfaceTiles[ti].polygons, 0, 'road', true, false)
    }
  }
  flushTierStrokes(ctx, edgeTierBuf, edgeTierLen, gradCache.laneEdge, 2.7, 1.8, 1.05)

  edgeTierLen[0] = 0
  edgeTierLen[1] = 0
  edgeTierLen[2] = 0
  if (useFallbackPolys) {
    for (let ti = 0; ti < roadTiles.length; ti++) {
      drawPolygonListAtLevel(roadTiles[ti].fallbackPolygons, 0, 'tunnel', true, false)
    }
  } else {
    for (let ti = 0; ti < surfaceTiles.length; ti++) {
      drawPolygonListAtLevel(surfaceTiles[ti].polygons, 0, 'tunnel', true, false)
    }
  }
  flushTierStrokes(ctx, edgeTierBuf, edgeTierLen, 'rgba(154, 188, 238, 0.56)', 2.5, 1.65, 0.95)

  // 2.5 Authoritative drivable-lane corridors layered over muted motorway shoulders
  drawDriveCorridors(0, false)

  // 3. Blind-spot red warning aura on ground road
  if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
  if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)

  // 4. Ground-level all-direction intersection-cleared lane markings
  drawAllMarkings(0)

  // 5. Elevated levels UP TO `egoLevel` (opaque — player is driving on this bridge/flyover)
  if (!useFallbackPolys && egoLevel > 0) {
    for (let lvl = 1; lvl <= egoLevel; lvl++) {
      drawElevatedLevel(lvl, false)
    }
  }

  // 6. World-aligned blue navigation path ribbon (always drawn ABOVE the player's own deck level!)
  drawNavPathRibbon()

  // 7. Overhead crossing overpasses (`lvl > egoLevel`) drawn semi-translucently with crisp guardrails
  if (!useFallbackPolys && maxLevel > egoLevel) {
    for (let lvl = egoLevel + 1; lvl <= maxLevel; lvl++) {
      drawElevatedLevel(lvl, true)
    }
  }

  // 8. Soft top-horizon atmospheric feather so distant roads melt cleanly behind top nav HUD
  const horizonY = computeHorizonY(w, h)
  ctx.fillStyle = gradCache.horizonFeather
  ctx.fillRect(0, 0, w, horizonY + 52)
}

/**
 * Procedural T-junction / crossroad fallback when map tiles are unavailable (`mapFolder === null`)
 * and the route makes a sharp intersection turn ahead. Prevents drawing a fake 90-degree bent ramp.
 */
function drawFallbackJunctionRoad(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  jForward: number,
  leftLanes: number,
  rightLanes: number,
  laneW: number,
  isAts: boolean,
  dashOffset: number,
  spine: RoadSpine,
  gradCache: GradientCache,
  scene: AssistAnalysis,
  drawNavRibbonAt: (upOff: number, halfW: number) => void,
  drawBlindSpotGlow: (laneCenterX: number) => void,
) {
  const leftEdge = -(leftLanes + 0.55) * laneW
  const rightEdge = (rightLanes + 0.55) * laneW
  const crossHalfW = Math.max(4.4, (leftLanes + rightLanes + 1) * laneW * 0.5)
  const filletR = 5.5
  const armReach = 140
  const nearZ = -16
  const farCrossZ = jForward - crossHalfW
  const nearCrossZ = jForward + crossHalfW

  // Build ego-space T-junction polygon (straight approach + perpendicular left & right cross-road + fillets)
  const pts: [number, number][] = []
  pts.push([leftEdge, nearZ])
  pts.push([leftEdge, Math.max(nearZ + 2, jForward - crossHalfW - filletR)])
  for (let i = 1; i <= 5; i++) {
    const a = (i / 5) * (Math.PI / 2)
    pts.push([leftEdge - filletR + Math.cos(a) * filletR, jForward - crossHalfW - filletR + Math.sin(a) * filletR])
  }
  pts.push([-armReach, farCrossZ])
  pts.push([-armReach, nearCrossZ])
  pts.push([armReach, nearCrossZ])
  pts.push([armReach, farCrossZ])
  for (let i = 0; i <= 5; i++) {
    const a = Math.PI / 2 + (i / 5) * (Math.PI / 2)
    pts.push([rightEdge + filletR + Math.cos(a) * filletR, jForward - crossHalfW - filletR + Math.sin(a) * filletR])
  }
  pts.push([rightEdge, nearZ])

  const n = Math.min(pts.length, clipCap)
  for (let i = 0; i < n; i++) {
    clipAX[i] = pts[i][0]
    clipAZ[i] = pts[i][1]
    clipAF[i] = i === n - 1 ? 1 : 0
  }
  const nNear = clipEgoPolygonPlane(clipAX, clipAZ, clipAF, n, NEAR_FORWARD_CLIP, true, clipBX, clipBZ, clipBF)
  const nClip = clipEgoPolygonPlane(clipBX, clipBZ, clipBF, nNear, FAR_FORWARD_CLIP, false, clipAX, clipAZ, clipAF)

  if (nClip >= 3) {
    edgeTierLen[0] = 0
    edgeTierLen[1] = 0
    edgeTierLen[2] = 0
    ctx.beginPath()
    let pCount = 0
    for (let i = 0; i < nClip; i++) {
      const up = sampleGroundUp(spine, clipAZ[i])
      if (!projectEgoInto(clipAX[i], up, clipAZ[i], w, h, pTmp0)) continue
      projSX[pCount] = pTmp0.x
      projSY[pCount] = pTmp0.y
      projSF[pCount] = clipAF[i]
      if (pCount === 0) ctx.moveTo(pTmp0.x, pTmp0.y)
      else ctx.lineTo(pTmp0.x, pTmp0.y)
      pCount++
    }
    ctx.closePath()
    ctx.fillStyle = gradCache.asphalt
    ctx.fill()

    if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
    if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)

    if (pCount === nClip) {
      for (let i = 0; i < pCount; i++) {
        if (projSF[i] !== 0) continue
        const j = i + 1 < pCount ? i + 1 : 0
        const midF = (clipAZ[i] + clipAZ[j]) * 0.5
        const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
        pushTierSeg(edgeTierBuf, edgeTierLen, EDGE_TIER_CAP, tier, projSX[i], projSY[i], projSX[j], projSY[j])
      }
      flushTierStrokes(ctx, edgeTierBuf, edgeTierLen, gradCache.laneEdge, 2.7, 1.8, 1.05)
    }
  }

  // Approach road centerline dashes (stopping cleanly before the junction mouth)
  const stopZ = Math.max(-12, jForward - crossHalfW - 2.5)
  const centerOffsets = leftLanes === 1 && rightLanes === 0 ? [-laneW * 0.5] : [-laneW * 1.5, -laneW * 0.5, laneW * 0.5]
  markTierLen[0] = 0
  markTierLen[1] = 0
  markTierLen[2] = 0
  for (let oi = 0; oi < centerOffsets.length; oi++) {
    const ox = centerOffsets[oi]
    for (let z = -14; z < stopZ; z += 11.5) {
      const z0 = Math.max(-14, z - dashOffset)
      const z1 = Math.min(stopZ, z0 + 4.2)
      if (z1 <= z0 + 0.5) continue
      const u0 = sampleGroundUp(spine, z0) + 0.03
      const u1 = sampleGroundUp(spine, z1) + 0.03
      if (projectEgoInto(ox, u0, z0, w, h, pTmp0) && projectEgoInto(ox, u1, z1, w, h, pTmp1)) {
        const tier = (z0 + z1) * 0.5 < 45 ? 0 : 1
        pushTierSeg(markTierBuf, markTierLen, MARK_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
      }
    }
  }
  // Cross-road dashes on left and right arms outside junction mouth
  const clearX = Math.max(Math.abs(leftEdge), Math.abs(rightEdge)) + 3.5
  const crossUp = sampleGroundUp(spine, jForward) + 0.03
  for (const sign of [-1, 1] as const) {
    for (let d = clearX; d < armReach - 6; d += 11.5) {
      const x0 = sign * d
      const x1 = sign * Math.min(armReach, d + 4.2)
      if (projectEgoInto(x0, crossUp, jForward, w, h, pTmp0) && projectEgoInto(x1, crossUp, jForward, w, h, pTmp1)) {
        const tier = jForward < 45 ? 0 : jForward < 105 ? 1 : 2
        pushTierSeg(markTierBuf, markTierLen, MARK_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
      }
    }
  }
  flushTierStrokes(
    ctx,
    markTierBuf,
    markTierLen,
    isAts && leftLanes === 1 && rightLanes === 0 ? gradCache.laneYellowPrimary : gradCache.laneDashWhite,
    2.4,
    1.55,
    0.95,
  )

  // Blue navigation ribbon follows real GPS turn into the target cross-road arm
  drawNavRibbonAt(0.032, 1.68)
}

/**
 * Procedural roundabout fallback when map tiles are unavailable (`mapFolder === null`) and
 * `nav.turn === 'roundabout'`. Renders approach + circular ring + central island cutout + 4 exits.
 */
function drawFallbackRoundabout(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  entryForward: number,
  leftLanes: number,
  rightLanes: number,
  laneW: number,
  dashOffset: number,
  spine: RoadSpine,
  gradCache: GradientCache,
  scene: AssistAnalysis,
  drawNavRibbonAt: (upOff: number, halfW: number) => void,
  drawBlindSpotGlow: (laneCenterX: number) => void,
) {
  const rOut = 24.0
  const rIn = 14.5
  const rMid = (rOut + rIn) * 0.5
  const hw = Math.max(4.4, (leftLanes + rightLanes + 1) * laneW * 0.5)
  const fr = 5.0
  const roadCx = (rightLanes - leftLanes) * laneW * 0.5
  const rcz = entryForward + rOut
  const armReach = 135
  const vc = hw + fr
  const uc = Math.sqrt((rOut + fr) * (rOut + fr) - vc * vc)
  const alpha = Math.atan2(vc, uc)

  const outerPts: [number, number][] = []
  const outerBorder = new Set<number>()
  const toEgo = (base: number, u: number, v: number): [number, number] => {
    const c = Math.cos(base)
    const s = Math.sin(base)
    return [roadCx + u * c - v * s, rcz + u * s + v * c]
  }

  for (let k = 0; k < 4; k++) {
    const base = k * (Math.PI / 2)
    const arcStart = base - Math.PI / 2 + alpha
    const arcEnd = base - alpha
    for (let i = 0; i <= 6; i++) {
      const a = arcStart + (arcEnd - arcStart) * (i / 6)
      outerPts.push([roadCx + Math.cos(a) * rOut, rcz + Math.sin(a) * rOut])
    }
    for (let i = 1; i <= 4; i++) {
      const a = Math.PI - alpha + (Math.PI / 2 - (Math.PI - alpha)) * (i / 4)
      outerPts.push(toEgo(base, uc + Math.cos(a) * fr, -vc + Math.sin(a) * fr))
    }
    const reach = k === 3 ? Math.max(30, rcz + 22) : armReach
    outerBorder.add(outerPts.length)
    outerPts.push(toEgo(base, reach, -hw))
    outerPts.push(toEgo(base, reach, hw))
    for (let i = 0; i < 4; i++) {
      const a = -Math.PI / 2 + (-Math.PI + alpha - -Math.PI / 2) * (i / 4)
      outerPts.push(toEgo(base, uc + Math.cos(a) * fr, vc + Math.sin(a) * fr))
    }
  }

  const holePts: [number, number][] = []
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * TWO_PI
    holePts.push([roadCx + Math.cos(a) * rIn, rcz + Math.sin(a) * rIn])
  }

  edgeTierLen[0] = 0
  edgeTierLen[1] = 0
  edgeTierLen[2] = 0
  ctx.beginPath()
  let hasAny = false

  const emitEgoRing = (pts: readonly [number, number][], borders?: ReadonlySet<number>) => {
    const n = pts.length
    if (n < 3 || !ensureClipCapacity(n * 2 + 32)) return
    for (let i = 0; i < n; i++) {
      clipAX[i] = pts[i][0]
      clipAZ[i] = pts[i][1]
      clipAF[i] = borders?.has(i) ? 1 : 0
    }
    const nNear = clipEgoPolygonPlane(clipAX, clipAZ, clipAF, n, NEAR_FORWARD_CLIP, true, clipBX, clipBZ, clipBF)
    if (nNear < 3) return
    const nClip = clipEgoPolygonPlane(clipBX, clipBZ, clipBF, nNear, FAR_FORWARD_CLIP, false, clipAX, clipAZ, clipAF)
    if (nClip < 3) return
    let pCount = 0
    for (let i = 0; i < nClip; i++) {
      const up = sampleGroundUp(spine, clipAZ[i])
      if (!projectEgoInto(clipAX[i], up, clipAZ[i], w, h, pTmp0)) continue
      projSX[pCount] = pTmp0.x
      projSY[pCount] = pTmp0.y
      projSF[pCount] = clipAF[i]
      if (pCount === 0) ctx.moveTo(pTmp0.x, pTmp0.y)
      else ctx.lineTo(pTmp0.x, pTmp0.y)
      pCount++
    }
    if (pCount < 3) return
    ctx.closePath()
    hasAny = true
    if (pCount === nClip) {
      for (let i = 0; i < pCount; i++) {
        if (projSF[i] !== 0) continue
        const j = i + 1 < pCount ? i + 1 : 0
        const midF = (clipAZ[i] + clipAZ[j]) * 0.5
        const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
        pushTierSeg(edgeTierBuf, edgeTierLen, EDGE_TIER_CAP, tier, projSX[i], projSY[i], projSX[j], projSY[j])
      }
    }
  }

  emitEgoRing(outerPts, outerBorder)
  emitEgoRing(holePts)

  if (hasAny) {
    ctx.fillStyle = gradCache.asphalt
    ctx.fill('evenodd')
    if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
    if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)
    flushTierStrokes(ctx, edgeTierBuf, edgeTierLen, gradCache.laneEdge, 2.7, 1.8, 1.05)
  }

  // Approach dashes + concentric circular lane dashes around the roundabout ring
  markTierLen[0] = 0
  markTierLen[1] = 0
  markTierLen[2] = 0
  const stopZ = Math.max(-12, entryForward - 4.0)
  for (let z = -14; z < stopZ; z += 11.5) {
    const z0 = Math.max(-14, z - dashOffset)
    const z1 = Math.min(stopZ, z0 + 4.2)
    if (z1 <= z0 + 0.5) continue
    const u0 = sampleGroundUp(spine, z0) + 0.03
    const u1 = sampleGroundUp(spine, z1) + 0.03
    if (projectEgoInto(roadCx, u0, z0, w, h, pTmp0) && projectEgoInto(roadCx, u1, z1, w, h, pTmp1)) {
      const tier = (z0 + z1) * 0.5 < 45 ? 0 : 1
      pushTierSeg(markTierBuf, markTierLen, MARK_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
    }
  }
  const dashStepRad = 11.0 / rMid
  const dashArcRad = 4.2 / rMid
  for (let a = 0; a < TWO_PI - 0.05; a += dashStepRad) {
    const a0 = a
    const a1 = a + dashArcRad
    const r0 = roadCx + Math.cos(a0) * rMid
    const f0 = rcz + Math.sin(a0) * rMid
    const r1 = roadCx + Math.cos(a1) * rMid
    const f1 = rcz + Math.sin(a1) * rMid
    if (!clipEgoSegmentNearFar(r0, f0, r1, f1, NEAR_FORWARD_CLIP, FAR_FORWARD_CLIP - 5)) continue
    const u0 = sampleGroundUp(spine, segClipTmp.f0) + 0.03
    const u1 = sampleGroundUp(spine, segClipTmp.f1) + 0.03
    if (
      projectEgoInto(segClipTmp.r0, u0, segClipTmp.f0, w, h, pTmp0) &&
      projectEgoInto(segClipTmp.r1, u1, segClipTmp.f1, w, h, pTmp1)
    ) {
      const midF = (segClipTmp.f0 + segClipTmp.f1) * 0.5
      const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
      pushTierSeg(markTierBuf, markTierLen, MARK_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
    }
  }
  flushTierStrokes(ctx, markTierBuf, markTierLen, gradCache.laneDashWhite, 2.35, 1.55, 0.9)

  drawNavRibbonAt(0.032, 1.68)
}

/**
 * Procedural highway exit / fork fallback when map tiles are unavailable (`mapFolder === null`) and
 * `nav.turn` is `exit-left | exit-right | keep-left | keep-right | slight-left | slight-right`.
 * Renders mainline highway + diverging slip ramp + triangular gore split.
 */
function drawFallbackHighwayFork(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  forkForward: number,
  sideSign: -1 | 1,
  leftLanes: number,
  rightLanes: number,
  laneW: number,
  dashOffset: number,
  spine: RoadSpine,
  gradCache: GradientCache,
  scene: AssistAnalysis,
  drawNavRibbonAt: (upOff: number, halfW: number) => void,
  drawBlindSpotGlow: (laneCenterX: number) => void,
) {
  const mainLeft = -(leftLanes + 0.55) * laneW
  const mainRight = (rightLanes + 0.55) * laneW
  const nearZ = -16
  const farZ = 185
  const taperStartZ = Math.max(-10, forkForward - 26)
  const goreNoseZ = Math.max(8, forkForward + 6)
  const rampW = Math.max(5.6, laneW * 1.65)
  const rampSlope = 0.34 // ~19 deg diverge angle

  const baseEdge = sideSign > 0 ? mainRight : mainLeft
  const rampOuterAt = (z: number): number => {
    if (z <= taperStartZ) return baseEdge
    const dz = z - taperStartZ
    const taperLen = Math.max(12, goreNoseZ - taperStartZ)
    if (dz <= taperLen) {
      const u = dz / taperLen
      return baseEdge + sideSign * rampW * (u * u * (3 - 2 * u))
    }
    return baseEdge + sideSign * (rampW + (dz - taperLen) * rampSlope)
  }
  const rampInnerAt = (z: number): number => {
    const dz = Math.max(0, z - goreNoseZ)
    return baseEdge + sideSign * (0.5 + dz * rampSlope)
  }

  const pts: [number, number][] = []
  const borders = new Set<number>()
  if (sideSign > 0) {
    pts.push([mainLeft, nearZ])
    pts.push([mainLeft, farZ])
    borders.add(pts.length - 1)
    pts.push([mainRight, farZ])
    pts.push([mainRight, goreNoseZ])
    for (let i = 1; i <= 8; i++) {
      const z = goreNoseZ + (farZ - goreNoseZ) * (i / 8)
      pts.push([rampInnerAt(z), z])
    }
    borders.add(pts.length - 1)
    for (let i = 8; i >= 0; i--) {
      const z = taperStartZ + (farZ - taperStartZ) * (i / 8)
      pts.push([rampOuterAt(z), z])
    }
    pts.push([mainRight, nearZ])
    borders.add(pts.length - 1)
  } else {
    pts.push([mainRight, nearZ])
    pts.push([mainRight, farZ])
    borders.add(pts.length - 1)
    pts.push([mainLeft, farZ])
    pts.push([mainLeft, goreNoseZ])
    for (let i = 1; i <= 8; i++) {
      const z = goreNoseZ + (farZ - goreNoseZ) * (i / 8)
      pts.push([rampInnerAt(z), z])
    }
    borders.add(pts.length - 1)
    for (let i = 8; i >= 0; i--) {
      const z = taperStartZ + (farZ - taperStartZ) * (i / 8)
      pts.push([rampOuterAt(z), z])
    }
    pts.push([mainLeft, nearZ])
    borders.add(pts.length - 1)
  }

  const n = pts.length
  if (ensureClipCapacity(n * 2 + 32)) {
    for (let i = 0; i < n; i++) {
      clipAX[i] = pts[i][0]
      clipAZ[i] = pts[i][1]
      clipAF[i] = borders.has(i) ? 1 : 0
    }
    const nNear = clipEgoPolygonPlane(clipAX, clipAZ, clipAF, n, NEAR_FORWARD_CLIP, true, clipBX, clipBZ, clipBF)
    const nClip = clipEgoPolygonPlane(clipBX, clipBZ, clipBF, nNear, FAR_FORWARD_CLIP, false, clipAX, clipAZ, clipAF)

    if (nClip >= 3) {
      edgeTierLen[0] = 0
      edgeTierLen[1] = 0
      edgeTierLen[2] = 0
      ctx.beginPath()
      let pCount = 0
      for (let i = 0; i < nClip; i++) {
        const up = sampleGroundUp(spine, clipAZ[i])
        if (!projectEgoInto(clipAX[i], up, clipAZ[i], w, h, pTmp0)) continue
        projSX[pCount] = pTmp0.x
        projSY[pCount] = pTmp0.y
        projSF[pCount] = clipAF[i]
        if (pCount === 0) ctx.moveTo(pTmp0.x, pTmp0.y)
        else ctx.lineTo(pTmp0.x, pTmp0.y)
        pCount++
      }
      ctx.closePath()
      ctx.fillStyle = gradCache.asphalt
      ctx.fill()

      if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
      if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)

      if (pCount === nClip) {
        for (let i = 0; i < pCount; i++) {
          if (projSF[i] !== 0) continue
          const j = i + 1 < pCount ? i + 1 : 0
          const midF = (clipAZ[i] + clipAZ[j]) * 0.5
          const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
          pushTierSeg(edgeTierBuf, edgeTierLen, EDGE_TIER_CAP, tier, projSX[i], projSY[i], projSX[j], projSY[j])
        }
        flushTierStrokes(ctx, edgeTierBuf, edgeTierLen, gradCache.laneEdge, 2.7, 1.8, 1.05)
      }
    }
  }

  // Continuous mainline lane dashes + gore taper edge dashes
  const dividerOffsets =
    leftLanes === 1 && rightLanes === 0 ? [-laneW * 0.5] : [-laneW * 1.5, -laneW * 0.5, laneW * 0.5]
  markTierLen[0] = 0
  markTierLen[1] = 0
  markTierLen[2] = 0
  for (let oi = 0; oi < dividerOffsets.length; oi++) {
    const ox = dividerOffsets[oi]
    for (let z = -14; z < 176; z += 11.5) {
      const z0 = Math.max(-14, z - dashOffset)
      const z1 = Math.min(176, z0 + 4.2)
      if (z1 <= z0 + 0.5) continue
      const u0 = sampleGroundUp(spine, z0) + 0.03
      const u1 = sampleGroundUp(spine, z1) + 0.03
      if (projectEgoInto(ox, u0, z0, w, h, pTmp0) && projectEgoInto(ox, u1, z1, w, h, pTmp1)) {
        const midF = (z0 + z1) * 0.5
        const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
        pushTierSeg(markTierBuf, markTierLen, MARK_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
      }
    }
  }
  // Short separation dashes across the exit-lane opening mouth before the gore nose
  for (let z = Math.max(-10, taperStartZ + 4); z < goreNoseZ - 1; z += 7.5) {
    const z0 = Math.max(taperStartZ + 2, z - (dashOffset % 7.5))
    const z1 = Math.min(goreNoseZ - 0.5, z0 + 3.0)
    if (z1 <= z0 + 0.4) continue
    const u0 = sampleGroundUp(spine, z0) + 0.03
    const u1 = sampleGroundUp(spine, z1) + 0.03
    if (projectEgoInto(baseEdge, u0, z0, w, h, pTmp0) && projectEgoInto(baseEdge, u1, z1, w, h, pTmp1)) {
      const midF = (z0 + z1) * 0.5
      const tier = midF < 45 ? 0 : midF < 105 ? 1 : 2
      pushTierSeg(markTierBuf, markTierLen, MARK_TIER_CAP, tier, pTmp0.x, pTmp0.y, pTmp1.x, pTmp1.y)
    }
  }
  flushTierStrokes(ctx, markTierBuf, markTierLen, gradCache.laneDashWhite, 2.35, 1.55, 0.9)

  drawNavRibbonAt(0.032, 1.68)
}

export const AssistCanvas = memo(function AssistCanvas({ state, preview = false }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stateRef = useRef(state)
  const smoothRef = useRef<Map<number, SmoothedVeh>>(new Map())
  const kickRef = useRef<(() => void) | null>(null)
  const spineRef = useRef(createRoadSpine())
  const routeCacheRef = useRef(createLocalRouteCache())
  const motionRef = useRef(createRoadMotionEstimator())
  const tileVersionRef = useRef(0)
  const tileCacheRef = useRef<AssistMapTileCache | null>(null)

  useEffect(() => {
    stateRef.current = state
    if (!preview && tileCacheRef.current) {
      const devDemo = getDevAssistDemoKind()
      if (devDemo) {
        // Synthetic demo scene is set once on mount for ?assistDemo=tjunction|crossroad
      } else if (isInHost() && state.gameRunning) {
        tileCacheRef.current.setMap(state.mapFolder, state.mapBuilt)
      } else {
        tileCacheRef.current.setMap(null, null)
      }
    }
    kickRef.current?.()
  }, [state, preview])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const tileCache = new AssistMapTileCache(() => {
      tileVersionRef.current++
      kickRef.current?.()
    })
    tileCacheRef.current = tileCache
    const initial = stateRef.current
    const devDemo = !preview ? getDevAssistDemoKind() : null
    if (devDemo) {
      tileCache.setSyntheticSnapshot(buildSyntheticJunctionSnapshot(devDemo, initial.telemetry.x, initial.telemetry.z))
    } else if (!preview && isInHost() && initial.gameRunning) {
      tileCache.setMap(initial.mapFolder, initial.mapBuilt)
    }

    let rafId = 0
    let dashOffset = 0
    let travelDist = 0
    let lastTs = performance.now()
    let lastDrawTs = 0
    let pausedDrawnKey = ''
    let gradCache: GradientCache | null = null
    let camBack = CAM_BACK
    let camHeight = CAM_HEIGHT
    let camPitch = CAM_PITCH
    let navRibbonAlpha = preview ? 1 : 0

    const schedule = () => {
      if (rafId !== 0 || document.hidden) return
      rafId = requestAnimationFrame(render)
    }

    const cancel = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const render = (ts: number) => {
      rafId = 0
      if (document.hidden) return

      const s = stateRef.current
      const t = s.telemetry
      const frameBudget = s.lite ? LITE_FRAME_MS : NORMAL_FRAME_MS

      // Enforce 60fps (normal) / 30fps (Lite) cap when running live.
      if (!preview && lastDrawTs > 0 && ts - lastDrawTs < frameBudget) {
        schedule()
        return
      }

      const dt = Math.min(0.1, Math.max(0.001, (ts - lastTs) / 1000))
      lastTs = ts
      lastDrawTs = ts

      const baseW = preview ? 720 : Math.max(800, Math.round(s.profile.width || 1600))
      const baseH = preview ? 270 : Math.max(400, Math.round(s.profile.height || 600))
      const liteScale = !preview && s.lite ? 0.75 : 1
      const w = Math.round(baseW * liteScale)
      const h = Math.round(baseH * liteScale)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gradCache = null
      }

      if (!t.paused) {
        const stepM = (t.speed || 0) * dt
        dashOffset = (((dashOffset + stepM) % 12) + 12) % 12
        travelDist += stepM
        pausedDrawnKey = ''
      }

      // Smooth speed-adaptive lookahead camera (live only; preview stays deterministic)
      if (!preview) {
        const targetCam = targetDynamicCameraForSpeed(t.speed || 0)
        const camLerp = Math.min(1, dt * 2.6)
        camBack += (targetCam.back - camBack) * camLerp
        camHeight += (targetCam.height - camHeight) * camLerp
        camPitch += (targetCam.pitch - camPitch) * camLerp
        setDynamicCamera(camBack, camHeight, camPitch)
      } else {
        resetDynamicCamera()
      }

      // Query real exported map vector tiles around ego truck (zero alloc on cache hits).
      const mapSnap = !preview ? tileCache.queryAround(t.x, t.z) : null
      const hasRealTiles = Boolean(mapSnap?.hasSurfaceTiles)

      // Measure real-tile left/right lane markings once per frame for both lane-center ribbon snapping and LDW.
      const navTurn = s.nav?.turn ?? null
      const navDistToTurn = typeof s.nav?.distanceToTurn === 'number' ? s.nav.distanceToTurn : null
      const inNearJunction = Boolean(
        (navTurn === 'roundabout' || navTurn === 'left' || navTurn === 'right') &&
        navDistToTurn !== null &&
        navDistToTurn < 45,
      )
      const hasLaneBracket =
        hasRealTiles && mapSnap ? measureEgoLaneBracketInto(t.x, t.z, t.heading, s.isAts, mapSnap.roadTiles) : false

      // Build 3D arc-length ego road spine (GPS Hermite/junction spline + node heights, or yaw-rate/steering arc).
      const spine = spineRef.current
      buildRoadSpineInto(spine, routeCacheRef.current, motionRef.current, {
        px: t.x,
        py: t.y,
        pz: t.z,
        headingTurns: t.heading,
        pitchTurns: t.pitch || 0,
        speed: t.speed || 0,
        steering: t.steering ?? 0,
        dt,
        paused: t.paused,
        routeId: s.routeId,
        routeNodes: s.routeNodes,
        routePaths: s.routePaths,
        routeShifts: s.routeShifts,
        routeNext: s.routeNext,
        snapSmoothing: preview,
        worldAligned: hasRealTiles,
        laneCenterInEgoRight: hasLaneBracket ? laneBracketTmp.laneCenterInEgoRight : null,
        navTurn,
        navDistanceToTurn: navDistToTurn,
      })

      // Crest occlusion pass: detect if the road dips behind a closer hilltop crest so far segments hide naturally.
      // Only trigger while the spine is still advancing away from the camera (`czk > prevCz + 0.05`) so 180-270 deg
      // roundabouts and cloverleaf loop ramps curving back toward the camera on flat ground are never truncated.
      let minScreenY = Infinity
      let prevScreenY = Infinity
      let prevS = spine.s[0]
      let prevCz = spine.cz[0]
      let visibleMaxS = spine.s[spine.length - 1]
      for (let k = 0; k < spine.length; k++) {
        const sk = spine.s[k]
        const czk = spine.cz[k]
        if (!projectEgoInto(spine.cx[k], spine.cy[k], czk, w, h, pTmp0)) continue
        const advancing = k === 0 || czk > prevCz + 0.05
        if (sk > 6 && advancing && pTmp0.y > minScreenY + 0.75) {
          const denom = pTmp0.y - prevScreenY
          const frac = denom > 1e-4 ? Math.max(0, Math.min(1, (minScreenY - prevScreenY) / denom)) : 0
          visibleMaxS = prevS + (sk - prevS) * frac
          break
        }
        if (advancing && pTmp0.y < minScreenY) minScreenY = pTmp0.y
        prevScreenY = pTmp0.y
        prevS = sk
        prevCz = czk
      }
      spine.maxVisibleS = visibleMaxS

      const farTipY = Number.isFinite(minScreenY) ? minScreenY : computeHorizonY(w, h)
      const farFadeY = Math.max(0, Math.min(h * 0.45, Math.floor((farTipY - 2) / 8) * 8))

      const night = t.lowBeam || t.highBeam
      const wetRoad = Boolean(s.weather?.now === 'rain' || (s.weather?.wetness ?? 0) > 0.25)
      const blinkOn = ts % 640 < 340
      const accent = resolveEffectiveAccent(s.settings, s.truck) || '#0A84FF'
      if (
        !gradCache ||
        gradCache.ctx !== ctx ||
        gradCache.w !== w ||
        gradCache.h !== h ||
        gradCache.accent !== accent ||
        gradCache.farFadeY !== farFadeY
      ) {
        gradCache = buildGradientCache(ctx, w, h, accent, farFadeY)
      }

      // 1. Pure optical black canvas with whisper-quiet horizon mist
      ctx.fillStyle = night ? gradCache.bgNight : gradCache.bgDay
      ctx.fillRect(0, 0, w, h)

      // Live mode reads directly from assistLiveRef (zero React re-renders on 50-80Hz assist updates).
      const useLiveRef = !preview && (assistLiveRef.version > 0 || s.traffic.length === 0)
      const liveTraffic = useLiveRef ? assistLiveRef.traffic : s.traffic
      const liveNearby = useLiveRef ? assistLiveRef.nearbyPlayers : s.nearbyPlayers
      const liveSemaphores = useLiveRef ? assistLiveRef.semaphores : s.semaphores

      const wantLeftSignal = Boolean(t.leftBlinker && !t.rightBlinker)
      const wantRightSignal = Boolean(t.rightBlinker && !t.leftBlinker)
      const scene = analyzeAssistScene(
        t.x,
        t.z,
        t.heading,
        liveTraffic,
        liveNearby,
        liveSemaphores,
        spine,
        t.y,
        wantLeftSignal,
        wantRightSignal,
      )
      const laneW = hasLaneBracket ? Math.max(3.4, Math.min(4.65, laneBracketTmp.laneWidth)) : hasRealTiles ? 4.35 : 3.7

      // 2. Whisper-quiet far-side urban silhouettes (only in procedural fallback so they never sit on real cross-roads)
      if (s.settings.showAssistBuildings && !hasRealTiles) {
        const spacing = 36
        const phase = (((travelDist * 0.6) % spacing) + spacing) % spacing
        const bldgOffset = 23.5
        for (let z = 148; z >= 32; z -= spacing) {
          const f = z - phase
          if (f < 26 || f > visibleMaxS) continue
          const fade = Math.max(0, Math.min(1, (144 - f) / 96)) * 0.015
          bldgPal.roof = `rgba(255,255,255,${(fade * 1.25).toFixed(3)})`
          bldgPal.side = `rgba(255,255,255,${(fade * 0.85).toFixed(3)})`
          bldgPal.rear = `rgba(255,255,255,${fade.toFixed(3)})`
          bldgPal.front = `rgba(255,255,255,${(fade * 0.7).toFixed(3)})`
          for (let side = -1; side <= 1; side += 2) {
            const sideDist = side < 0 ? -bldgOffset - laneW : side * bldgOffset
            if (!sampleRoadSpineInto(spine, f, sideDist, sTmp0)) continue
            const bh = 3.2 + (Math.abs(Math.floor(z * 1.7 + side * 5)) % 3) * 1.4
            drawSculptedPrism(
              ctx,
              sTmp0.right,
              sTmp0.forward,
              sTmp0.up,
              sTmp0.up + bh,
              1.9,
              3.8,
              sTmp0.yaw,
              w,
              h,
              bldgPal,
              false,
              sTmp0.up,
            )
          }
        }
      }

      // Helper: fills a continuous ribbon along the spine from s = -14 m up to min(visibleMaxS, maxS).
      const fillSpineRibbon = (
        leftOff: number,
        rightOff: number,
        upOff: number,
        fill: CanvasGradient | string,
        maxS = visibleMaxS,
      ) => {
        const limitS = Math.min(visibleMaxS, maxS)
        if (limitS <= spine.s[0] + 1) return
        let count = 0
        for (let k = 0; k < spine.length; k++) {
          const sk = spine.s[k]
          if (sk > limitS) break
          const cx = spine.cx[k]
          const cy = spine.cy[k] + upOff
          const cz = spine.cz[k]
          const nx = spine.nx[k]
          const nz = spine.nz[k]
          if (
            projectEgoInto(cx + nx * leftOff, cy, cz + nz * leftOff, w, h, pTmp0) &&
            projectEgoInto(cx + nx * rightOff, cy, cz + nz * rightOff, w, h, pTmp1)
          ) {
            stripLX[count] = pTmp0.x
            stripLY[count] = pTmp0.y
            stripRX[count] = pTmp1.x
            stripRY[count] = pTmp1.y
            count++
          }
        }
        if (limitS < spine.s[spine.length - 1] && count < MAX_SPINE_SAMPLES) {
          if (
            sampleRoadSpineInto(spine, limitS, leftOff, sTmp0) &&
            sampleRoadSpineInto(spine, limitS, rightOff, sTmp1) &&
            projectEgoInto(sTmp0.right, sTmp0.up + upOff, sTmp0.forward, w, h, pTmp0) &&
            projectEgoInto(sTmp1.right, sTmp1.up + upOff, sTmp1.forward, w, h, pTmp1)
          ) {
            stripLX[count] = pTmp0.x
            stripLY[count] = pTmp0.y
            stripRX[count] = pTmp1.x
            stripRY[count] = pTmp1.y
            count++
          }
        }
        if (count > 2) {
          ctx.fillStyle = fill
          fillRibbonStrip(ctx, count)
        }
      }

      // 3-6. Road deck, curbs, lane markings & blue navigation path
      const drawBlindSpotGlow = (laneCenterX: number) => {
        let count = 0
        const maxBlindS = Math.min(20, visibleMaxS)
        for (let i = 0; i <= 14; i++) {
          const fs = -12 + (i / 14) * (maxBlindS + 12)
          if (
            sampleRoadSpineInto(spine, fs, laneCenterX - laneW * 0.46, sTmp0) &&
            sampleRoadSpineInto(spine, fs, laneCenterX + laneW * 0.46, sTmp1) &&
            projectEgoInto(sTmp0.right, sTmp0.up + 0.02, sTmp0.forward, w, h, pTmp0) &&
            projectEgoInto(sTmp1.right, sTmp1.up + 0.02, sTmp1.forward, w, h, pTmp1)
          ) {
            stripLX[count] = pTmp0.x
            stripLY[count] = pTmp0.y
            stripRX[count] = pTmp1.x
            stripRY[count] = pTmp1.y
            count++
          }
        }
        if (count > 2) {
          ctx.fillStyle = gradCache!.blindSpot
          fillRibbonStrip(ctx, count)
        }
      }

      const hasNavPath = Boolean(s.nav?.active || t.navigationDistance > 50)
      const isReversing = t.gear < 0 || t.speed < -0.25
      const isOnRealRoad =
        hasRealTiles && mapSnap ? isPointOnAnyDrivableRoad(t.x, t.z, mapSnap.surfaceTiles, mapSnap.roadTiles) : true
      const wantNavRibbon = shouldShowNavRibbon({
        hasNavPath,
        isReversing,
        routeWeight: spine.routeWeight,
        routeEndS: spine.routeEndS,
        hasRealTiles,
        isOnRealRoad,
        preview,
      })
      if (preview) {
        navRibbonAlpha = wantNavRibbon ? 1 : 0
      } else {
        const targetAlpha = wantNavRibbon ? 1 : 0
        const fadeStep = 1 - Math.exp(-dt / 0.14)
        navRibbonAlpha += (targetAlpha - navRibbonAlpha) * fadeStep
        if (Math.abs(targetAlpha - navRibbonAlpha) < 0.008) navRibbonAlpha = targetAlpha
      }

      const drawNavRibbonAt = (upOff: number, halfW: number) => {
        if (navRibbonAlpha <= 0.01) return
        const navMaxS = preview ? visibleMaxS : Math.min(visibleMaxS, spine.routeEndS)
        if (navMaxS <= 1.5) return
        const prevAlpha = ctx.globalAlpha
        ctx.globalAlpha = prevAlpha * navRibbonAlpha
        fillSpineRibbon(-halfW, halfW, upOff, gradCache!.navRibbon, navMaxS)
        ctx.globalAlpha = prevAlpha
      }

      if (hasRealTiles && mapSnap) {
        // Real exported ETS2/ATS vector tiles: exact T/4-way intersections, true 2/3/4-lane widths,
        // rounded corner fillets, all-direction cross-roads, overpasses, and world-aligned blue nav path.
        drawRealRoadNetwork(
          ctx,
          w,
          h,
          t.x,
          t.z,
          t.heading,
          s.isAts,
          spine,
          gradCache,
          scene,
          mapSnap.surfaceTiles,
          mapSnap.roadTiles,
          drawNavRibbonAt,
          drawBlindSpotGlow,
          laneW,
        )
      } else {
        // Procedural fallback (unprepared map / demo / preview):
        // Dynamically infers 2-lane vs 4-lane layout and renders roundabout / highway fork / T-junction aprons.
        const { leftLanes, rightLanes } = inferFallbackLaneLayout(s)
        const navTurnKind = s.nav?.turn
        const navDist = typeof s.nav?.distanceToTurn === 'number' ? s.nav.distanceToTurn : null
        const isRoundabout = navTurnKind === 'roundabout' && navDist !== null && navDist >= 4 && navDist <= 135
        const isForkLeft = navTurnKind === 'exit-left' || navTurnKind === 'keep-left' || navTurnKind === 'slight-left'
        const isForkRight =
          navTurnKind === 'exit-right' || navTurnKind === 'keep-right' || navTurnKind === 'slight-right'
        const isHighwayFork = (isForkLeft || isForkRight) && navDist !== null && navDist >= 4 && navDist <= 145
        const sharpTurn = !isRoundabout && !isHighwayFork ? detectSharpRouteTurn(spine) : null
        const isNavTurn =
          navTurnKind === 'left' ||
          navTurnKind === 'right' ||
          navTurnKind === 'sharp-left' ||
          navTurnKind === 'sharp-right'
        const navTurnDist = isNavTurn && navDist !== null && navDist >= 4 && navDist <= 115 ? navDist : null
        const junctionForward = sharpTurn ? sharpTurn.forward : navTurnDist

        if (isRoundabout && navDist !== null) {
          drawFallbackRoundabout(
            ctx,
            w,
            h,
            navDist,
            leftLanes,
            rightLanes,
            laneW,
            dashOffset,
            spine,
            gradCache,
            scene,
            drawNavRibbonAt,
            drawBlindSpotGlow,
          )
        } else if (isHighwayFork && navDist !== null) {
          drawFallbackHighwayFork(
            ctx,
            w,
            h,
            navDist,
            isForkRight ? 1 : -1,
            leftLanes,
            rightLanes,
            laneW,
            dashOffset,
            spine,
            gradCache,
            scene,
            drawNavRibbonAt,
            drawBlindSpotGlow,
          )
        } else if (junctionForward !== null) {
          drawFallbackJunctionRoad(
            ctx,
            w,
            h,
            junctionForward,
            leftLanes,
            rightLanes,
            laneW,
            s.isAts,
            dashOffset,
            spine,
            gradCache,
            scene,
            drawNavRibbonAt,
            drawBlindSpotGlow,
          )
        } else {
          const leftRoadEdge = -(leftLanes + 0.55) * laneW
          const rightRoadEdge = (rightLanes + 0.55) * laneW
          fillSpineRibbon(leftRoadEdge, rightRoadEdge, 0, gradCache.asphalt)

          if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
          if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)

          drawNavRibbonAt(0.025, laneW * 0.45)

          const strokeSolidBand = (offsets: readonly number[], grad: CanvasGradient, baseWidth: number) => {
            ctx.lineCap = 'round'
            ctx.lineJoin = 'round'
            ctx.strokeStyle = grad
            for (let b = 0; b < BAND_BOUNDS.length; b++) {
              const band = BAND_BOUNDS[b]
              const bandMax = Math.min(band.maxS, visibleMaxS)
              if (bandMax <= band.minS) continue
              ctx.globalAlpha = band.alpha
              ctx.lineWidth = Math.max(0.85, baseWidth * band.widthScale)
              ctx.beginPath()
              const segs = 14
              for (let oi = 0; oi < offsets.length; oi++) {
                const offsetX = offsets[oi]
                let started = false
                for (let i = 0; i <= segs; i++) {
                  const fs = band.minS + (i / segs) * (bandMax - band.minS)
                  if (
                    !sampleRoadSpineInto(spine, fs, offsetX, sTmp0) ||
                    !projectEgoInto(sTmp0.right, sTmp0.up + 0.03, sTmp0.forward, w, h, pTmp0)
                  ) {
                    started = false
                    continue
                  }
                  if (!started) {
                    ctx.moveTo(pTmp0.x, pTmp0.y)
                    started = true
                  } else {
                    ctx.lineTo(pTmp0.x, pTmp0.y)
                  }
                }
              }
              ctx.stroke()
            }
            ctx.globalAlpha = 1
          }

          const strokeDashedBand = (offsets: readonly number[], grad: CanvasGradient, baseWidth: number) => {
            ctx.lineCap = 'round'
            ctx.lineJoin = 'round'
            ctx.strokeStyle = grad
            for (let b = 0; b < BAND_BOUNDS.length; b++) {
              const band = BAND_BOUNDS[b]
              const bandMax = Math.min(band.maxS, visibleMaxS)
              if (bandMax <= band.minS) continue
              ctx.globalAlpha = band.alpha
              ctx.lineWidth = Math.max(0.85, baseWidth * band.widthScale)
              ctx.beginPath()
              for (let fwd = -14; fwd < 176; fwd += 12) {
                const s0 = fwd - dashOffset
                const s1 = Math.min(s0 + 4.4, visibleMaxS)
                if (s1 < -14 || s1 <= s0 + 0.4) continue
                const sMid = (s0 + s1) * 0.5
                if (sMid < band.minS || sMid >= bandMax) continue
                const sStart = Math.max(-14, s0)
                const sHalf = (sStart + s1) * 0.5
                for (let oi = 0; oi < offsets.length; oi++) {
                  const offsetX = offsets[oi]
                  if (
                    sampleRoadSpineInto(spine, sStart, offsetX, sTmp0) &&
                    sampleRoadSpineInto(spine, sHalf, offsetX, sTmp1) &&
                    sampleRoadSpineInto(spine, s1, offsetX, sTmp2) &&
                    projectEgoInto(sTmp0.right, sTmp0.up + 0.03, sTmp0.forward, w, h, pTmp0) &&
                    projectEgoInto(sTmp1.right, sTmp1.up + 0.03, sTmp1.forward, w, h, pTmp1) &&
                    projectEgoInto(sTmp2.right, sTmp2.up + 0.03, sTmp2.forward, w, h, pTmp2)
                  ) {
                    ctx.moveTo(pTmp0.x, pTmp0.y)
                    ctx.lineTo(pTmp1.x, pTmp1.y)
                    ctx.lineTo(pTmp2.x, pTmp2.y)
                  }
                }
              }
              ctx.stroke()
            }
            ctx.globalAlpha = 1
          }

          const outerEdges = [-(leftLanes + 0.5) * laneW, (rightLanes + 0.5) * laneW]
          if (leftLanes === 1 && rightLanes === 0) {
            // 2-lane road: 2 outer white curbs + 1 center divider only
            strokeSolidBand(outerEdges, gradCache.laneEdge, 2.8)
            if (s.isAts) {
              strokeSolidBand([-laneW * 0.5], gradCache.laneYellowPrimary, 2.5)
              strokeSolidBand([-laneW * 0.5 - 0.2], gradCache.laneYellowSecondary, 2.1)
            } else {
              strokeDashedBand([-laneW * 0.5], gradCache.laneDashWhite, 2.5)
            }
          } else if (s.isAts) {
            strokeSolidBand(outerEdges, gradCache.laneEdge, 2.8)
            strokeSolidBand([-laneW * 0.5], gradCache.laneYellowPrimary, 2.6)
            strokeSolidBand([-laneW * 0.5 - 0.2], gradCache.laneYellowSecondary, 2.2)
            strokeDashedBand([-laneW * 1.5, laneW * 0.5], gradCache.laneDashWhite, 2.4)
          } else {
            strokeSolidBand([outerEdges[0], -laneW * 0.5, outerEdges[1]], gradCache.laneEdge, 2.8)
            strokeDashedBand([-laneW * 1.5, laneW * 0.5], gradCache.laneDashWhite, 2.5)
          }
        }
      }

      // 6.5 ADAS Road Overlays: rain sheen, blind-spot blinker escalation, lane-change guide, ACC/FCW chevrons & LDW
      const egoSpeedMs = Math.abs(t.speed || 0)
      const playerBraking = Boolean(t.lightBrake || (t.effectiveBrake ?? 0) > 0.05)
      const egoLeftBlink = Boolean(t.leftBlinker && !t.hazardWarning)
      const egoRightBlink = Boolean(t.rightBlinker && !t.hazardWarning)
      const leftBlindConflict = egoLeftBlink && scene.leftBlindSpot
      const rightBlindConflict = egoRightBlink && scene.rightBlindSpot
      const leadGapM = scene.leadVehicle
        ? Math.max(0.5, (scene.leadVehicle.roadS ?? scene.leadVehicle.forward) - 3.2 - scene.leadVehicle.length * 0.5)
        : null
      const fcwLevel: FcwLevel =
        scene.leadVehicle && leadGapM !== null
          ? computeFcwLevel(egoSpeedMs, scene.leadVehicle.speed, leadGapM, playerBraking)
          : 'none'

      // Wet-road specular sheen in rain (only on real roads / forward driving, never shooting across yard walls)
      if (wetRoad && isOnRealRoad && !isReversing && visibleMaxS > 10) {
        fillSpineRibbon(
          -laneW * 0.42,
          laneW * 0.42,
          0.018,
          night ? 'rgba(120, 168, 224, 0.065)' : 'rgba(175, 205, 238, 0.055)',
        )
      }

      // Escalated pulsing blind-spot warning when driver signals into an occupied adjacent lane
      if ((leftBlindConflict || rightBlindConflict) && blinkOn) {
        const sideOffset = leftBlindConflict ? -laneW : laneW
        fillSpineRibbon(sideOffset - laneW * 0.48, sideOffset + laneW * 0.48, 0.036, 'rgba(255, 59, 48, 0.34)')
      }

      // Curving safe lane-change guidance ribbon when signaling into an open adjacent lane
      if (!t.hazardWarning && egoSpeedMs > 4.0) {
        const lcDir = egoLeftBlink && !scene.leftBlindSpot ? -1 : egoRightBlink && !scene.rightBlindSpot ? 1 : 0
        if (lcDir !== 0 && visibleMaxS > 18) {
          let count = 0
          const maxLcS = Math.min(48, visibleMaxS)
          for (let i = 0; i <= 14; i++) {
            const u = i / 14
            const fs = 5.5 + u * (maxLcS - 5.5)
            // Smooth S-curve shifting from ego center to target adjacent lane center
            const shift = lcDir * laneW * (u * u * (3 - 2 * u))
            const halfBand = 0.72 * (1 - u * 0.35)
            if (
              sampleRoadSpineInto(spine, fs, shift - halfBand, sTmp0) &&
              sampleRoadSpineInto(spine, fs, shift + halfBand, sTmp1) &&
              projectEgoInto(sTmp0.right, sTmp0.up + 0.038, sTmp0.forward, w, h, pTmp0) &&
              projectEgoInto(sTmp1.right, sTmp1.up + 0.038, sTmp1.forward, w, h, pTmp1)
            ) {
              stripLX[count] = pTmp0.x
              stripLY[count] = pTmp0.y
              stripRX[count] = pTmp1.x
              stripRY[count] = pTmp1.y
              count++
            }
          }
          if (count > 2) {
            ctx.fillStyle = blinkOn ? 'rgba(94, 212, 255, 0.24)' : 'rgba(94, 212, 255, 0.14)'
            fillRibbonStrip(ctx, count)
          }
        }
      }

      // ACC time-gap / FCW ground distance arcs between ego nose and lead vehicle
      if (scene.leadVehicle && leadGapM !== null && (t.cruiseControlSpeed > 0.5 || fcwLevel !== 'none')) {
        const leadTailS = Math.min(
          visibleMaxS - 2,
          (scene.leadVehicle.roadS ?? scene.leadVehicle.forward) - scene.leadVehicle.length * 0.5 - 1.2,
        )
        if (leadTailS > 8) {
          const arcColor =
            fcwLevel === 'danger'
              ? blinkOn
                ? 'rgba(255, 69, 58, 0.92)'
                : 'rgba(255, 69, 58, 0.45)'
              : fcwLevel === 'caution'
                ? 'rgba(255, 159, 10, 0.72)'
                : 'rgba(96, 196, 255, 0.48)'
          ctx.strokeStyle = arcColor
          ctx.lineCap = 'round'
          const numArcs = fcwLevel !== 'none' ? 3 : 2
          for (let a = 1; a <= numArcs; a++) {
            const fs = 6.5 + (a / (numArcs + 0.6)) * (leadTailS - 6.5)
            const halfW = 1.15
            if (
              sampleRoadSpineInto(spine, fs, -halfW, sTmp0) &&
              sampleRoadSpineInto(spine, fs + 0.9, 0, sTmp1) &&
              sampleRoadSpineInto(spine, fs, halfW, sTmp2) &&
              projectEgoInto(sTmp0.right, sTmp0.up + 0.045, sTmp0.forward, w, h, pTmp0) &&
              projectEgoInto(sTmp1.right, sTmp1.up + 0.045, sTmp1.forward, w, h, pTmp1) &&
              projectEgoInto(sTmp2.right, sTmp2.up + 0.045, sTmp2.forward, w, h, pTmp2)
            ) {
              ctx.lineWidth = fcwLevel === 'danger' ? 3.8 : 2.6
              ctx.beginPath()
              ctx.moveTo(pTmp0.x, pTmp0.y)
              ctx.lineTo(pTmp1.x, pTmp1.y)
              ctx.lineTo(pTmp2.x, pTmp2.y)
              ctx.stroke()
            }
          }
        }
      }

      // LDW (Lane Departure Warning) reusing the real-tile lane bracket measured above
      let ldwSide: 'left' | 'right' | null = null
      if ((s.settings.showAssistLdw ?? true) && hasLaneBracket && !inNearJunction && egoSpeedMs >= 15.2) {
        ldwSide = evaluateLdw(
          true,
          egoSpeedMs,
          Boolean(t.leftBlinker),
          Boolean(t.rightBlinker),
          Boolean(t.hazardWarning),
          false,
          laneBracketTmp.egoOffsetFromLaneCenter,
          laneBracketTmp.laneWidth,
        )
      }
      if (ldwSide) {
        const lineOffset = ldwSide === 'left' ? -laneW * 0.48 : laneW * 0.48
        ctx.strokeStyle = blinkOn ? '#FF9F0A' : 'rgba(255, 159, 10, 0.45)'
        ctx.lineWidth = 4.2
        ctx.lineCap = 'round'
        ctx.beginPath()
        let started = false
        const maxLdwS = Math.min(54, visibleMaxS)
        for (let i = 0; i <= 14; i++) {
          const fs = 2 + (i / 14) * (maxLdwS - 2)
          if (
            sampleRoadSpineInto(spine, fs, lineOffset, sTmp0) &&
            projectEgoInto(sTmp0.right, sTmp0.up + 0.042, sTmp0.forward, w, h, pTmp0)
          ) {
            if (!started) {
              ctx.moveTo(pTmp0.x, pTmp0.y)
              started = true
            } else {
              ctx.lineTo(pTmp0.x, pTmp0.y)
            }
          }
        }
        ctx.stroke()
      }

      // 7. Reverse trajectory guide arcs hugging sloped ground behind cab
      if (t.gear < 0 || t.speed < -0.25) {
        const traj = reverseTrajectory(t.steering || 0)
        ctx.strokeStyle = '#FF9F0A'
        ctx.lineWidth = 2.6
        ctx.lineCap = 'round'
        ctx.beginPath()
        for (const curve of [traj.left, traj.right]) {
          let started = false
          for (let i = 0; i < curve.length; i++) {
            const pt = curve[i]
            const revY = sampleRoadSpineInto(spine, pt.forward, 0, sTmp0) ? sTmp0.up : 0
            if (!projectEgoInto(pt.right, revY + 0.04, pt.forward, w, h, pTmp0)) continue
            if (!started) {
              ctx.moveTo(pTmp0.x, pTmp0.y)
              started = true
            } else {
              ctx.lineTo(pTmp0.x, pTmp0.y)
            }
          }
        }
        ctx.stroke()
      }

      // 8. Traffic light ahead + crisp curve-normal stop line + red-light braking hint
      const redLightHint = evaluateRedLightBrakeHint(
        scene.aheadSemaphore?.state,
        scene.aheadSemaphore ? (scene.aheadSemaphore.roadS ?? scene.aheadSemaphore.forward) : null,
        egoSpeedMs,
        playerBraking,
      )
      if (s.settings.showAssistTrafficLights && scene.aheadSemaphore) {
        const primarySem = scene.aheadSemaphore
        const heads = scene.aheadSemaphores.length > 0 ? scene.aheadSemaphores : [primarySem]
        const semS = primarySem.roadS ?? primarySem.forward
        if (semS <= visibleMaxS + 4) {
          const primaryRed = primarySem.state === 1 || primarySem.state === 2
          const primaryAmber = primarySem.state === 0 || primarySem.state === 2

          if (
            (primaryRed || primaryAmber) &&
            sampleRoadSpineInto(spine, semS, -laneW * 0.5, sTmp0) &&
            sampleRoadSpineInto(spine, semS, laneW * 0.5, sTmp1) &&
            projectEgoInto(sTmp0.right, sTmp0.up + 0.05, sTmp0.forward, w, h, pTmp0) &&
            projectEgoInto(sTmp1.right, sTmp1.up + 0.05, sTmp1.forward, w, h, pTmp1)
          ) {
            if (redLightHint && blinkOn) {
              ctx.strokeStyle = 'rgba(255, 69, 58, 0.35)'
              ctx.lineWidth = 14
              ctx.lineCap = 'round'
              ctx.beginPath()
              ctx.moveTo(pTmp0.x, pTmp0.y)
              ctx.lineTo(pTmp1.x, pTmp1.y)
              ctx.stroke()
            }
            ctx.strokeStyle = primaryRed ? '#FF453A' : '#FF9F0A'
            ctx.lineWidth = redLightHint ? 5.2 : 4
            ctx.lineCap = 'round'
            ctx.beginPath()
            ctx.moveTo(pTmp0.x, pTmp0.y)
            ctx.lineTo(pTmp1.x, pTmp1.y)
            ctx.stroke()
          }

          let avgRight = 0
          let avgForward = 0
          let avgGroundY = 0
          for (let hi = 0; hi < heads.length; hi++) {
            avgRight += heads[hi].right
            avgForward += heads[hi].forward
            avgGroundY += heads[hi].groundY ?? 0
          }
          avgRight /= heads.length
          avgForward /= heads.length
          avgGroundY /= heads.length

          if (
            projectEgoInto(avgRight, avgGroundY, avgForward, w, h, pTmp0) &&
            projectEgoInto(avgRight, avgGroundY + 5.4, avgForward, w, h, pTmp1)
          ) {
            const boxW = Math.max(12, pTmp1.scale * 0.68)
            const boxH = boxW * 2.25
            const multi = heads.length > 1
            const gap = Math.max(4, boxW * 0.42)
            const step = boxW + gap
            const startX = pTmp1.x - (heads.length - 1) * step * 0.5
            const topY = pTmp1.y

            // Vertical support pole + horizontal gantry bar when multiple heads sit side-by-side
            ctx.strokeStyle = 'rgba(235, 235, 245, 0.32)'
            ctx.lineWidth = Math.max(1.2, pTmp1.scale * 0.1)
            ctx.beginPath()
            ctx.moveTo(pTmp0.x, pTmp0.y)
            ctx.lineTo(pTmp1.x, topY)
            if (multi) {
              ctx.moveTo(startX, topY)
              ctx.lineTo(startX + (heads.length - 1) * step, topY)
            }
            ctx.stroke()

            const r = boxW * 0.27
            const arrowSize = Math.max(7, boxW * 0.58)
            const timerFontSize = Math.max(11, Math.round(boxW * 0.82))

            for (let hi = 0; hi < heads.length; hi++) {
              const head = heads[hi]
              const hx = startX + hi * step
              const isRed = head.state === 1 || head.state === 2
              const isAmber = head.state === 0 || head.state === 2
              const isGreen = head.state === 3
              const accent = isRed ? '#FF453A' : isAmber ? '#FF9F0A' : isGreen ? '#30D158' : '#E5E7EB'
              const seconds = Math.max(0, Math.ceil(head.countdown))
              const urgent = seconds > 0 && seconds <= 3
              const showDir = multi || head.direction !== 'straight'

              ctx.fillStyle = '#141416'
              ctx.strokeStyle = urgent && blinkOn ? accent : 'rgba(255,255,255,0.24)'
              ctx.lineWidth = urgent && blinkOn ? 2 : 1.2
              ctx.beginPath()
              ctx.roundRect(hx - boxW / 2, topY - boxH / 2, boxW, boxH, 5)
              ctx.fill()
              ctx.stroke()

              ctx.fillStyle = isRed ? '#FF453A' : 'rgba(255,255,255,0.10)'
              ctx.beginPath()
              ctx.arc(hx, topY - boxH * 0.3, r, 0, TWO_PI)
              ctx.fill()

              ctx.fillStyle = isAmber ? '#FF9F0A' : 'rgba(255,255,255,0.10)'
              ctx.beginPath()
              ctx.arc(hx, topY, r, 0, TWO_PI)
              ctx.fill()

              ctx.fillStyle = isGreen ? '#30D158' : 'rgba(255,255,255,0.10)'
              ctx.beginPath()
              ctx.arc(hx, topY + boxH * 0.3, r, 0, TWO_PI)
              ctx.fill()

              let labelBaseY = topY - boxH * 0.62
              if (showDir) {
                const ay = topY - boxH * 0.5 - arrowSize * 0.85
                const hs = arrowSize * 0.44
                ctx.strokeStyle = accent
                ctx.lineWidth = Math.max(1.5, boxW * 0.13)
                ctx.lineCap = 'round'
                ctx.lineJoin = 'round'
                ctx.beginPath()
                if (head.direction === 'left') {
                  ctx.moveTo(hx + hs * 0.45, ay + hs)
                  ctx.lineTo(hx + hs * 0.45, ay - hs * 0.1)
                  ctx.lineTo(hx - hs * 0.85, ay - hs * 0.1)
                  ctx.moveTo(hx - hs * 0.2, ay - hs * 0.72)
                  ctx.lineTo(hx - hs * 0.85, ay - hs * 0.1)
                  ctx.lineTo(hx - hs * 0.2, ay + hs * 0.52)
                } else if (head.direction === 'right') {
                  ctx.moveTo(hx - hs * 0.45, ay + hs)
                  ctx.lineTo(hx - hs * 0.45, ay - hs * 0.1)
                  ctx.lineTo(hx + hs * 0.85, ay - hs * 0.1)
                  ctx.moveTo(hx + hs * 0.2, ay - hs * 0.72)
                  ctx.lineTo(hx + hs * 0.85, ay - hs * 0.1)
                  ctx.lineTo(hx + hs * 0.2, ay + hs * 0.52)
                } else {
                  ctx.moveTo(hx, ay + hs)
                  ctx.lineTo(hx, ay - hs)
                  ctx.moveTo(hx - hs * 0.68, ay - hs * 0.3)
                  ctx.lineTo(hx, ay - hs)
                  ctx.lineTo(hx + hs * 0.68, ay - hs * 0.3)
                }
                ctx.stroke()
                labelBaseY = ay - hs - Math.max(3, boxW * 0.22)
              }

              if (seconds > 0 && seconds < 99) {
                ctx.font = `700 ${timerFontSize}px "Instrument Sans Variable", "Inter Variable", sans-serif`
                ctx.fillStyle = urgent ? accent : '#ffffff'
                ctx.textAlign = 'center'
                ctx.fillText(`${seconds}s`, hx, labelBaseY)
              }
            }
          }
        }
      }

      // 9. Smooth (in-place mutation) & render AI / TMP vehicles (depth-sorted far-to-near)
      const map = smoothRef.current
      const alpha = Math.min(1, dt * 14)
      const drawVeh = (v: AssistVehicle) => {
        let entry = map.get(v.id)
        if (entry) {
          entry.right += (v.right - entry.right) * alpha
          entry.forward += (v.forward - entry.forward) * alpha
          entry.relYaw += (v.relYaw - entry.relYaw) * alpha
          entry.lastSeen = ts
        } else {
          entry = { right: v.right, forward: v.forward, relYaw: v.relYaw, lastSeen: ts }
          map.set(v.id, entry)
        }
        const sr = entry.right
        const sf = entry.forward
        const syaw = entry.relYaw
        const vS = v.roadS ?? sf
        if (vS > visibleMaxS + 6) return
        const vLat = v.roadLateral ?? sr
        const vBaseY = v.groundY ?? 0

        const isLead = scene.leadVehicle?.id === v.id
        const inBlind =
          !v.parked &&
          ((scene.leftBlindSpot && vLat < -1.8) || (scene.rightBlindSpot && vLat > 1.8)) &&
          vS >= -16 &&
          vS <= 7.5

        const pal = v.parked
          ? PAL_PARKED
          : inBlind
            ? PAL_BLIND
            : isLead
              ? fcwLevel === 'danger'
                ? PAL_BLIND
                : fcwLevel === 'caution'
                  ? PAL_LEAD_WARN
                  : PAL_LEAD
              : PAL_NORMAL

        if (night && v.headlights && !v.parked && sf > 0 && sf < 95) {
          const cosY = Math.cos(syaw)
          const sinY = Math.sin(syaw)
          const noseX = sr - v.length * 0.5 * sinY
          const noseZ = sf + v.length * 0.5 * cosY
          const tipX = noseX - 13 * sinY
          const tipZ = noseZ + 13 * cosY
          if (
            projectEgoInto(noseX, vBaseY + 0.5, noseZ, w, h, pTmp0) &&
            projectEgoInto(tipX - 1.4 * cosY, vBaseY + 0.08, tipZ - 1.4 * sinY, w, h, pTmp1) &&
            projectEgoInto(tipX + 1.4 * cosY, vBaseY + 0.08, tipZ + 1.4 * sinY, w, h, pTmp2)
          ) {
            ctx.fillStyle = 'rgba(255, 250, 224, 0.09)'
            ctx.beginPath()
            ctx.moveTo(pTmp0.x, pTmp0.y)
            ctx.lineTo(pTmp1.x, pTmp1.y)
            ctx.lineTo(pTmp2.x, pTmp2.y)
            ctx.closePath()
            ctx.fill()
          }
        }

        drawVehicleModel(
          ctx,
          sr,
          sf,
          v.width,
          v.length,
          v.height,
          syaw,
          v.kind,
          w,
          h,
          pal,
          v.braking,
          isLead,
          false,
          accent,
          vBaseY,
          blinkOn && v.leftBlinker,
          blinkOn && v.rightBlinker,
          v.parked,
          isLead ? fcwLevel : 'none',
          wetRoad,
        )

        // Record ACC lead distance tag to draw after all 3D vehicles so closer cars never occlude it
        if (isLead && projectEgoInto(sr + v.width * 0.68 + 0.9, vBaseY + v.height * 0.55, sf, w, h, pTmp0)) {
          leadBadgeTmp.active = true
          leadBadgeTmp.x = pTmp0.x
          leadBadgeTmp.y = Math.max(preview ? 56 : 124, pTmp0.y)
          leadBadgeTmp.distS = vS
        }
      }

      leadBadgeTmp.active = false
      const egoCabZ = 3.2
      const vehicles = scene.vehicles
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].forward > egoCabZ) drawVeh(vehicles[i])
      }

      // 10. Compact sculpted player semi (+ articulated trailer) sized to reference proportions
      const isBus = s.profile.vehicleId.includes('bus') || s.profile.vehicleId.includes('coach')
      const isCar = s.profile.vehicleId.includes('car.')
      const egoLeftLamp = blinkOn && Boolean(t.leftBlinker || t.hazardWarning)
      const egoRightLamp = blinkOn && Boolean(t.rightBlinker || t.hazardWarning)

      // Soft player headlight beam aligned with actual cab heading (+ gentle adaptive steering swivel)
      if (night && gradCache.playerHeadlight) {
        const beamNearF = egoCabZ + 2.2
        const beamFarF = Math.min(36, Math.max(beamNearF + 6, visibleMaxS))
        const steerSwivel = -(t.steering ?? 0) * 2.4
        const nearUp = sampleGroundUp(spine, beamNearF)
        const farUp = sampleGroundUp(spine, beamFarF)
        if (
          projectEgoInto(0, nearUp + 0.65, beamNearF, w, h, pTmp0) &&
          projectEgoInto(steerSwivel - 3.8, farUp + 0.06, beamFarF, w, h, pTmp1) &&
          projectEgoInto(steerSwivel + 3.8, farUp + 0.06, beamFarF, w, h, pTmp2)
        ) {
          ctx.fillStyle = gradCache.playerHeadlight
          ctx.beginPath()
          ctx.moveTo(pTmp0.x, pTmp0.y)
          ctx.lineTo(pTmp1.x, pTmp1.y)
          ctx.lineTo(pTmp2.x, pTmp2.y)
          ctx.closePath()
          ctx.fill()
        }
      }

      const egoBaseY = sampleRoadSpineInto(spine, egoCabZ, 0, sTmp0) ? sTmp0.up : 0
      drawVehicleModel(
        ctx,
        0,
        egoCabZ,
        isCar ? 1.95 : 2.45,
        isBus ? 9.6 : isCar ? 4.4 : 4.6,
        isCar ? 1.45 : 3.3,
        0,
        isCar ? TRAFFIC_KIND_CAR : isBus ? TRAFFIC_KIND_BUS : TRAFFIC_KIND_TRUCK,
        w,
        h,
        PAL_EGO,
        playerBraking && !t.trailerConnected,
        false,
        true,
        accent,
        egoBaseY,
        egoLeftLamp,
        egoRightLamp,
        false,
        'none',
        wetRoad,
      )

      if (t.trailerConnected && !isBus && !isCar) {
        const rawLen = t.trailerLength && t.trailerLength > 4 ? t.trailerLength : 13.0
        const visLen = Math.min(rawLen, 6.2)
        const trYaw = t.trailerHeading !== undefined ? ((t.trailerHeading - t.heading + 0.5) % 1) - 0.5 : 0
        const trZ = egoCabZ - 2.7 - visLen * 0.5
        const trailerBaseY = sampleRoadSpineInto(spine, trZ, 0, sTmp0) ? sTmp0.up : 0
        drawVehicleModel(
          ctx,
          Math.sin(trYaw * TWO_PI) * 1.8,
          trZ,
          2.48,
          visLen,
          3.65,
          trYaw * TWO_PI,
          TRAFFIC_KIND_TRAILER,
          w,
          h,
          PAL_EGO_TRAILER,
          playerBraking,
          false,
          true,
          accent,
          trailerBaseY,
          egoLeftLamp,
          egoRightLamp,
          false,
          'none',
          wetRoad,
        )
      }

      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].forward <= egoCabZ) drawVeh(vehicles[i])
      }

      // Overlay ACC/FCW lead-vehicle distance tag above all 3D vehicles so adjacent cars never occlude it
      if (leadBadgeTmp.active) {
        const distLabel = s.mph
          ? `${Math.max(5, Math.round(leadBadgeTmp.distS * 3.28084))} ft`
          : `${Math.max(1, Math.round(leadBadgeTmp.distS))} m`
        const zh = isZhLang(s.language)
        const label =
          fcwLevel === 'danger'
            ? `${zh ? '注意制动' : 'BRAKE'} · ${distLabel}`
            : fcwLevel === 'caution'
              ? `${zh ? '车距近' : 'CLOSE'} · ${distLabel}`
              : distLabel
        const fontSize = preview ? 10 : 17
        ctx.font = `600 ${fontSize}px "Instrument Sans Variable", "Inter Variable", sans-serif`
        const padX = preview ? 6 : 10
        const pillH = preview ? 16 : 26
        const tw = ctx.measureText(label).width + padX * 2
        ctx.fillStyle =
          fcwLevel === 'danger'
            ? 'rgba(220, 38, 38, 0.92)'
            : fcwLevel === 'caution'
              ? 'rgba(217, 119, 6, 0.9)'
              : 'rgba(10, 12, 16, 0.84)'
        ctx.beginPath()
        ctx.roundRect(leadBadgeTmp.x, leadBadgeTmp.y - pillH * 0.5, tw, pillH, pillH * 0.45)
        ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.textAlign = 'left'
        ctx.fillText(label, leadBadgeTmp.x + padX, leadBadgeTmp.y + fontSize * 0.34)
      }

      // Sync pure-visual ADAS alert state (strict equality gated -> 0 React re-renders in steady state)
      if (!preview) {
        let nextAlert: AssistVisualAlert | null = null
        if (fcwLevel === 'danger') {
          nextAlert = {
            source: 'fcw',
            tier: 3,
            titleZh: '前向碰撞预警 · 请立即制动',
            titleEn: 'Forward Collision · Brake Now',
          }
        } else if (leftBlindConflict || rightBlindConflict) {
          const side = leftBlindConflict ? 'left' : 'right'
          nextAlert = {
            source: 'blindSpotBlinker',
            tier: 3,
            side,
            titleZh: side === 'left' ? '左侧盲区有车 · 谨慎变道' : '右侧盲区有车 · 谨慎变道',
            titleEn: side === 'left' ? 'Left Blind Spot Occupied' : 'Right Blind Spot Occupied',
          }
        } else if (redLightHint) {
          nextAlert = {
            source: 'redLight',
            tier: 2,
            titleZh: '前方红灯 · 请提前减速',
            titleEn: 'Red Light Ahead · Slow Down',
          }
        } else if (ldwSide) {
          nextAlert = {
            source: 'ldw',
            tier: 2,
            side: ldwSide,
            titleZh: ldwSide === 'left' ? '向左侧偏离车道' : '向右侧偏离车道',
            titleEn: ldwSide === 'left' ? 'Left Lane Departure' : 'Right Lane Departure',
          }
        }
        setAssistVisualAlert(nextAlert)
      }

      for (const [id, entry] of map.entries()) {
        if (ts - entry.lastSeen > 1500) map.delete(id)
      }

      if (preview) return

      // Stop rAF loop while game is paused or ego vehicle is completely stationary in live mode;
      // `kickRef` resumes immediately on unpause, motion, traffic, or any state change.
      const stationary =
        !s.devPreview && Math.abs(t.speed || 0) < 0.05 && !t.leftBlinker && !t.rightBlinker && !t.hazardWarning
      if (t.paused || stationary) {
        const key = `${t.x.toFixed(2)}:${t.y.toFixed(2)}:${t.z.toFixed(2)}:${t.heading.toFixed(4)}:${t.pitch.toFixed(4)}:${(t.steering ?? 0).toFixed(3)}:${s.routeId ?? ''}:${s.routeNext}:${assistLiveRef.version}:${tileVersionRef.current}:${accent}:${night ? 1 : 0}:${s.lite ? 1 : 0}`
        if (pausedDrawnKey === key) return
        pausedDrawnKey = key
        return
      }

      schedule()
    }

    kickRef.current = () => {
      if (document.hidden) return
      if (preview) {
        if (rafId === 0) rafId = requestAnimationFrame(render)
        return
      }
      if (rafId === 0) {
        lastTs = performance.now()
        lastDrawTs = 0
        schedule()
      }
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        cancel()
      } else {
        lastTs = performance.now()
        lastDrawTs = 0
        pausedDrawnKey = ''
        schedule()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    if (!document.hidden) {
      rafId = requestAnimationFrame(render)
    }

    return () => {
      kickRef.current = null
      tileCacheRef.current = null
      tileCache.dispose()
      if (!preview) {
        resetDynamicCamera()
        setAssistVisualAlert(null)
      }
      document.removeEventListener('visibilitychange', onVisibilityChange)
      cancel()
    }
  }, [preview])

  return <canvas ref={canvasRef} className="cl-assist-canvas" />
})
