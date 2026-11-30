import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-csp-worker.js?url'
import type { GeoJSONSource, Map as MapLibreMap, Marker } from 'maplibre-gl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { bearingOf, zoomForSpeed } from '../../cabin/maps/camera'
import { toLngLat } from '../../cabin/maps/projection'
import { routeSpans, type Spans } from '../../cabin/maps/route'
import { addSeaProtocol } from '../../cabin/maps/seaTiles'
import { isInHost } from '../../shared/host'
import type { ClusterState } from '../state/clusterStore'
import {
  buildClusterMapStyle,
  buildClusterRouteGeoJson,
  CLUSTER_ROUTE_FILL_LAYER,
  CLUSTER_ROUTE_SOURCE,
  type ClusterMapManifest,
  loadClusterMapManifest,
} from './clusterMapStyle'

interface Props {
  state: ClusterState
  preview?: boolean
  compact?: boolean
}

let workerConfigured = false

function clusterZoom(speedMs: number, compact: boolean): number {
  return zoomForSpeed(speedMs) - (compact ? 0.85 : 0.35)
}

function cameraPadding(el: HTMLElement | null, compact: boolean) {
  const h = el?.clientHeight ?? (compact ? 220 : 500)
  return { top: Math.round(h * (compact ? 0.24 : 0.28)), bottom: 0, left: 0, right: 0 }
}

function createPuckElement(compact: boolean): HTMLDivElement {
  const el = document.createElement('div')
  el.className = compact ? 'cl-map-puck cl-map-puck-compact' : 'cl-map-puck'
  el.innerHTML =
    '<svg viewBox="0 0 36 36" fill="none" aria-hidden="true">' +
    '<circle cx="18" cy="18" r="13.5" fill="#0c0f15" stroke="#ffffff" stroke-width="2.4" />' +
    '<path d="M18 9.2L24.2 23.6L18 20.1L11.8 23.6Z" fill="var(--cl-accent, #0a84ff)" />' +
    '</svg>'
  return el
}

/**
 * Apple Maps Dark Mode navigation viewport for `map`, `mapDials`, and `dials` (center=map).
 * - In `preview` mode (inside `cabin.html` Cluster app) or when no exported game map is active,
 *   renders a lightweight Apple Maps dark vector canvas.
 * - In live in-game `cluster.html` when `mapFolder` is ready, loads `map.json` (including versioned
 *   tile folders, `westplay-sea://` tiles, and road surfaces), configures MapLibre's CSP worker, and
 *   renders the real game roads, active GPS route polyline, and CarPlay Ultra truck navigation puck.
 */
