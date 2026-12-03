import { memo, useEffect, useRef } from 'react'
import { assistLiveRef, type ClusterState } from '../state/clusterStore'
import {
  type AssistVehicle,
  CAM_BACK,
  type ProjectedPoint,
  analyzeAssistScene,
  computeHorizonY,
  projectEgoInto,
  reverseTrajectory,
} from './assistLogic'
import {
  MAX_SPINE_SAMPLES,
  type SpineSample,
  buildRoadSpineInto,
  createLocalRouteCache,
  createRoadMotionEstimator,
  createRoadSpine,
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

const POLICE_BODY_PAL: PrismPalette = {
  roof: '#8cbcff',
  side: '#3d6ea8',
  rear: '#2c5382',
  front: '#356299',
  edge: 'rgba(255,255,255,0.16)',
}
const POLICE_BODY_UPPER_PAL: PrismPalette = { ...POLICE_BODY_PAL, rear: POLICE_BODY_PAL.side }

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
const PAL_POLICE: VehicleDrawPal = { body: POLICE_BODY_PAL, bodyUpper: POLICE_BODY_UPPER_PAL, cabin: NORMAL_CABIN_PAL }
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
  egoLaneSubtle: CanvasGradient
  playerHeadlight: CanvasGradient | null
  laneEdge: CanvasGradient
  laneDashWhite: CanvasGradient
  laneYellowPrimary: CanvasGradient
  laneYellowSecondary: CanvasGradient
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

  const egoLaneSubtle = ctx.createLinearGradient(0, farFadeY, 0, h)
  egoLaneSubtle.addColorStop(0, `${accent}00`)
  egoLaneSubtle.addColorStop(0.24, `${accent}1c`)
  egoLaneSubtle.addColorStop(1, `${accent}36`)

  let playerHeadlight: CanvasGradient | null = null
  if (projectEgoInto(0, 0.65, 5.5, w, h, pTmp0) && projectEgoInto(-4.0, 0.06, 36, w, h, pTmp1)) {
    playerHeadlight = ctx.createLinearGradient(0, pTmp1.y, 0, pTmp0.y)
    playerHeadlight.addColorStop(0, 'rgba(255, 252, 235, 0.0)')
    playerHeadlight.addColorStop(1, 'rgba(255, 252, 235, 0.11)')
  }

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
    egoLaneSubtle,
    playerHeadlight,
    laneEdge: makeVerticalFadeGradient(ctx, farFadeY, h, '248, 250, 255', 0.8),
    laneDashWhite: makeVerticalFadeGradient(ctx, farFadeY, h, '240, 244, 252', 0.74),
    laneYellowPrimary: makeVerticalFadeGradient(ctx, farFadeY, h, '255, 198, 22', 0.9),
    laneYellowSecondary: makeVerticalFadeGradient(ctx, farFadeY, h, '255, 198, 22', 0.84),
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
) {
  const hw = width * 0.48
  const hl = length * 0.48

  if (kind === 0 || kind === 4) {
    // Car / Sedan / Police: lower body + stepped dark-glass greenhouse cabin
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
    drawRearLightBar(
      ctx,
      cx,
      cz,
      hw,
      hl,
      baseY + height * 0.44,
      yaw,
      w,
      hh,
      braking ? '#FF453A' : 'rgba(255, 69, 58, 0.42)',
      braking,
    )
  } else if (kind === 2 || kind === 5) {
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
    drawRearLightBar(
      ctx,
      cx,
      cz,
      hw,
      hl,
      baseY + height * 0.3,
      yaw,
      w,
      hh,
      braking ? '#FF453A' : 'rgba(255, 69, 58, 0.38)',
      braking,
    )
  } else {
    // Semi Tractor / Trailer: sculpted lower chassis + dark glass belt on cab + subtle upper roof deflector
    if (kind === 1) {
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
      drawSculptedPrism(ctx, cx, cz, baseY + 0.34, baseY + height, hw, hl, yaw, w, hh, pal.body, true, baseY)
    }
    drawRearLightBar(
      ctx,
      cx,
      cz,
      hw,
      hl,
      baseY + (kind === 1 ? height * 0.22 : 0.72),
      yaw,
      w,
      hh,
      braking ? '#FF453A' : isPlayer ? 'rgba(255, 69, 58, 0.72)' : 'rgba(255, 69, 58, 0.44)',
      braking,
    )
  }

  // Subtle lead lock contour under lead vehicle (rotated with vehicle yaw)
  if (isLead) {
    const cos = Math.cos(yaw)
    const sin = Math.sin(yaw)
    const tailX = cx + (hl + 0.8) * sin
    const tailZ = cz - (hl + 0.8) * cos
    const spanW = hw * 1.15
    if (
      projectEgoInto(tailX - spanW * cos, baseY + 0.04, tailZ - spanW * sin, w, hh, pTmp0) &&
      projectEgoInto(tailX + spanW * cos, baseY + 0.04, tailZ + spanW * sin, w, hh, pTmp1)
    ) {
      ctx.strokeStyle = accent
      ctx.lineWidth = 3
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(pTmp0.x, pTmp0.y)
      ctx.lineTo(pTmp1.x, pTmp1.y)
      ctx.stroke()
    }
  }
}

