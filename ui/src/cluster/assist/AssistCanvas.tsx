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

function drawPolygon(ctx: CanvasRenderingContext2D, pts: [number, number][]) {
  if (pts.length < 3) return
  ctx.beginPath()
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  ctx.closePath()
}

function drawProjectedBox(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cz: number,
  halfW: number,
  halfL: number,
  h: number,
  yaw: number,
  w: number,
  hh: number,
  fillTop: string,
  fillSide: string,
  strokeColor: string,
) {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const local: [number, number][] = [
    [-halfW, -halfL],
    [halfW, -halfL],
    [halfW, halfL],
    [-halfW, halfL],
  ]
  const basePts = local.map(([lx, lz]) => {
    const rx = cx + lx * cos - lz * sin
    const rz = cz + lx * sin + lz * cos
    return projectEgo(rx, 0.1, rz, w, hh)
  })
  const topPts = local.map(([lx, lz]) => {
    const rx = cx + lx * cos - lz * sin
    const rz = cz + lx * sin + lz * cos
    return projectEgo(rx, h, rz, w, hh)
  })
  if (basePts.some((p) => !p) || topPts.some((p) => !p)) return
  const b = basePts as { x: number; y: number }[]
  const t = topPts as { x: number; y: number }[]

  // Ground shadow
  ctx.save()
  ctx.fillStyle = 'rgba(0,0,0,0.42)'
  drawPolygon(
    ctx,
    b.map((p) => [p.x, p.y]),
  )
  ctx.fill()

  // Sides (back, left, right, front)
  const faces: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
  ]
  ctx.fillStyle = fillSide
  ctx.strokeStyle = strokeColor
  ctx.lineWidth = 1.2
  for (const [i, j] of faces) {
    drawPolygon(ctx, [
      [b[i].x, b[i].y],
      [b[j].x, b[j].y],
      [t[j].x, t[j].y],
      [t[i].x, t[i].y],
    ])
    ctx.fill()
    ctx.stroke()
  }

  // Roof
  ctx.fillStyle = fillTop
  drawPolygon(
    ctx,
    t.map((p) => [p.x, p.y]),
  )
  ctx.fill()
  ctx.stroke()
  ctx.restore()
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
      const accent = s.settings.accentColor || '#38BDF8'

      // 1. Sky & horizon gradient
      const bg = ctx.createLinearGradient(0, 0, 0, h)
      if (night) {
        bg.addColorStop(0, '#040814')
        bg.addColorStop(0.36, '#0b152a')
        bg.addColorStop(0.5, '#09101d')
        bg.addColorStop(1, '#05080f')
      } else {
        bg.addColorStop(0, '#0a1222')
        bg.addColorStop(0.36, '#132038')
        bg.addColorStop(0.5, '#0f1726')
        bg.addColorStop(1, '#080d17')
      }
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, w, h)

      // Compute gentle road curvature from active routeNodes or steering wheel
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

      // 2. Translucent roadside buildings (procedural horizon silhouettes moving with speed)
      if (s.settings.showAssistBuildings) {
        const spacing = 26
        const phase = ((t.z * 0.6) % spacing + spacing) % spacing
        for (let z = 110; z >= 12; z -= spacing) {
          const f = z - phase
          if (f < 8) continue
          const curve = roadOffsetAt(f)
          for (const side of [-1, 1]) {
            const bx = curve + side * 14.5
            const bw = 3.8
            const bh = 6 + ((Math.abs(Math.floor(z * 1.7 + side * 5)) % 4) * 2.2)
            drawProjectedBox(
              ctx,
              bx,
              f,
              bw * 0.5,
              4.2,
              bh,
              0,
              w,
              h,
              'rgba(148, 163, 184, 0.14)',
              'rgba(100, 116, 139, 0.10)',
              'rgba(148, 163, 184, 0.18)',
            )
          }
        }
      }

      // 3. Asphalt ribbon (3 lanes: left, ego, right)
      const steps = 26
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
        asphalt.addColorStop(0, 'rgba(30, 41, 59, 0.25)')
        asphalt.addColorStop(0.5, 'rgba(20, 29, 44, 0.92)')
        asphalt.addColorStop(1, 'rgba(13, 19, 31, 0.98)')
        ctx.fillStyle = asphalt
        drawPolygon(ctx, [...roadLeft, ...roadRight])
        ctx.fill()
      }

      // 4. Blind-spot red warning lane glow
      const drawBlindSpotGlow = (laneCenterX: number) => {
        const lPts: [number, number][] = []
        const rPts: [number, number][] = []
        for (let i = 0; i <= 12; i++) {
          const fwd = -10 + (i / 12) * 32
          const cx = roadOffsetAt(fwd) + laneCenterX
          const pl = projectEgo(cx - laneW * 0.48, 0.02, fwd, w, h)
          const pr = projectEgo(cx + laneW * 0.48, 0.02, fwd, w, h)
          if (pl && pr) {
            lPts.push([pl.x, pl.y])
            rPts.unshift([pr.x, pr.y])
          }
        }
        if (lPts.length > 2) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.30)'
          drawPolygon(ctx, [...lPts, ...rPts])
          ctx.fill()
        }
      }
      if (scene.leftBlindSpot) drawBlindSpotGlow(-laneW)
      if (scene.rightBlindSpot) drawBlindSpotGlow(laneW)

      // 5. Blue glowing navigation carpet in ego lane when navigating
      if (s.nav?.active || t.navigationDistance > 50) {
        const lPts: [number, number][] = []
        const rPts: [number, number][] = []
        const limitFwd = scene.leadVehicle ? Math.min(82, scene.leadVehicle.forward - 3.5) : 82
        for (let i = 0; i <= 16; i++) {
          const fwd = 2 + (i / 16) * Math.max(10, limitFwd)
          const cx = roadOffsetAt(fwd)
          const pl = projectEgo(cx - 1.12, 0.03, fwd, w, h)
          const pr = projectEgo(cx + 1.12, 0.03, fwd, w, h)
          if (pl && pr) {
            lPts.push([pl.x, pl.y])
            rPts.unshift([pr.x, pr.y])
          }
        }
        if (lPts.length > 2) {
          const navGrad = ctx.createLinearGradient(0, h * 0.36, 0, h * 0.9)
          navGrad.addColorStop(0, `${accent}10`)
          navGrad.addColorStop(0.5, `${accent}55`)
          navGrad.addColorStop(1, `${accent}88`)
          ctx.fillStyle = navGrad
          drawPolygon(ctx, [...lPts, ...rPts])
          ctx.fill()
        }
      }

      // 6. Lane markings (ETS2 white vs ATS double-yellow left divider)
      const drawLaneLine = (offsetX: number, color: string, dashed: boolean, lineW: number) => {
        ctx.save()
        ctx.strokeStyle = color
        ctx.lineWidth = lineW
        ctx.lineCap = 'round'
        if (dashed) {
          for (let fwd = -8; fwd < 128; fwd += 12) {
            const z0 = fwd - dashOffset
            const z1 = z0 + 5.2
            if (z1 < -8) continue
            const p0 = projectEgo(roadOffsetAt(z0) + offsetX, 0.02, Math.max(-8, z0), w, h)
            const p1 = projectEgo(roadOffsetAt(z1) + offsetX, 0.02, z1, w, h)
            if (!p0 || !p1) continue
            ctx.beginPath()
            ctx.moveTo(p0.x, p0.y)
            ctx.lineTo(p1.x, p1.y)
            ctx.stroke()
          }
        } else {
          ctx.beginPath()
          let started = false
          for (let i = 0; i <= steps; i++) {
            const fwd = -10 + (i / steps) * 135
            const p = projectEgo(roadOffsetAt(fwd) + offsetX, 0.02, fwd, w, h)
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

      const outerColor = 'rgba(226, 232, 240, 0.45)'
      const innerColor = s.isAts ? 'rgba(250, 204, 21, 0.78)' : 'rgba(226, 232, 240, 0.65)'
      drawLaneLine(-laneW * 1.5, outerColor, false, 2.2)
      drawLaneLine(laneW * 1.5, outerColor, false, 2.2)
      drawLaneLine(-laneW * 0.5, innerColor, !s.isAts, 2.4)
      if (s.isAts) {
        drawLaneLine(-laneW * 0.5 - 0.16, innerColor, false, 1.8)
      }
      drawLaneLine(laneW * 0.5, 'rgba(226, 232, 240, 0.65)', true, 2.4)

      // 7. Reverse steering trajectory curves
      if (t.gear < 0 || t.speed < -0.25) {
        const traj = reverseTrajectory(t.steering || 0)
        ctx.save()
        ctx.strokeStyle = '#f59e0b'
        ctx.lineWidth = 3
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

      // 8. Traffic light ahead + red stop line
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
            ctx.strokeStyle = isRed ? '#ef4444' : '#f59e0b'
            ctx.lineWidth = 5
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
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.7)'
          ctx.lineWidth = Math.max(1.5, poleTop.scale * 0.14)
          ctx.beginPath()
          ctx.moveTo(poleBase.x, poleBase.y)
          ctx.lineTo(poleTop.x, poleTop.y)
          ctx.stroke()

          const boxW = Math.max(12, poleTop.scale * 0.72)
          const boxH = boxW * 2.3
          ctx.fillStyle = '#0f172a'
          ctx.strokeStyle = 'rgba(255,255,255,0.28)'
          ctx.lineWidth = 1.5
          ctx.beginPath()
          ctx.roundRect(poleTop.x - boxW / 2, poleTop.y - boxH / 2, boxW, boxH, 4)
          ctx.fill()
          ctx.stroke()

          const r = boxW * 0.28
          const lights: [number, string, boolean][] = [
            [-boxH * 0.3, '#ef4444', isRed],
            [0, '#f59e0b', isAmber],
            [boxH * 0.3, '#22c55e', isGreen],
          ]
          for (const [dy, col, active] of lights) {
            ctx.fillStyle = active ? col : 'rgba(255,255,255,0.12)'
            ctx.beginPath()
            ctx.arc(poleTop.x, poleTop.y + dy, r, 0, Math.PI * 2)
            ctx.fill()
          }

          if (sem.countdown > 0 && sem.countdown < 99) {
            ctx.font = `700 ${Math.max(11, Math.round(boxW * 0.85))}px system-ui`
            ctx.fillStyle = '#ffffff'
            ctx.textAlign = 'center'
            ctx.fillText(`${Math.ceil(sem.countdown)}s`, poleTop.x, poleTop.y - boxH * 0.65)
          }
          ctx.restore()
        }
      }

      // 9. Smooth & render AI / TMP vehicles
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
        const fillTop = inBlind
          ? 'rgba(239, 68, 68, 0.88)'
          : isLead
            ? accent
            : isPolice
              ? '#60a5fa'
              : v.kind === 1 || v.kind === 2
                ? '#cbd5e1'
                : '#94a3b8'
        const fillSide = inBlind
          ? 'rgba(185, 28, 28, 0.92)'
          : isLead
            ? `${accent}cc`
            : '#475569'
        const stroke = inBlind ? '#fecaca' : isLead ? '#e0f2fe' : 'rgba(255,255,255,0.28)'

        // Night headlight cone
        if (night && v.headlights && sf > 0 && sf < 95) {
          const nose = projectEgo(sr, 0.5, sf + v.length * 0.5, w, h)
          const beamL = projectEgo(sr - 1.6, 0.1, sf + v.length * 0.5 + 14, w, h)
          const beamR = projectEgo(sr + 1.6, 0.1, sf + v.length * 0.5 + 14, w, h)
          if (nose && beamL && beamR) {
            ctx.fillStyle = 'rgba(254, 249, 195, 0.14)'
            drawPolygon(ctx, [
              [nose.x, nose.y],
              [beamL.x, beamL.y],
              [beamR.x, beamR.y],
            ])
            ctx.fill()
          }
        }

        drawProjectedBox(
          ctx,
          sr,
          sf,
          v.width * 0.48,
          v.length * 0.48,
          v.height,
          syaw,
          w,
          h,
          fillTop,
          fillSide,
          stroke,
        )

        // Brake light glow on rear
        if (v.braking) {
          const rearL = projectEgo(sr - v.width * 0.34, v.height * 0.42, sf - v.length * 0.5, w, h)
          const rearR = projectEgo(sr + v.width * 0.34, v.height * 0.42, sf - v.length * 0.5, w, h)
          if (rearL && rearR) {
            ctx.save()
            ctx.fillStyle = '#ef4444'
            ctx.shadowColor = '#ef4444'
            ctx.shadowBlur = 14
            const r = Math.max(3, rearL.scale * 0.22)
            ctx.beginPath()
            ctx.arc(rearL.x, rearL.y, r, 0, Math.PI * 2)
            ctx.arc(rearR.x, rearR.y, r, 0, Math.PI * 2)
            ctx.fill()
            ctx.restore()
          }
        }

        // ACC lead distance badge
        if (isLead) {
          const tag = projectEgo(sr, v.height + 1.1, sf, w, h)
          if (tag) {
            const label = `${Math.max(1, Math.round(sf))} m`
            ctx.save()
            ctx.font = '700 13px system-ui'
            const tw = ctx.measureText(label).width + 16
            ctx.fillStyle = 'rgba(15, 23, 42, 0.85)'
            ctx.strokeStyle = accent
            ctx.lineWidth = 1.5
            ctx.beginPath()
            ctx.roundRect(tag.x - tw / 2, tag.y - 12, tw, 24, 12)
            ctx.fill()
            ctx.stroke()
            ctx.fillStyle = '#f8fafc'
            ctx.textAlign = 'center'
            ctx.fillText(label, tag.x, tag.y + 4)
            ctx.restore()
          }
        }
      }

      for (const v of scene.vehicles) {
        if (v.forward >= 0) drawVeh(v)
      }

      // 10. Articulating player truck (+ coupled trailer)
      const isBus = s.profile.vehicleId.includes('bus') || s.profile.vehicleId.includes('coach')
      const isCar = s.profile.vehicleId.includes('car.')
      if (t.trailerConnected && !isBus && !isCar) {
        const trLen = t.trailerLength && t.trailerLength > 4 ? t.trailerLength : 13.0
        const trYaw =
          t.trailerHeading !== undefined
            ? ((t.trailerHeading - t.heading + 0.5) % 1) - 0.5
            : 0
        drawProjectedBox(
          ctx,
          Math.sin(trYaw * Math.PI * 2) * 3.5,
          -trLen * 0.52 - 1.8,
          1.26,
          trLen * 0.46,
          3.95,
          trYaw * Math.PI * 2,
          w,
          h,
          '#e2e8f0',
          '#64748b',
          'rgba(255,255,255,0.45)',
        )
      }

      // Player headlight cones at night
      if (night) {
        const nose = projectEgo(0, 0.7, 3.0, w, h)
        const farL = projectEgo(-4.5, 0.1, 32, w, h)
        const farR = projectEgo(4.5, 0.1, 32, w, h)
        if (nose && farL && farR) {
          const hl = ctx.createLinearGradient(0, farL.y, 0, nose.y)
          hl.addColorStop(0, 'rgba(254, 249, 195, 0.02)')
          hl.addColorStop(1, 'rgba(254, 249, 195, 0.22)')
          ctx.fillStyle = hl
          drawPolygon(ctx, [
            [nose.x, nose.y],
            [farL.x, farL.y],
            [farR.x, farR.y],
          ])
          ctx.fill()
        }
      }

      drawProjectedBox(
        ctx,
        0,
        0.5,
        isCar ? 0.98 : 1.28,
        isBus ? 5.6 : isCar ? 2.3 : 2.8,
        isCar ? 1.5 : 3.7,
        0,
        w,
        h,
        '#f8fafc',
        '#94a3b8',
        accent,
      )

      // Player brake lights
      if (t.lightBrake || (t.effectiveBrake ?? 0) > 0.05) {
        const rl = projectEgo(-0.95, 0.9, -2.3, w, h)
        const rr = projectEgo(0.95, 0.9, -2.3, w, h)
        if (rl && rr) {
          ctx.save()
          ctx.fillStyle = '#ef4444'
          ctx.shadowColor = '#ef4444'
          ctx.shadowBlur = 18
          ctx.beginPath()
          ctx.arc(rl.x, rl.y, 6, 0, Math.PI * 2)
          ctx.arc(rr.x, rr.y, 6, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }
      }

      // Draw vehicles slightly behind the cab last (painter's order)
      for (const v of scene.vehicles) {
        if (v.forward < 0) drawVeh(v)
      }

      // Prune stale interpolation entries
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
