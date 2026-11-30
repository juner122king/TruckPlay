import { useEffect, useRef } from 'react'
import { isInHost } from '../../shared/host'
import { toLngLat } from '../../cabin/maps/projection'
import type { ClusterState } from '../state/clusterStore'

interface Props {
  state: ClusterState
  preview?: boolean
  compact?: boolean
}

/**
 * Navigation map widget for `map`, `mapDials`, and `dials` (center=map).
 * - In `preview` mode (inside `cabin.html` Cluster app), draws a crisp zero-WebGL vector route canvas so the cabin
 *   WebView never allocates a duplicate MapLibre WebGL context.
 * - In `cluster.html` when `mapFolder` is ready, lazily mounts a lightweight MapLibre GL JS view following the truck,
 *   automatically cleaning up its WebGL context the instant the driver switches to a non-map view.
 */
export function ClusterMiniMap({ state, preview = false, compact = false }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const useLiveMapLibre = !preview && isInHost() && Boolean(state.mapFolder)

  // Lazy MapLibre GL JS mount (only in cluster.html when tiles exist)
  const mapRef = useRef<import('maplibre-gl').Map | null>(null)
  const initialPoseRef = useRef({
    x: state.telemetry.x,
    z: state.telemetry.z,
    heading: state.telemetry.heading,
  })
  useEffect(() => {
    initialPoseRef.current = {
      x: state.telemetry.x,
      z: state.telemetry.z,
      heading: state.telemetry.heading,
    }
  }, [state.telemetry.x, state.telemetry.z, state.telemetry.heading])

  useEffect(() => {
    if (!useLiveMapLibre || !containerRef.current || !state.mapFolder) return
    let cancelled = false

    const init = async () => {
      const maplibregl = (await import('maplibre-gl')).default
      if (cancelled || !containerRef.current) return
      const tilesUrl = `https://westplay.maps/${state.mapFolder}/tiles/{z}/{x}/{y}.pbf`
      const pose = initialPoseRef.current
      const [lng, lat] = toLngLat(pose.x, pose.z)
      const map = new maplibregl.Map({
        container: containerRef.current,
        interactive: false,
        attributionControl: false,
        center: [lng, lat],
        zoom: compact ? 13.6 : 14.3,
        pitch: compact ? 35 : 52,
        bearing: -(pose.heading * 360),
        style: {
          version: 8,
          sources: {
            game: { type: 'vector', tiles: [tilesUrl], minzoom: 4, maxzoom: 14 },
          },
          layers: [
            { id: 'bg', type: 'background', paint: { 'background-color': '#0b1220' } },
            {
              id: 'roads',
              type: 'line',
              source: 'game',
              'source-layer': 'roads',
              paint: { 'line-color': '#334155', 'line-width': 3.5 },
            },
            {
              id: 'highways',
              type: 'line',
              source: 'game',
              'source-layer': 'roads',
              filter: ['==', ['get', 'kind'], 'motorway'],
              paint: { 'line-color': '#475569', 'line-width': 5.5 },
            },
          ],
        },
      })
      mapRef.current = map
    }

    void init()
    return () => {
      cancelled = true
      mapRef.current?.remove()
      mapRef.current = null
    }
  }, [useLiveMapLibre, state.mapFolder, compact])

  // Follow truck camera smoothly on live MapLibre
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const [lng, lat] = toLngLat(state.telemetry.x, state.telemetry.z)
    map.jumpTo({
      center: [lng, lat],
      bearing: -(state.telemetry.heading * 360),
    })
  }, [state.telemetry.x, state.telemetry.z, state.telemetry.heading])

  // Lightweight vector route canvas fallback / preview
  useEffect(() => {
    if (useLiveMapLibre) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const w = compact ? 360 : 760
    const h = compact ? 300 : 380
    canvas.width = w
    canvas.height = h

    // Dark map surface
    const grad = ctx.createLinearGradient(0, 0, 0, h)
    grad.addColorStop(0, '#0a1222')
    grad.addColorStop(1, '#0d1729')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)

    // Subtle map grid moving with ego world position
    const gx = (((-state.telemetry.x * 0.4) % 48) + 48) % 48
    const gy = (((-state.telemetry.z * 0.4) % 48) + 48) % 48
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)'
    ctx.lineWidth = 1
    for (let x = gx; x < w; x += 48) {
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, h)
      ctx.stroke()
    }
    for (let y = gy; y < h; y += 48) {
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(w, y)
      ctx.stroke()
    }

    // Secondary road network lines
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.45)'
    ctx.lineWidth = 8
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(w * 0.14, h)
    ctx.quadraticCurveTo(w * 0.42, h * 0.55, w * 0.88, h * 0.18)
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(w * 0.08, h * 0.34)
    ctx.quadraticCurveTo(w * 0.52, h * 0.42, w * 0.92, h * 0.62)
    ctx.stroke()

    // Active route polyline (real routeNodes if available, else stylized ahead curve)
    const accent = state.settings.accentColor || '#38BDF8'
    ctx.save()
    ctx.strokeStyle = accent
    ctx.shadowColor = accent
    ctx.shadowBlur = 12
    ctx.lineWidth = 9
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()

    if (state.routeNodes && state.routeNodes.length > state.routeNext + 1) {
      const rad = state.telemetry.heading * Math.PI * 2
      const fx = -Math.sin(rad)
      const fz = -Math.cos(rad)
      const rx = Math.cos(rad)
      const rz = -Math.sin(rad)
      const scale = compact ? 0.55 : 0.72
      const end = Math.min(state.routeNodes.length, state.routeNext + 60)
      let started = false
      for (let i = state.routeNext; i < end; i++) {
        const n = state.routeNodes[i]
        const dx = n[0] - state.telemetry.x
        const dz = n[1] - state.telemetry.z
        const right = dx * rx + dz * rz
        const forward = dx * fx + dz * fz
        const sx = w * 0.5 + right * scale
        const sy = h * 0.72 - forward * scale
        if (!started) {
          ctx.moveTo(sx, sy)
          started = true
        } else {
          ctx.lineTo(sx, sy)
        }
      }
    } else {
      ctx.moveTo(w * 0.5, h * 0.96)
      ctx.lineTo(w * 0.5, h * 0.52)
      ctx.quadraticCurveTo(w * 0.5, h * 0.34, w * 0.68, h * 0.14)
    }
    ctx.stroke()
    ctx.restore()

    // Ego navigation chevron
    const cx = w * 0.5
    const cy = h * 0.72
    ctx.save()
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = accent
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(cx, cy - 16)
    ctx.lineTo(cx + 12, cy + 12)
    ctx.lineTo(cx, cy + 5)
    ctx.lineTo(cx - 12, cy + 12)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }, [useLiveMapLibre, compact, state.telemetry.x, state.telemetry.z, state.telemetry.heading, state.routeNodes, state.routeNext, state.settings.accentColor])

  return (
    <div className="cl-minimap">
      {useLiveMapLibre ? (
        <div ref={containerRef} className="cl-minimap-gl" />
      ) : (
        <canvas ref={canvasRef} className="cl-minimap-canvas" />
      )}
    </div>
  )
}