export const AssistCanvas = memo(function AssistCanvas({ state, preview = false }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stateRef = useRef(state)
  const smoothRef = useRef<Map<number, SmoothedVeh>>(new Map())
  const kickRef = useRef<(() => void) | null>(null)
  const spineRef = useRef(createRoadSpine())
  const routeCacheRef = useRef(createLocalRouteCache())
  const motionRef = useRef(createRoadMotionEstimator())

  useEffect(() => {
    stateRef.current = state
    kickRef.current?.()
  }, [state])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let dashOffset = 0
    let travelDist = 0
    let lastTs = performance.now()
    let lastDrawTs = 0
    let pausedDrawnKey = ''
    let gradCache: GradientCache | null = null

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

      const w = preview ? 720 : 1600
      const h = preview ? 270 : 600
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
      })

      // Crest occlusion pass: detect if the road dips behind a closer hilltop crest so far segments hide naturally.
      let minScreenY = Infinity
      let prevScreenY = Infinity
      let prevS = spine.s[0]
      let visibleMaxS = spine.s[spine.length - 1]
      for (let k = 0; k < spine.length; k++) {
        const sk = spine.s[k]
        if (!projectEgoInto(spine.cx[k], spine.cy[k], spine.cz[k], w, h, pTmp0)) continue
        if (sk > 6 && pTmp0.y > minScreenY + 0.75) {
          const denom = pTmp0.y - prevScreenY
          const frac = denom > 1e-4 ? Math.max(0, Math.min(1, (minScreenY - prevScreenY) / denom)) : 0
          visibleMaxS = prevS + (sk - prevS) * frac
          break
        }
        if (pTmp0.y < minScreenY) minScreenY = pTmp0.y
        prevScreenY = pTmp0.y
        prevS = sk
      }
      spine.maxVisibleS = visibleMaxS

      const farTipY = Number.isFinite(minScreenY) ? minScreenY : computeHorizonY(w, h)
      const farFadeY = Math.max(0, Math.min(h * 0.45, Math.floor((farTipY - 2) / 8) * 8))

      const night = t.lowBeam || t.highBeam
      const accent = s.settings.accentColor || '#0A84FF'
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

      const scene = analyzeAssistScene(t.x, t.z, t.heading, liveTraffic, liveNearby, liveSemaphores, spine, t.y)
      const laneW = 3.7

      // 2. Whisper-quiet far-side urban silhouettes aligned along road curve & elevation
      if (s.settings.showAssistBuildings) {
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

      // Helper: fills a continuous ribbon along the spine from s = -14 m up to visibleMaxS.
      const fillSpineRibbon = (leftOff: number, rightOff: number, upOff: number, fill: CanvasGradient) => {
        let count = 0
        for (let k = 0; k < spine.length; k++) {
          const sk = spine.s[k]
          if (sk > visibleMaxS) break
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
        if (visibleMaxS < spine.s[spine.length - 1] && count < MAX_SPINE_SAMPLES) {
          if (
            sampleRoadSpineInto(spine, visibleMaxS, leftOff, sTmp0) &&
            sampleRoadSpineInto(spine, visibleMaxS, rightOff, sTmp1) &&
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

      // 3. Matte charcoal asphalt deck (4-lane asymmetric corridor fitting cleanly between twin dials)
      const leftRoadEdge = -laneW * 2.55
      const rightRoadEdge = laneW * 1.55
      fillSpineRibbon(leftRoadEdge, rightRoadEdge, 0, gradCache.asphalt)

      // 4. Soft edge-hugging blind-spot red warning aura (curve-normal aligned)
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
      if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
      if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)

      // 5. Full-lane translucent blue navigation path running continuously under ego truck to horizon
      const hasNavPath = Boolean(s.nav?.active || t.navigationDistance > 50)
      fillSpineRibbon(-laneW * 0.45, laneW * 0.45, 0.025, hasNavPath ? gradCache.navRibbon : gradCache.egoLaneSubtle)

      // 6. Batched perspective-tapered curved lane markings (4 arc-length depth bands)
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

      if (s.isAts) {
        strokeSolidBand([-laneW * 2.5, laneW * 1.5], gradCache.laneEdge, 2.8)
        strokeSolidBand([-laneW * 0.5], gradCache.laneYellowPrimary, 2.6)
        strokeSolidBand([-laneW * 0.5 - 0.2], gradCache.laneYellowSecondary, 2.2)
        strokeDashedBand([-laneW * 1.5, laneW * 0.5], gradCache.laneDashWhite, 2.4)
      } else {
        strokeSolidBand([-laneW * 2.5, -laneW * 0.5, laneW * 1.5], gradCache.laneEdge, 2.8)
        strokeDashedBand([-laneW * 1.5, laneW * 0.5], gradCache.laneDashWhite, 2.5)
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

      // 8. Traffic light ahead + crisp curve-normal stop line
      if (s.settings.showAssistTrafficLights && scene.aheadSemaphore) {
        const sem = scene.aheadSemaphore
        const semS = sem.roadS ?? sem.forward
        if (semS <= visibleMaxS + 4) {
          const isRed = sem.state === 1 || sem.state === 2
          const isAmber = sem.state === 0 || sem.state === 2
          const isGreen = sem.state === 3

          if (
            (isRed || isAmber) &&
            sampleRoadSpineInto(spine, semS, -laneW * 0.5, sTmp0) &&
            sampleRoadSpineInto(spine, semS, laneW * 0.5, sTmp1) &&
            projectEgoInto(sTmp0.right, sTmp0.up + 0.05, sTmp0.forward, w, h, pTmp0) &&
            projectEgoInto(sTmp1.right, sTmp1.up + 0.05, sTmp1.forward, w, h, pTmp1)
          ) {
            ctx.strokeStyle = isRed ? '#FF453A' : '#FF9F0A'
            ctx.lineWidth = 4
            ctx.lineCap = 'round'
            ctx.beginPath()
            ctx.moveTo(pTmp0.x, pTmp0.y)
            ctx.lineTo(pTmp1.x, pTmp1.y)
            ctx.stroke()
          }

          const semBaseY = sem.groundY ?? 0
          if (
            projectEgoInto(sem.right, semBaseY, sem.forward, w, h, pTmp0) &&
            projectEgoInto(sem.right, semBaseY + 5.4, sem.forward, w, h, pTmp1)
          ) {
            ctx.strokeStyle = 'rgba(235, 235, 245, 0.32)'
            ctx.lineWidth = Math.max(1.2, pTmp1.scale * 0.1)
            ctx.beginPath()
            ctx.moveTo(pTmp0.x, pTmp0.y)
            ctx.lineTo(pTmp1.x, pTmp1.y)
            ctx.stroke()

            const boxW = Math.max(12, pTmp1.scale * 0.68)
            const boxH = boxW * 2.25
            ctx.fillStyle = '#141416'
            ctx.strokeStyle = 'rgba(255,255,255,0.22)'
            ctx.lineWidth = 1.2
            ctx.beginPath()
            ctx.roundRect(pTmp1.x - boxW / 2, pTmp1.y - boxH / 2, boxW, boxH, 5)
            ctx.fill()
            ctx.stroke()

            const r = boxW * 0.27
            const topX = pTmp1.x
            const topY = pTmp1.y
            ctx.fillStyle = isRed ? '#FF453A' : 'rgba(255,255,255,0.10)'
            ctx.beginPath()
            ctx.arc(topX, topY - boxH * 0.3, r, 0, TWO_PI)
            ctx.fill()

            ctx.fillStyle = isAmber ? '#FF9F0A' : 'rgba(255,255,255,0.10)'
            ctx.beginPath()
            ctx.arc(topX, topY, r, 0, TWO_PI)
            ctx.fill()

            ctx.fillStyle = isGreen ? '#30D158' : 'rgba(255,255,255,0.10)'
            ctx.beginPath()
            ctx.arc(topX, topY + boxH * 0.3, r, 0, TWO_PI)
            ctx.fill()

            if (sem.countdown > 0 && sem.countdown < 99) {
              ctx.font = `600 ${Math.max(11, Math.round(boxW * 0.85))}px "Instrument Sans Variable", "Inter Variable", sans-serif`
              ctx.fillStyle = '#ffffff'
              ctx.textAlign = 'center'
              ctx.fillText(`${Math.ceil(sem.countdown)}s`, topX, topY - boxH * 0.68)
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
          ((scene.leftBlindSpot && vLat < -1.8) || (scene.rightBlindSpot && vLat > 1.8)) && vS >= -16 && vS <= 7.5
        const isPolice = v.kind === 4

        const pal = inBlind ? PAL_BLIND : isLead ? PAL_LEAD : isPolice ? PAL_POLICE : PAL_NORMAL

        if (night && v.headlights && sf > 0 && sf < 95) {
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
        )

        // Reference-style compact ACC distance tag placed cleanly to the right of the blue lead vehicle
        if (isLead && projectEgoInto(sr + v.width * 0.68 + 0.9, vBaseY + v.height * 0.55, sf, w, h, pTmp0)) {
          const pillY = Math.max(preview ? 56 : 124, pTmp0.y)
          const label = s.mph ? `${Math.max(5, Math.round(vS * 3.28084))} ft` : `${Math.max(1, Math.round(vS))} m`
          const fontSize = preview ? 10 : 17
          ctx.font = `600 ${fontSize}px "Instrument Sans Variable", "Inter Variable", sans-serif`
          const padX = preview ? 6 : 10
          const pillH = preview ? 16 : 26
          const tw = ctx.measureText(label).width + padX * 2
          ctx.fillStyle = 'rgba(10, 12, 16, 0.78)'
          ctx.beginPath()
          ctx.roundRect(pTmp0.x, pillY - pillH * 0.5, tw, pillH, pillH * 0.45)
          ctx.fill()
          ctx.fillStyle = '#f5f7fa'
          ctx.textAlign = 'left'
          ctx.fillText(label, pTmp0.x + padX, pillY + fontSize * 0.34)
        }
      }

      const egoCabZ = 3.2
      const vehicles = scene.vehicles
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].forward > egoCabZ) drawVeh(vehicles[i])
      }

      // 10. Compact sculpted player semi (+ articulated trailer) sized to reference proportions
      const isBus = s.profile.vehicleId.includes('bus') || s.profile.vehicleId.includes('coach')
      const isCar = s.profile.vehicleId.includes('car.')
      const playerBraking = Boolean(t.lightBrake || (t.effectiveBrake ?? 0) > 0.05)

      // Soft player headlight beam following curved sloped road at night
      if (
        night &&
        gradCache.playerHeadlight &&
        sampleRoadSpineInto(spine, egoCabZ + 2.2, 0, sTmp0) &&
        sampleRoadSpineInto(spine, Math.min(36, visibleMaxS), -4.0, sTmp1) &&
        sampleRoadSpineInto(spine, Math.min(36, visibleMaxS), 4.0, sTmp2) &&
        projectEgoInto(sTmp0.right, sTmp0.up + 0.65, sTmp0.forward, w, h, pTmp0) &&
        projectEgoInto(sTmp1.right, sTmp1.up + 0.06, sTmp1.forward, w, h, pTmp1) &&
        projectEgoInto(sTmp2.right, sTmp2.up + 0.06, sTmp2.forward, w, h, pTmp2)
      ) {
        ctx.fillStyle = gradCache.playerHeadlight
        ctx.beginPath()
        ctx.moveTo(pTmp0.x, pTmp0.y)
        ctx.lineTo(pTmp1.x, pTmp1.y)
        ctx.lineTo(pTmp2.x, pTmp2.y)
        ctx.closePath()
        ctx.fill()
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
        isCar ? 0 : isBus ? 2 : 1,
        w,
        h,
        PAL_EGO,
        playerBraking && !t.trailerConnected,
        false,
        true,
        accent,
        egoBaseY,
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
          3,
          w,
          h,
          PAL_EGO_TRAILER,
          playerBraking,
          false,
          true,
          accent,
          trailerBaseY,
        )
      }

      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].forward <= egoCabZ) drawVeh(vehicles[i])
      }

      for (const [id, entry] of map.entries()) {
        if (ts - entry.lastSeen > 1500) map.delete(id)
      }

      if (preview) return

      // Stop rAF loop while game is continuously paused; `kickRef` resumes immediately on unpause or state change.
      if (t.paused) {
        const key = `${t.x}:${t.y}:${t.z}:${t.heading}:${t.pitch}:${t.steering ?? 0}:${s.routeId ?? ''}:${s.routeNext}:${assistLiveRef.version}:${accent}:${night ? 1 : 0}`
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
      document.removeEventListener('visibilitychange', onVisibilityChange)
      cancel()
    }
  }, [preview])

  return <canvas ref={canvasRef} className="cl-assist-canvas" />
})