export function ClusterMiniMap({ state, preview = false, compact = false }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const wantsLiveMap = !preview && isInHost() && state.gameRunning && Boolean(state.mapFolder)
  const manifestKey = wantsLiveMap && state.mapFolder ? `${state.mapFolder}#${state.mapBuilt ?? ''}` : null

  const [manifestState, setManifestState] = useState<{
    key: string
    manifest: ClusterMapManifest | null
    failed: boolean
  } | null>(null)
  const [mapReadyKey, setMapReadyKey] = useState<string | null>(null)
  const [mapFailedKey, setMapFailedKey] = useState<string | null>(null)

  useEffect(() => {
    if (!manifestKey || !state.mapFolder) return
    let active = true
    void loadClusterMapManifest(state.mapFolder, state.mapBuilt).then((manifest) => {
      if (!active) return
      setManifestState({ key: manifestKey, manifest, failed: manifest === null })
    })
    return () => {
      active = false
    }
  }, [manifestKey, state.mapFolder, state.mapBuilt])

  const activeManifest = manifestKey && manifestState?.key === manifestKey ? manifestState.manifest : null
  const useLiveMapLibre = Boolean(manifestKey && activeManifest && mapFailedKey !== manifestKey)
  const liveMapReady = useLiveMapLibre && mapReadyKey === manifestKey

  const spans: Spans = useMemo(() => {
    if (!state.routeNodes || state.routeNodes.length < 2) return []
    const nodes = state.routeNodes.map(([x, z, fx, fz]) => ({
      position: [x, z] as [number, number],
      forward: [fx, fz] as [number, number],
    }))
    return routeSpans(nodes, state.routePaths, state.routeShifts)
  }, [state.routeNodes, state.routePaths, state.routeShifts])

  const mapRef = useRef<MapLibreMap | null>(null)
  const markerRef = useRef<Marker | null>(null)
  const styleLoadedRef = useRef(false)
  const lastRouteSyncRef = useRef<{ spans: Spans | null; routeNext: number; x: number; z: number } | null>(null)

  const latestRef = useRef({
    x: state.telemetry.x,
    z: state.telemetry.z,
    heading: state.telemetry.heading,
    speed: state.telemetry.speed,
    accentColor: state.settings.accentColor || '#0A84FF',
    spans,
    routeNext: state.routeNext,
    compact,
  })
  useEffect(() => {
    latestRef.current = {
      x: state.telemetry.x,
      z: state.telemetry.z,
      heading: state.telemetry.heading,
      speed: state.telemetry.speed,
      accentColor: state.settings.accentColor || '#0A84FF',
      spans,
      routeNext: state.routeNext,
      compact,
    }
  })

  // Mount MapLibre once the manifest for the current map build is ready.
  useEffect(() => {
    if (!useLiveMapLibre || !activeManifest || !manifestKey || !containerRef.current) return
    let cancelled = false
    let observer: ResizeObserver | null = null

    const init = async () => {
      try {
        const maplibregl = (await import('maplibre-gl')).default
        if (cancelled || !containerRef.current) return

        if (!workerConfigured) {
          maplibregl.setWorkerUrl(workerUrl)
          workerConfigured = true
        }
        addSeaProtocol(maplibregl)

        const latest = latestRef.current
        const center = toLngLat(latest.x, latest.z)
        const map = new maplibregl.Map({
          container: containerRef.current,
          interactive: false,
          attributionControl: false,
          fadeDuration: 0,
          center,
          zoom: clusterZoom(latest.speed, latest.compact),
          pitch: latest.compact ? 42 : 52,
          bearing: bearingOf(latest.heading),
          style: buildClusterMapStyle(activeManifest, latest.accentColor),
        })
        map.setPadding(cameraPadding(containerRef.current, latest.compact))

        const marker = new maplibregl.Marker({
          element: createPuckElement(latest.compact),
          anchor: 'center',
          pitchAlignment: 'viewport',
          rotationAlignment: 'viewport',
        })
          .setLngLat(center)
          .addTo(map)

        styleLoadedRef.current = false
        lastRouteSyncRef.current = null
        mapRef.current = map
        markerRef.current = marker

        const syncLoadedState = () => {
          if (cancelled || mapRef.current !== map) return
          styleLoadedRef.current = true
          setMapReadyKey(manifestKey)
          const cur = latestRef.current
          const pos = toLngLat(cur.x, cur.z)
          marker.setLngLat(pos)
          map.jumpTo({
            center: pos,
            bearing: bearingOf(cur.heading),
            zoom: clusterZoom(cur.speed, cur.compact),
            pitch: cur.compact ? 42 : 52,
            padding: cameraPadding(containerRef.current, cur.compact),
          })
          const routeSource = map.getSource(CLUSTER_ROUTE_SOURCE) as GeoJSONSource | undefined
          if (routeSource) {
            routeSource.setData(buildClusterRouteGeoJson(cur.spans, cur.routeNext, cur.x, cur.z, cur.heading))
            lastRouteSyncRef.current = { spans: cur.spans, routeNext: cur.routeNext, x: cur.x, z: cur.z }
          }
          if (map.getLayer(CLUSTER_ROUTE_FILL_LAYER)) {
            map.setPaintProperty(CLUSTER_ROUTE_FILL_LAYER, 'line-color', cur.accentColor)
          }
        }

        map.on('load', syncLoadedState)
        map.on('error', (ev) => {
          console.warn('cluster minimap error:', ev.error?.message ?? ev)
        })

        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => {
            if (cancelled || mapRef.current !== map) return
            map.resize()
            const cur = latestRef.current
            map.jumpTo({
              center: toLngLat(cur.x, cur.z),
              bearing: bearingOf(cur.heading),
              zoom: clusterZoom(cur.speed, cur.compact),
              pitch: cur.compact ? 42 : 52,
              padding: cameraPadding(containerRef.current, cur.compact),
            })
          })
          observer.observe(containerRef.current)
        }
      } catch (err) {
        console.warn('cluster minimap WebGL init failed, falling back to 2D canvas:', err)
        if (!cancelled) setMapFailedKey(manifestKey)
      }
    }

    void init()
    return () => {
      cancelled = true
      observer?.disconnect()
      styleLoadedRef.current = false
      lastRouteSyncRef.current = null
      markerRef.current?.remove()
      markerRef.current = null
      mapRef.current?.remove()
      mapRef.current = null
    }
  }, [useLiveMapLibre, activeManifest, manifestKey, compact])

  // Follow truck position, heading, speed-adaptive zoom, and active GPS route live.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const pos = toLngLat(state.telemetry.x, state.telemetry.z)
    markerRef.current?.setLngLat(pos)
    map.jumpTo({
      center: pos,
      bearing: bearingOf(state.telemetry.heading),
      zoom: clusterZoom(state.telemetry.speed, compact),
      pitch: compact ? 42 : 52,
      padding: cameraPadding(containerRef.current, compact),
    })

    if (!styleLoadedRef.current) return
    const last = lastRouteSyncRef.current
    const movedEnough =
      !last ||
      last.spans !== spans ||
      last.routeNext !== state.routeNext ||
      (spans.length > 0 && Math.hypot(state.telemetry.x - last.x, state.telemetry.z - last.z) >= 1.5)
    if (movedEnough) {
      const routeSource = map.getSource(CLUSTER_ROUTE_SOURCE) as GeoJSONSource | undefined
      if (routeSource) {
        routeSource.setData(
          buildClusterRouteGeoJson(spans, state.routeNext, state.telemetry.x, state.telemetry.z, state.telemetry.heading),
        )
        lastRouteSyncRef.current = {
          spans,
          routeNext: state.routeNext,
          x: state.telemetry.x,
          z: state.telemetry.z,
        }
      }
    }
  }, [state.telemetry.x, state.telemetry.z, state.telemetry.heading, state.telemetry.speed, compact, spans, state.routeNext])

  // Keep route color synced with cluster accent color.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !styleLoadedRef.current) return
    if (map.getLayer(CLUSTER_ROUTE_FILL_LAYER)) {
      map.setPaintProperty(CLUSTER_ROUTE_FILL_LAYER, 'line-color', state.settings.accentColor || '#0A84FF')
    }
  }, [state.settings.accentColor])

  // Clean Apple Maps Dark Mode vector canvas fallback (cabin preview, demo mode, loading, or no map built).
  useEffect(() => {
    if (liveMapReady) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const rect = canvas.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = Math.max(240, Math.round((rect.width || (compact ? 420 : 1200)) * dpr))
    const h = Math.max(160, Math.round((rect.height || (compact ? 260 : 540)) * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }

    ctx.save()
    ctx.scale(dpr, dpr)
    const vw = w / dpr
    const vh = h / dpr

    const bg = ctx.createLinearGradient(0, 0, 0, vh)
    bg.addColorStop(0, '#06080c')
    bg.addColorStop(0.45, '#0b0f16')
    bg.addColorStop(1, '#07090e')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, vw, vh)

    const drawRoad = (fn: () => void, width: number, fill: string) => {
      ctx.save()
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.strokeStyle = '#040609'
      ctx.lineWidth = width + 3
      ctx.beginPath()
      fn()
      ctx.stroke()
      ctx.strokeStyle = fill
      ctx.lineWidth = width
      ctx.beginPath()
      fn()
      ctx.stroke()
      ctx.restore()
    }

    const driftY = (((state.telemetry.z * 0.25) % 90) + 90) % 90
    drawRoad(
      () => {
        ctx.moveTo(vw * 0.06, vh * 1.08)
        ctx.quadraticCurveTo(vw * 0.4, vh * 0.56 + driftY * 0.15, vw * 0.94, vh * 0.14)
      },
      compact ? 6 : 8.5,
      '#1a212d',
    )

    drawRoad(
      () => {
        ctx.moveTo(vw * 0.02, vh * 0.34 + driftY * 0.12)
        ctx.quadraticCurveTo(vw * 0.48, vh * 0.42 + driftY * 0.12, vw * 0.98, vh * 0.62)
      },
      compact ? 4.5 : 6.5,
      '#151b26',
    )

    drawRoad(
      () => {
        ctx.moveTo(vw * 0.24, vh * 0.04)
        ctx.quadraticCurveTo(vw * 0.32, vh * 0.52, vw * 0.25, vh * 0.98)
      },
      compact ? 4 : 5.5,
      '#141922',
    )

    drawRoad(
      () => {
        ctx.moveTo(vw * 0.72, vh * 0.06)
        ctx.quadraticCurveTo(vw * 0.78, vh * 0.48, vw * 0.84, vh * 0.96)
      },
      compact ? 3.5 : 5,
      '#131820',
    )

    const accent = state.settings.accentColor || '#0A84FF'
    const traceRoute = () => {
      if (spans.length > 0) {
        const rad = state.telemetry.heading * Math.PI * 2
        const fx = -Math.sin(rad)
        const fz = -Math.cos(rad)
        const rx = Math.cos(rad)
        const rz = -Math.sin(rad)
        const scale = compact ? 0.52 : 0.78
        const startSpan = Math.min(Math.max(state.routeNext - 1, 0), spans.length - 1)
        const endSpan = Math.min(spans.length, startSpan + 24)
        let started = false
        for (let s = startSpan; s < endSpan; s++) {
          for (const pt of spans[s]) {
            const dx = pt[0] - state.telemetry.x
            const dz = pt[1] - state.telemetry.z
            const right = dx * rx + dz * rz
            const forward = dx * fx + dz * fz
            const sx = vw * 0.5 + right * scale
            const sy = vh * 0.72 - forward * scale
            if (!started) {
              ctx.moveTo(sx, sy)
              started = true
            } else {
              ctx.lineTo(sx, sy)
            }
          }
        }
      } else {
        ctx.moveTo(vw * 0.5, vh * 1.04)
        ctx.lineTo(vw * 0.5, vh * 0.5)
        ctx.quadraticCurveTo(vw * 0.5, vh * 0.3, vw * 0.66, vh * 0.08)
      }
    }

    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.76)'
    ctx.lineWidth = compact ? 9 : 13
    ctx.beginPath()
    traceRoute()
    ctx.stroke()

    ctx.strokeStyle = accent
    ctx.lineWidth = compact ? 5.5 : 8.5
    ctx.beginPath()
    traceRoute()
    ctx.stroke()
    ctx.restore()

    const cx = vw * 0.5
    const cy = vh * 0.72
    const r = compact ? 13 : 18
    ctx.save()
    const halo = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, r * 2.1)
    halo.addColorStop(0, 'rgba(255, 255, 255, 0.16)')
    halo.addColorStop(1, 'rgba(255, 255, 255, 0)')
    ctx.fillStyle = halo
    ctx.beginPath()
    ctx.arc(cx, cy, r * 2.1, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = '#0c0f15'
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fill()

    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 2.4
    ctx.stroke()

    ctx.fillStyle = accent
    ctx.beginPath()
    ctx.moveTo(cx, cy - r * 0.58)
    ctx.lineTo(cx + r * 0.44, cy + r * 0.44)
    ctx.lineTo(cx, cy + r * 0.18)
    ctx.lineTo(cx - r * 0.44, cy + r * 0.44)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
    ctx.restore()
  }, [liveMapReady, compact, state.telemetry.x, state.telemetry.z, state.telemetry.heading, spans, state.routeNext, state.settings.accentColor])

  return (
    <div className="cl-minimap">
      {!liveMapReady && <canvas ref={canvasRef} className="cl-minimap-canvas" />}
      {useLiveMapLibre && (
        <div
          ref={containerRef}
          className={`cl-minimap-gl ${liveMapReady ? 'cl-minimap-gl-ready' : ''}`}
        />
      )}
    </div>
  )
}
