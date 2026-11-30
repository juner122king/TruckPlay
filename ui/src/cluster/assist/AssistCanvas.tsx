import { useEffect, useRef } from 'react'
import { type ClusterState } from '../state/clusterStore'
import {
  type AssistVehicle,
  analyzeAssistScene,
  projectEgo,
  reverseTrajectory,
  worldToEgo,
} from './assistLogic'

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

const CAM_BACK = 14.5

function drawPolygon(ctx: CanvasRenderingContext2D, pts: [number, number][]) {
  if (pts.length < 3) return
  ctx.beginPath()
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  ctx.closePath()
}

interface PrismPalette {
  roof: string
  side: string
  rear: string
  front: string
  edge?: string
}

/**
 * Back-face culled, depth-shaded 3D prism renderer.
 * Eliminates internal wireframe bleed-through by testing each vertical face normal against camera view.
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
) {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const local: [number, number][] = [
    [-halfW, -halfL], // 0: rear-left
    [halfW, -halfL],  // 1: rear-right
    [halfW, halfL],   // 2: front-right
    [-halfW, halfL],  // 3: front-left
  ]

  const worldCorners = local.map(([lx, lz]): [number, number] => [
    cx + lx * cos - lz * sin,
    cz + lx * sin + lz * cos,
  ])

  const basePts = worldCorners.map(([wx, wz]) => projectEgo(wx, yBottom, wz, w, hh))
  const topPts = worldCorners.map(([wx, wz]) => projectEgo(wx, yTop, wz, w, hh))
  if (basePts.some((p) => !p) || topPts.some((p) => !p)) return

  const b = basePts as { x: number; y: number; scale: number }[]
  const t = topPts as { x: number; y: number; scale: number }[]

  ctx.save()

  // Soft ground ambient-occlusion contact shadow
  if (castShadow) {
    const shadowLocal: [number, number][] = [
      [-halfW * 1.12, -halfL * 1.06],
      [halfW * 1.12, -halfL * 1.06],
      [halfW * 1.12, halfL * 1.06],
      [-halfW * 1.12, halfL * 1.06],
    ]
    const sPts = shadowLocal.map(([lx, lz]) =>
      projectEgo(cx + lx * cos - lz * sin, 0.02, cz + lx * sin + lz * cos, w, hh),
    )
    if (sPts.every(Boolean)) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.62)'
      drawPolygon(
        ctx,
        (sPts as { x: number; y: number }[]).map((p) => [p.x, p.y]),
      )
      ctx.fill()
    }
  }

  // Test each vertical face normal against vector from face midpoint to camera (0, -CAM_BACK)
  const faceDefs: { i: number; j: number; nx: number; nz: number; fill: string }[] = [
    { i: 0, j: 1, nx: 0, nz: -1, fill: palette.rear },
    { i: 1, j: 2, nx: 1, nz: 0, fill: palette.side },
    { i: 2, j: 3, nx: 0, nz: 1, fill: palette.front },
    { i: 3, j: 0, nx: -1, nz: 0, fill: palette.side },
  ]

  const visibleFaces = faceDefs
    .map((f) => {
      const mx = (worldCorners[f.i][0] + worldCorners[f.j][0]) * 0.5
      const mz = (worldCorners[f.i][1] + worldCorners[f.j][1]) * 0.5
      const rnx = f.nx * cos - f.nz * sin
      const rnz = f.nx * sin + f.nz * cos
      const toCamX = -mx
      const toCamZ = -CAM_BACK - mz
      const dot = rnx * toCamX + rnz * toCamZ
      const distSq = toCamX * toCamX + toCamZ * toCamZ
      return { ...f, dot, distSq }
    })
    .filter((f) => f.dot > 0)
    .sort((a, bFace) => bFace.distSq - a.distSq)

  for (const f of visibleFaces) {
    ctx.fillStyle = f.fill
    drawPolygon(ctx, [
      [b[f.i].x, b[f.i].y],
      [b[f.j].x, b[f.j].y],
      [t[f.j].x, t[f.j].y],
      [t[f.i].x, t[f.i].y],
    ])
    ctx.fill()
    if (palette.edge) {
      ctx.strokeStyle = palette.edge
      ctx.lineWidth = 0.85
      ctx.stroke()
    }
  }

  // Sculpted roof (always visible from elevated chase camera)
  ctx.fillStyle = palette.roof
  drawPolygon(
    ctx,
    t.map((p) => [p.x, p.y]),
  )
  ctx.fill()
  if (palette.edge) {
    ctx.strokeStyle = palette.edge
    ctx.lineWidth = 0.85
    ctx.stroke()
  }

  ctx.restore()
}

/** Draws a slim rear LED light bar across the tail of a vehicle. */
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
  glow: number,
) {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const pt = (lx: number) =>
    projectEgo(cx + lx * cos - -halfL * sin, y, cz + lx * sin + -halfL * cos, w, hh)

  const l1 = pt(-halfW * 0.86)
  const l2 = pt(-halfW * 0.44)
  const r1 = pt(halfW * 0.44)
  const r2 = pt(halfW * 0.86)
  if (!l1 || !l2 || !r1 || !r2) return

  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(2, l1.scale * 0.14)
  ctx.lineCap = 'round'
  if (glow > 0) {
    ctx.shadowColor = color
    ctx.shadowBlur = glow
  }
  ctx.beginPath()
  ctx.moveTo(l1.x, l1.y)
  ctx.lineTo(l2.x, l2.y)
  ctx.moveTo(r1.x, r1.y)
  ctx.lineTo(r2.x, r2.y)
  ctx.stroke()
  ctx.restore()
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
  pal: {
    body: PrismPalette
    cabin: PrismPalette
    braking: boolean
    isLead: boolean
    isPlayer: boolean
    accent: string
  },
) {
  const hw = width * 0.48
  const hl = length * 0.48

  if (kind === 0 || kind === 4) {
    // Car / Sedan / Police: lower body + stepped dark-glass greenhouse cabin
    drawSculptedPrism(ctx, cx, cz, 0.16, height * 0.56, hw, hl, yaw, w, hh, pal.body, true)
    drawSculptedPrism(
      ctx,
      cx,
      cz - length * 0.04 * Math.cos(yaw),
      height * 0.54,
      height,
      hw * 0.82,
      hl * 0.54,
      yaw,
      w,
      hh,
      pal.cabin,
      false,
    )
    drawRearLightBar(
      ctx,
      cx,
      cz,
      hw,
      hl,
      height * 0.44,
      yaw,
      w,
      hh,
      pal.braking ? '#FF453A' : 'rgba(255, 69, 58, 0.42)',
      pal.braking ? 14 : 0,
    )
  } else if (kind === 2 || kind === 5) {
    // Bus / Van: clean tall monolith + panoramic dark glass belt
    drawSculptedPrism(ctx, cx, cz, 0.22, height * 0.46, hw, hl, yaw, w, hh, pal.body, true)
    drawSculptedPrism(ctx, cx, cz, height * 0.45, height * 0.84, hw * 0.97, hl * 0.96, yaw, w, hh, pal.cabin, false)
    drawSculptedPrism(ctx, cx, cz, height * 0.83, height, hw * 0.96, hl * 0.95, yaw, w, hh, pal.body, false)
    drawRearLightBar(
      ctx,
      cx,
      cz,
      hw,
      hl,
      height * 0.3,
      yaw,
      w,
      hh,
      pal.braking ? '#FF453A' : 'rgba(255, 69, 58, 0.38)',
      pal.braking ? 14 : 0,
    )
  } else {
    // Semi Tractor / Trailer: solid sculpted rear cab wall (no full-width rear window slab) + subtle upper deflector
    if (kind === 1) {
      drawSculptedPrism(ctx, cx, cz, 0.28, height * 0.78, hw, hl, yaw, w, hh, pal.body, true)
      drawSculptedPrism(
        ctx,
        cx,
        cz + length * 0.04 * Math.cos(yaw),
        height * 0.76,
        height,
        hw * 0.9,
        hl * 0.84,
        yaw,
        w,
        hh,
        { ...pal.body, rear: pal.body.side },
        false,
      )
    } else {
      drawSculptedPrism(ctx, cx, cz, 0.38, height, hw, hl, yaw, w, hh, pal.body, true)
    }
    drawRearLightBar(
      ctx,
      cx,
      cz,
      hw,
      hl,
      kind === 1 ? height * 0.22 : 0.78,
      yaw,
      w,
      hh,
      pal.braking ? '#FF453A' : pal.isPlayer ? 'rgba(255, 69, 58, 0.65)' : 'rgba(255, 69, 58, 0.42)',
      pal.braking ? 16 : 0,
    )
  }

  // Subtle lead lock contour under lead vehicle
  if (pal.isLead) {
    const pL = projectEgo(cx - hw * 1.15, 0.04, cz - hl - 0.8, w, hh)
    const pR = projectEgo(cx + hw * 1.15, 0.04, cz - hl - 0.8, w, hh)
    if (pL && pR) {
      ctx.save()
      ctx.strokeStyle = pal.accent
      ctx.lineWidth = 3
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(pL.x, pL.y)
      ctx.lineTo(pR.x, pR.y)
      ctx.stroke()
      ctx.restore()
    }
  }
}

export function AssistCanvas({ state, preview = false }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stateRef = useRef(state)
  const smoothRef = useRef<Map<number, SmoothedVeh>>(new Map())

  useEffect(() => {
    stateRef.current = state
  }, [state])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let dashOffset = 0
    let lastTs = performance.now()

    const render = (ts: number) => {
      const dt = Math.min(0.1, Math.max(0.001, (ts - lastTs) / 1000))
      lastTs = ts

      const s = stateRef.current
      const t = s.telemetry
      const w = preview ? 720 : 1600
      const h = preview ? 270 : 600
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }

      dashOffset = (dashOffset + (t.speed || 0) * dt) % 12
      const night = t.lowBeam || t.highBeam
      const accent = s.settings.accentColor || '#0A84FF'

      // 1. Pure optical black canvas with whisper-quiet horizon mist
      const bg = ctx.createLinearGradient(0, 0, 0, h)
      bg.addColorStop(0, '#000000')
      bg.addColorStop(0.32, night ? '#030407' : '#06080d')
      bg.addColorStop(0.5, night ? '#06080c' : '#0a0d13')
      bg.addColorStop(1, '#020305')
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, w, h)

      const roadOffsetAt = (fwd: number): number => {
        if (s.routeNodes && s.routeNodes.length > s.routeNext + 2) {
          const idx = Math.min(s.routeNodes.length - 1, s.routeNext + Math.floor(fwd / 12))
          const node = s.routeNodes[idx]
          if (node) {
            const ego = worldToEgo(node[0], node[1], t.x, t.z, t.heading)
            if (Math.abs(ego.right) < 35 && ego.forward > 0) {
              return ego.right * 0.45
            }
          }
        }
        return -(t.steering ?? 0) * 0.0018 * fwd * fwd
      }

      const scene = analyzeAssistScene(t.x, t.z, t.heading, s.traffic, s.nearbyPlayers, s.semaphores)
      const laneW = 3.7

      // 2. Whisper-quiet far-side urban silhouettes (kept low and fogged so road stays focal)
      if (s.settings.showAssistBuildings) {
        const spacing = 32
        const phase = (((t.z * 0.6) % spacing) + spacing) % spacing
        for (let z = 112; z >= 26; z -= spacing) {
          const f = z - phase
          if (f < 22) continue
          const fade = Math.max(0, Math.min(1, (108 - f) / 68)) * 0.026
          const curve = roadOffsetAt(f)
          for (const side of [-1, 1]) {
            const bx = curve + side * 18.5
            const bh = 3.2 + ((Math.abs(Math.floor(z * 1.7 + side * 5)) % 3) * 1.4)
            drawSculptedPrism(
              ctx,
              bx,
              f,
              0,
              bh,
              1.9,
              3.8,
              0,
              w,
              h,
              {
                roof: `rgba(255,255,255,${(fade * 1.25).toFixed(3)})`,
                side: `rgba(255,255,255,${(fade * 0.85).toFixed(3)})`,
                rear: `rgba(255,255,255,${fade.toFixed(3)})`,
                front: `rgba(255,255,255,${(fade * 0.7).toFixed(3)})`,
              },
              false,
            )
          }
        }
      }

      // 3. Matte charcoal asphalt plane fading smoothly into pure black horizon
      const steps = 28
      const roadLeft: [number, number][] = []
      const roadRight: [number, number][] = []
      for (let i = 0; i <= steps; i++) {
        const fwd = -10 + (i / steps) * 140
        const cx = roadOffsetAt(fwd)
        const pl = projectEgo(cx - laneW * 1.65, 0, fwd, w, h)
        const pr = projectEgo(cx + laneW * 1.65, 0, fwd, w, h)
        if (pl && pr) {
          roadLeft.push([pl.x, pl.y])
          roadRight.unshift([pr.x, pr.y])
        }
      }
      if (roadLeft.length > 2) {
        const asphalt = ctx.createLinearGradient(0, h * 0.34, 0, h)
        asphalt.addColorStop(0, 'rgba(18, 21, 28, 0.0)')
        asphalt.addColorStop(0.28, 'rgba(20, 24, 31, 0.72)')
        asphalt.addColorStop(0.75, 'rgba(16, 19, 25, 0.96)')
        asphalt.addColorStop(1, 'rgba(11, 13, 18, 1)')
        ctx.fillStyle = asphalt
        drawPolygon(ctx, [...roadLeft, ...roadRight])
        ctx.fill()
      }

      // 4. Soft edge-hugging blind-spot red warning aura
      const drawBlindSpotGlow = (laneCenterX: number) => {
        const lPts: [number, number][] = []
        const rPts: [number, number][] = []
        for (let i = 0; i <= 12; i++) {
          const fwd = -10 + (i / 12) * 28
          const cx = roadOffsetAt(fwd) + laneCenterX
          const pl = projectEgo(cx - laneW * 0.46, 0.02, fwd, w, h)
          const pr = projectEgo(cx + laneW * 0.46, 0.02, fwd, w, h)
          if (pl && pr) {
            lPts.push([pl.x, pl.y])
            rPts.unshift([pr.x, pr.y])
          }
        }
        if (lPts.length > 2) {
          const g = ctx.createLinearGradient(0, h * 0.55, 0, h)
          g.addColorStop(0, 'rgba(255, 69, 58, 0.04)')
          g.addColorStop(0.5, 'rgba(255, 69, 58, 0.24)')
          g.addColorStop(1, 'rgba(255, 69, 58, 0.14)')
          ctx.fillStyle = g
          drawPolygon(ctx, [...lPts, ...rPts])
          ctx.fill()
        }
      }
      if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
      if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)

      // 5. Restrained translucent navigation path ribbon in ego lane
      if (s.nav?.active || t.navigationDistance > 50) {
        const lPts: [number, number][] = []
        const rPts: [number, number][] = []
        const limitFwd = scene.leadVehicle ? Math.min(82, scene.leadVehicle.forward - 3.6) : 82
        for (let i = 0; i <= 18; i++) {
          const fwd = 3.2 + (i / 18) * Math.max(8, limitFwd)
          const cx = roadOffsetAt(fwd)
          const pl = projectEgo(cx - 0.92, 0.03, fwd, w, h)
          const pr = projectEgo(cx + 0.92, 0.03, fwd, w, h)
          if (pl && pr) {
            lPts.push([pl.x, pl.y])
            rPts.unshift([pr.x, pr.y])
          }
        }
        if (lPts.length > 2) {
          const navGrad = ctx.createLinearGradient(0, h * 0.36, 0, h * 0.88)
          navGrad.addColorStop(0, `${accent}00`)
          navGrad.addColorStop(0.38, `${accent}3d`)
          navGrad.addColorStop(1, `${accent}6b`)
          ctx.fillStyle = navGrad
          drawPolygon(ctx, [...lPts, ...rPts])
          ctx.fill()
        }
      }

      // 6. Perspective-tapered lane markings (width & opacity attenuate naturally into distance)
      const drawLaneLine = (offsetX: number, rgb: string, dashed: boolean, baseWidth: number, maxAlpha: number) => {
        ctx.save()
        ctx.lineCap = 'round'
        if (dashed) {
          for (let fwd = -8; fwd < 124; fwd += 12) {
            const z0 = fwd - dashOffset
            const z1 = z0 + 4.8
            if (z1 < -8) continue
            const p0 = projectEgo(roadOffsetAt(z0) + offsetX, 0.02, Math.max(-8, z0), w, h)
            const p1 = projectEgo(roadOffsetAt(z1) + offsetX, 0.02, z1, w, h)
            if (!p0 || !p1) continue
            const depthFade = Math.max(0, Math.min(1, (118 - z0) / 88))
            ctx.strokeStyle = `rgba(${rgb}, ${(maxAlpha * depthFade).toFixed(3)})`
            ctx.lineWidth = Math.max(0.8, Math.min(baseWidth, p0.scale * 0.055))
            ctx.beginPath()
            ctx.moveTo(p0.x, p0.y)
            ctx.lineTo(p1.x, p1.y)
            ctx.stroke()
          }
        } else {
          for (let i = 0; i < steps; i++) {
            const z0 = -10 + (i / steps) * 130
            const z1 = -10 + ((i + 1) / steps) * 130
            const p0 = projectEgo(roadOffsetAt(z0) + offsetX, 0.02, z0, w, h)
            const p1 = projectEgo(roadOffsetAt(z1) + offsetX, 0.02, z1, w, h)
            if (!p0 || !p1) continue
            const depthFade = Math.max(0, Math.min(1, (118 - z0) / 88))
            ctx.strokeStyle = `rgba(${rgb}, ${(maxAlpha * depthFade).toFixed(3)})`
            ctx.lineWidth = Math.max(0.75, Math.min(baseWidth, p0.scale * 0.05))
            ctx.beginPath()
            ctx.moveTo(p0.x, p0.y)
            ctx.lineTo(p1.x, p1.y)
            ctx.stroke()
          }
        }
        ctx.restore()
      }

      drawLaneLine(-laneW * 1.5, '235, 235, 245', false, 2.2, 0.28)
      drawLaneLine(laneW * 1.5, '235, 235, 245', false, 2.2, 0.28)
      if (s.isAts) {
        drawLaneLine(-laneW * 0.5, '255, 204, 0', false, 2.4, 0.62)
        drawLaneLine(-laneW * 0.5 - 0.16, '255, 204, 0', false, 1.9, 0.55)
      } else {
        drawLaneLine(-laneW * 0.5, '235, 235, 245', true, 2.4, 0.48)
      }
      drawLaneLine(laneW * 0.5, '235, 235, 245', true, 2.4, 0.48)

      // 7. Reverse trajectory guide arcs
      if (t.gear < 0 || t.speed < -0.25) {
        const traj = reverseTrajectory(t.steering || 0)
        ctx.save()
        ctx.strokeStyle = '#FF9F0A'
        ctx.lineWidth = 2.6
        ctx.lineCap = 'round'
        for (const curve of [traj.left, traj.right]) {
          ctx.beginPath()
          let started = false
          for (const pt of curve) {
            const p = projectEgo(pt.right, 0.04, pt.forward, w, h)
            if (!p) continue
            if (!started) {
              ctx.moveTo(p.x, p.y)
              started = true
            } else {
              ctx.lineTo(p.x, p.y)
            }
          }
          ctx.stroke()
        }
        ctx.restore()
      }

      // 8. Traffic light ahead + crisp stop line
      if (s.settings.showAssistTrafficLights && scene.aheadSemaphore) {
        const sem = scene.aheadSemaphore
        const isRed = sem.state === 1 || sem.state === 2
        const isAmber = sem.state === 0 || sem.state === 2
        const isGreen = sem.state === 3

        if (isRed || isAmber) {
          const pl = projectEgo(roadOffsetAt(sem.forward) - laneW * 0.5, 0.05, sem.forward, w, h)
          const pr = projectEgo(roadOffsetAt(sem.forward) + laneW * 0.5, 0.05, sem.forward, w, h)
          if (pl && pr) {
            ctx.save()
            ctx.strokeStyle = isRed ? '#FF453A' : '#FF9F0A'
            ctx.lineWidth = 4
            ctx.lineCap = 'round'
            ctx.beginPath()
            ctx.moveTo(pl.x, pl.y)
            ctx.lineTo(pr.x, pr.y)
            ctx.stroke()
            ctx.restore()
          }
        }

        const poleBase = projectEgo(sem.right, 0, sem.forward, w, h)
        const poleTop = projectEgo(sem.right, 5.4, sem.forward, w, h)
        if (poleBase && poleTop) {
          ctx.save()
          ctx.strokeStyle = 'rgba(235, 235, 245, 0.32)'
          ctx.lineWidth = Math.max(1.2, poleTop.scale * 0.1)
          ctx.beginPath()
          ctx.moveTo(poleBase.x, poleBase.y)
          ctx.lineTo(poleTop.x, poleTop.y)
          ctx.stroke()

          const boxW = Math.max(12, poleTop.scale * 0.68)
          const boxH = boxW * 2.25
          ctx.fillStyle = '#141416'
          ctx.strokeStyle = 'rgba(255,255,255,0.22)'
          ctx.lineWidth = 1.2
          ctx.beginPath()
          ctx.roundRect(poleTop.x - boxW / 2, poleTop.y - boxH / 2, boxW, boxH, 5)
          ctx.fill()
          ctx.stroke()

          const r = boxW * 0.27
          const lights: [number, string, boolean][] = [
            [-boxH * 0.3, '#FF453A', isRed],
            [0, '#FF9F0A', isAmber],
            [boxH * 0.3, '#30D158', isGreen],
          ]
          for (const [dy, col, active] of lights) {
            ctx.fillStyle = active ? col : 'rgba(255,255,255,0.10)'
            ctx.beginPath()
            ctx.arc(poleTop.x, poleTop.y + dy, r, 0, Math.PI * 2)
            ctx.fill()
          }

          if (sem.countdown > 0 && sem.countdown < 99) {
            ctx.font = `600 ${Math.max(11, Math.round(boxW * 0.85))}px "Instrument Sans Variable", "Inter Variable", sans-serif`
            ctx.fillStyle = '#ffffff'
            ctx.textAlign = 'center'
            ctx.fillText(`${Math.ceil(sem.countdown)}s`, poleTop.x, poleTop.y - boxH * 0.68)
          }
          ctx.restore()
        }
      }

      // 9. Smooth & render AI / TMP vehicles (depth-sorted far-to-near)
      const map = smoothRef.current
      const alpha = Math.min(1, dt * 14)
      const drawVeh = (v: AssistVehicle) => {
        const prev = map.get(v.id)
        const sr = prev ? prev.right + (v.right - prev.right) * alpha : v.right
        const sf = prev ? prev.forward + (v.forward - prev.forward) * alpha : v.forward
        const syaw = prev ? prev.relYaw + (v.relYaw - prev.relYaw) * alpha : v.relYaw
        map.set(v.id, { right: sr, forward: sf, relYaw: syaw, lastSeen: ts })

        const isLead = scene.leadVehicle?.id === v.id
        const inBlind =
          ((scene.leftBlindSpot && sr < -1.8) || (scene.rightBlindSpot && sr > 1.8)) &&
          sf >= -16 &&
          sf <= 7.5
        const isPolice = v.kind === 4

        const bodyPal: PrismPalette = inBlind
          ? { roof: '#ff6961', side: '#c8342d', rear: '#9f231e', front: '#b32d27', edge: 'rgba(255,255,255,0.18)' }
          : isLead
            ? { roof: '#dce8f8', side: '#8398b3', rear: '#5f728b', front: '#6e839e', edge: 'rgba(255,255,255,0.2)' }
            : isPolice
              ? { roof: '#8cbcff', side: '#3d6ea8', rear: '#2c5382', front: '#356299', edge: 'rgba(255,255,255,0.16)' }
              : { roof: '#98a2b3', side: '#525b6b', rear: '#3c4352', front: '#474f60', edge: 'rgba(255,255,255,0.12)' }

        const cabinPal: PrismPalette = {
          roof: inBlind ? '#ff857d' : isLead ? '#eaf2fc' : '#aeb7c6',
          side: '#1a202c',
          rear: '#141923',
          front: '#1e2533',
          edge: 'rgba(255,255,255,0.08)',
        }

        if (night && v.headlights && sf > 0 && sf < 95) {
          const nose = projectEgo(sr, 0.5, sf + v.length * 0.5, w, h)
          const beamL = projectEgo(sr - 1.4, 0.08, sf + v.length * 0.5 + 13, w, h)
          const beamR = projectEgo(sr + 1.4, 0.08, sf + v.length * 0.5 + 13, w, h)
          if (nose && beamL && beamR) {
            ctx.fillStyle = 'rgba(255, 250, 224, 0.09)'
            drawPolygon(ctx, [
              [nose.x, nose.y],
              [beamL.x, beamL.y],
              [beamR.x, beamR.y],
            ])
            ctx.fill()
          }
        }

        drawVehicleModel(ctx, sr, sf, v.width, v.length, v.height, syaw, v.kind, w, h, {
          body: bodyPal,
          cabin: cabinPal,
          braking: v.braking,
          isLead,
          isPlayer: false,
          accent,
        })

        // Clean Apple-style ACC distance pill above lead vehicle (clamped below top indicator rail)
        if (isLead) {
          const tag = projectEgo(sr, v.height + 1.15, sf, w, h)
          if (tag) {
            const pillY = Math.max(preview ? 26 : 52, tag.y)
            const label = `${Math.max(1, Math.round(sf))} m`
            ctx.save()
            ctx.font = '600 13px "Instrument Sans Variable", "Inter Variable", sans-serif'
            const tw = ctx.measureText(label).width + 18
            ctx.fillStyle = 'rgba(20, 20, 24, 0.88)'
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)'
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.roundRect(tag.x - tw / 2, pillY - 12, tw, 24, 12)
            ctx.fill()
            ctx.stroke()
            ctx.fillStyle = '#ffffff'
            ctx.textAlign = 'center'
            ctx.fillText(label, tag.x, pillY + 4.5)
            ctx.restore()
          }
        }
      }

      for (const v of scene.vehicles) {
        if (v.forward >= 0) drawVeh(v)
      }

      // 10. Sculpted player semi (+ articulated trailer)
      const isBus = s.profile.vehicleId.includes('bus') || s.profile.vehicleId.includes('coach')
      const isCar = s.profile.vehicleId.includes('car.')
      const playerBraking = Boolean(t.lightBrake || (t.effectiveBrake ?? 0) > 0.05)

      // Soft player headlight beam at night
      if (night) {
        const nose = projectEgo(0, 0.65, 3.0, w, h)
        const farL = projectEgo(-4.2, 0.06, 30, w, h)
        const farR = projectEgo(4.2, 0.06, 30, w, h)
        if (nose && farL && farR) {
          const hl = ctx.createLinearGradient(0, farL.y, 0, nose.y)
          hl.addColorStop(0, 'rgba(255, 252, 235, 0.0)')
          hl.addColorStop(1, 'rgba(255, 252, 235, 0.14)')
          ctx.fillStyle = hl
          drawPolygon(ctx, [
            [nose.x, nose.y],
            [farL.x, farL.y],
            [farR.x, farR.y],
          ])
          ctx.fill()
        }
      }

      const egoBodyPal: PrismPalette = {
        roof: '#f4f6fa',
        side: '#a5aebd',
        rear: '#7c8596',
        front: '#8d97a8',
        edge: 'rgba(255, 255, 255, 0.26)',
      }
      const egoCabinPal: PrismPalette = {
        roof: '#ffffff',
        side: '#171c26',
        rear: '#121620',
        front: '#1e2432',
        edge: 'rgba(255, 255, 255, 0.14)',
      }

      drawVehicleModel(
        ctx,
        0,
        0.6,
        isCar ? 2.0 : 2.58,
        isBus ? 11.2 : isCar ? 4.6 : 5.6,
        isCar ? 1.5 : 3.7,
        0,
        isCar ? 0 : isBus ? 2 : 1,
        w,
        h,
        {
          body: egoBodyPal,
          cabin: egoCabinPal,
          braking: playerBraking && !t.trailerConnected,
          isLead: false,
          isPlayer: true,
          accent,
        },
      )

      if (t.trailerConnected && !isBus && !isCar) {
        const rawLen = t.trailerLength && t.trailerLength > 4 ? t.trailerLength : 13.0
        // Keep visible portion of coupled trailer inside chase-camera frustum
        const visLen = Math.min(rawLen, 7.6)
        const trYaw =
          t.trailerHeading !== undefined
            ? ((t.trailerHeading - t.heading + 0.5) % 1) - 0.5
            : 0
        drawVehicleModel(
          ctx,
          Math.sin(trYaw * Math.PI * 2) * 2.2,
          -visLen * 0.5 - 2.3,
          2.55,
          visLen,
          3.9,
          trYaw * Math.PI * 2,
          3,
          w,
          h,
          {
            body: {
              roof: '#e4e8ef',
              side: '#919aa9',
              rear: '#677080',
              front: '#7b8494',
              edge: 'rgba(255, 255, 255, 0.2)',
            },
            cabin: egoCabinPal,
            braking: playerBraking,
            isLead: false,
            isPlayer: true,
            accent,
          },
        )
      }

      for (const v of scene.vehicles) {
        if (v.forward < 0) drawVeh(v)
      }

      for (const [id, entry] of map.entries()) {
        if (ts - entry.lastSeen > 1500) map.delete(id)
      }

      if (!preview) {
        rafId = requestAnimationFrame(render)
      }
    }

    rafId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(rafId)
  }, [preview])

  return <canvas ref={canvasRef} className="cl-assist-canvas" />
}
