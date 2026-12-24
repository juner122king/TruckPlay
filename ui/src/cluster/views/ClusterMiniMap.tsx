import type { GeoJSONSource, Map as MapLibreMap, Marker } from 'maplibre-gl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { bearingOf, zoomForSpeed } from '../../cabin/maps/camera'
import { toLngLat } from '../../cabin/maps/projection'
import { type Point, progressOf, routeSpans, type Spans } from '../../cabin/maps/route'
import { addSeaProtocol } from '../../cabin/maps/seaTiles'
import { isInHost } from '../../shared/host'
import { idleDisposal, RESOURCE_IDLE_MS } from '../../shared/idleResources'
import type { ClusterState } from '../state/clusterStore'
import {
  buildClusterMapStyle,
  buildClusterRouteHeadGeoJson,
  buildClusterRouteRestGeoJson,
  CLUSTER_ROUTE_FILL_LAYER,
  CLUSTER_ROUTE_HEAD_FILL_LAYER,
  CLUSTER_ROUTE_HEAD_SOURCE,
  CLUSTER_ROUTE_REST_SOURCE,
  type ClusterMapManifest,
  EMPTY_ROUTE_GEOJSON,
  loadClusterMapManifest,
} from './clusterMapStyle'

interface Props {
  state: ClusterState
  preview?: boolean
  compact?: boolean
}

interface RouteSyncState {
  spans: Spans | null
  restSpan: number | null
  headX: number
  headZ: number
  routeNext: number
}

interface PooledClusterMap {
  manifestKey: string
  map: MapLibreMap
  element: HTMLDivElement
  marker: Marker
  puckEl: HTMLDivElement
  styleLoaded: boolean
  accentColor: string
  compact: boolean
  lastRouteSync: RouteSyncState | null
}

const ROUTE_HEAD_STEP_M = 2.5

let workerConfigured = false
let pooledMap: PooledClusterMap | null = null
let activeOwner: symbol | null = null

function disposePooledMap() {
  if (!pooledMap) return
  const doomed = pooledMap
  pooledMap = null
  activeOwner = null
  doomed.marker.remove()
  doomed.map.remove()
  doomed.element.remove()
}

const poolDisposal = idleDisposal(disposePooledMap, RESOURCE_IDLE_MS)

function clusterZoom(speedMs: number, compact: boolean): number {
  return zoomForSpeed(speedMs) - (compact ? 0.85 : 0.35)
}

function paddingFromHeight(height: number, compact: boolean) {
  const h = height > 0 ? height : compact ? 220 : 500
  return { top: Math.round(h * (compact ? 0.24 : 0.28)), bottom: 0, left: 0, right: 0 }
}

function createPuckElement(compact: boolean): HTMLDivElement {
  const el = document.createElement('div')
  el.className = compact ? 'cl-map-puck cl-map-puck-compact' : 'cl-map-puck'
  // Outer glow is baked directly into an SVG radialGradient to avoid CSS filter: drop-shadow rasterization.
  el.innerHTML =
    '<svg viewBox="-6 -6 48 48" fill="none" aria-hidden="true">' +
    '<defs>' +
    '<radialGradient id="cl-puck-glow" cx="50%" cy="50%" r="50%">' +
    '<stop offset="56%" stop-color="#ffffff" stop-opacity="0.24" />' +
    '<stop offset="100%" stop-color="#ffffff" stop-opacity="0" />' +
    '</radialGradient>' +
    '</defs>' +
    '<circle cx="18" cy="18" r="22" fill="url(#cl-puck-glow)" />' +
    '<circle cx="18" cy="18" r="13.5" fill="#0c0f15" stroke="#ffffff" stroke-width="2.4" />' +
    '<path d="M18 9.2L24.2 23.6L18 20.1L11.8 23.6Z" fill="var(--cl-accent, #0a84ff)" />' +
    '</svg>'
  return el
}

function syncRouteAccent(map: MapLibreMap, accentColor: string) {
  if (map.getLayer(CLUSTER_ROUTE_FILL_LAYER)) {
    map.setPaintProperty(CLUSTER_ROUTE_FILL_LAYER, 'line-color', accentColor)
  }
  if (map.getLayer(CLUSTER_ROUTE_HEAD_FILL_LAYER)) {
    map.setPaintProperty(CLUSTER_ROUTE_HEAD_FILL_LAYER, 'line-color', accentColor)
  }
}

function syncSplitRoute(
  pool: PooledClusterMap,
  spans: Spans,
  routeNext: number,
  x: number,
  z: number,
  heading: number,
) {
  if (!pool.styleLoaded) return
  const restSource = pool.map.getSource(CLUSTER_ROUTE_REST_SOURCE) as GeoJSONSource | undefined
  const headSource = pool.map.getSource(CLUSTER_ROUTE_HEAD_SOURCE) as GeoJSONSource | undefined
  if (!restSource || !headSource) return

  const last = pool.lastRouteSync
  if (spans.length === 0) {
    if (!last || last.restSpan !== -1) {
      restSource.setData(EMPTY_ROUTE_GEOJSON)
      headSource.setData(EMPTY_ROUTE_GEOJSON)
      pool.lastRouteSync = { spans, restSpan: -1, headX: x, headZ: z, routeNext }
    }
    return
  }

  const rad = heading * Math.PI * 2
  const facing: Point = [-Math.sin(rad), -Math.cos(rad)]
  const truck: Point = [x, z]
  const progress = progressOf(spans, routeNext, truck, facing)
  const restSpan = progress ? progress.span + 1 : Math.min(Math.max(routeNext - 1, 0), spans.length - 1)

  const restChanged = !last || last.spans !== spans || last.restSpan !== restSpan
  if (restChanged) {
    restSource.setData(buildClusterRouteRestGeoJson(spans, restSpan))
  }

  const headMovedEnough =
    restChanged || last.routeNext !== routeNext || Math.hypot(x - last.headX, z - last.headZ) >= ROUTE_HEAD_STEP_M
  if (headMovedEnough) {
    headSource.setData(buildClusterRouteHeadGeoJson(spans, progress, truck, facing))
    pool.lastRouteSync = { spans, restSpan, headX: x, headZ: z, routeNext }
  }
}

/**
 * Apple Maps Dark Mode navigation viewport for `map`, `mapDials`, and `dials` (center=map).
 * - In `preview` mode (inside `cabin.html` Cluster app) or when no exported game map is active,
 *   renders a lightweight Apple Maps dark vector canvas.
 * - In live in-game `cluster.html` when `mapFolder` is ready, reuses a single pooled MapLibre
 *   instance across view switches (disposing after 30 s idle on non-map views), splits the GPS
 *   route into static Rest + 2.5 m Head GeoJSON sources, and dynamically loads MapLibre JS + CSS.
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

  const paddingRef = useRef(paddingFromHeight(0, compact))
  const canvasSizeRef = useRef<{ width: number; height: number } | null>(null)
  const canvasGradCacheRef = useRef<{
    ctx: CanvasRenderingContext2D
    vw: number
    vh: number
    compact: boolean
    bg: CanvasGradient
    halo: CanvasGradient
  } | null>(null)

  const latestRef = useRef({
    x: state.telemetry.x,
    z: state.telemetry.z,
    heading: state.telemetry.heading,
    speed: state.telemetry.speed,
    accentColor: state.settings.accentColor || '#0A84FF',
    spans,
    routeNext: state.routeNext,
    compact,
    lite: Boolean(state.lite),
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
      lite: Boolean(state.lite),
    }
  })

  // Acquire or reparent the single pooled MapLibre instance once the manifest is ready.
  useEffect(() => {
    if (!useLiveMapLibre || !activeManifest || !manifestKey || !containerRef.current) return
    const container = containerRef.current
    let cancelled = false
    let observer: ResizeObserver | null = null
    let loadHandler: (() => void) | null = null
    let attachedMap: MapLibreMap | null = null
    const owner = Symbol('cluster-minimap-owner')

    poolDisposal.cancel()
    activeOwner = owner
    paddingRef.current = paddingFromHeight(container.clientHeight, compact)

    const attachResizeObserver = (pool: PooledClusterMap) => {
      if (typeof ResizeObserver === 'undefined') return
      observer = new ResizeObserver((entries) => {
        if (cancelled || activeOwner !== owner || pooledMap !== pool) return
        const h = entries[0]?.contentRect.height ?? 0
        if (h > 0) {
          paddingRef.current = paddingFromHeight(h, latestRef.current.compact)
        }
        pool.map.resize()
        const cur = latestRef.current
        pool.map.jumpTo({
          center: toLngLat(cur.x, cur.z),
          bearing: bearingOf(cur.heading),
          zoom: clusterZoom(cur.speed, cur.compact),
          pitch: cur.compact ? 42 : 52,
          padding: paddingRef.current,
        })
      })
      observer.observe(container)
    }

    const syncLoaded = (pool: PooledClusterMap) => {
      if (cancelled || activeOwner !== owner || pooledMap !== pool) return
      pool.styleLoaded = true
      setMapReadyKey(manifestKey)
      const cur = latestRef.current
      const pos = toLngLat(cur.x, cur.z)
      pool.marker.setLngLat(pos)
      pool.map.resize()
      pool.map.jumpTo({
        center: pos,
        bearing: bearingOf(cur.heading),
        zoom: clusterZoom(cur.speed, cur.compact),
        pitch: cur.compact ? 42 : 52,
        padding: paddingRef.current,
      })
      if (pool.accentColor !== cur.accentColor) {
        pool.accentColor = cur.accentColor
      }
      syncRouteAccent(pool.map, cur.accentColor)
      syncSplitRoute(pool, cur.spans, cur.routeNext, cur.x, cur.z, cur.heading)
    }

    const init = async () => {
      try {
        // Reuse existing pooled instance if same map build (reparent across map / mapDials / dials center=map).
        if (pooledMap && pooledMap.manifestKey === manifestKey) {
          const pool = pooledMap
          pool.compact = compact
          pool.puckEl.className = compact ? 'cl-map-puck cl-map-puck-compact' : 'cl-map-puck'
          if (pool.element.parentNode !== container) {
            container.appendChild(pool.element)
          }
          attachedMap = pool.map
          attachResizeObserver(pool)
          if (pool.styleLoaded) {
            syncLoaded(pool)
          } else {
            loadHandler = () => syncLoaded(pool)
            pool.map.on('load', loadHandler)
          }
          return
        }

        // Different map build: dispose previous pooled instance before creating a fresh one.
        disposePooledMap()
        activeOwner = owner

        const [maplibreMod, , workerMod] = await Promise.all([
          import('maplibre-gl'),
          import('maplibre-gl/dist/maplibre-gl.css'),
          import('maplibre-gl/dist/maplibre-gl-csp-worker.js?url'),
        ])
        if (cancelled || activeOwner !== owner || !containerRef.current) return
        const maplibregl = maplibreMod.default

        if (!workerConfigured) {
          maplibregl.setWorkerUrl(workerMod.default)
          workerConfigured = true
        }
        addSeaProtocol(maplibregl)

        const element = document.createElement('div')
        element.style.width = '100%'
        element.style.height = '100%'
        container.appendChild(element)

        const latest = latestRef.current
        const center = toLngLat(latest.x, latest.z)
        const map = new maplibregl.Map({
          container: element,
          interactive: false,
          attributionControl: false,
          fadeDuration: 0,
          pixelRatio: Math.min(latest.lite ? 1.0 : 1.5, window.devicePixelRatio || 1),
          maxTileCacheSize: latest.lite ? 14 : 28,
          canvasContextAttributes: { antialias: !latest.lite },
          center,
          zoom: clusterZoom(latest.speed, latest.compact),
          pitch: latest.compact ? 42 : 52,
          bearing: bearingOf(latest.heading),
          style: buildClusterMapStyle(activeManifest, latest.accentColor),
        })
        map.setPadding(paddingRef.current)

        const puckEl = createPuckElement(latest.compact)
        const marker = new maplibregl.Marker({
          element: puckEl,
          anchor: 'center',
          pitchAlignment: 'viewport',
          rotationAlignment: 'viewport',
        })
          .setLngLat(center)
          .addTo(map)

        const pool: PooledClusterMap = {
          manifestKey,
          map,
          element,
          marker,
          puckEl,
          styleLoaded: false,
          accentColor: latest.accentColor,
          compact: latest.compact,
          lastRouteSync: null,
        }
        pooledMap = pool
        attachedMap = map

        loadHandler = () => syncLoaded(pool)
        map.on('load', loadHandler)
        map.on('error', (ev) => {
          console.warn('cluster minimap error:', ev.error?.message ?? ev)
        })

        attachResizeObserver(pool)
      } catch (err) {
        console.warn('cluster minimap WebGL init failed, falling back to 2D canvas:', err)
        if (!cancelled) setMapFailedKey(manifestKey)
      }
    }

    void init()
    return () => {
      cancelled = true
      observer?.disconnect()
      if (attachedMap && loadHandler) {
        attachedMap.off('load', loadHandler)
      }
      if (activeOwner === owner) {
        activeOwner = null
        if (pooledMap && pooledMap.element.parentNode === container) {
          container.removeChild(pooledMap.element)
        }
        // Keep the WebGL map warm for 30 s across view switches, then dispose if unused.
        poolDisposal.idle()
      }
    }
  }, [useLiveMapLibre, activeManifest, manifestKey, compact])

  // Follow truck position, heading, speed-adaptive zoom, and Head/Rest GPS route on a throttled rAF (with samePose skip).
  const poseRafRef = useRef<number>(0)
  const lastPoseTsRef = useRef<number>(0)
  const lastPoseRef = useRef<{ x: number; z: number; heading: number; speed: number; compact: boolean } | null>(null)
  useEffect(() => {
    pooledMap?.map.setPixelRatio(Math.min(state.lite ? 1.0 : 1.5, window.devicePixelRatio || 1))
  }, [state.lite])

  useEffect(() => {
    const pool = pooledMap
    if (!pool || !useLiveMapLibre || pool.manifestKey !== manifestKey) return
    const flush = (ts: number) => {
      poseRafRef.current = 0
      const p = pooledMap
      if (!p || !useLiveMapLibre || p.manifestKey !== manifestKey) return
      const cur = latestRef.current
      const prev = lastPoseRef.current
      const samePose =
        prev !== null &&
        prev.compact === cur.compact &&
        Math.abs(prev.x - cur.x) < 0.05 &&
        Math.abs(prev.z - cur.z) < 0.05 &&
        Math.abs(prev.heading - cur.heading) < 0.0005 &&
        Math.abs(prev.speed - cur.speed) < 0.1
      const budget = cur.lite ? 32 : 15
      if (!samePose && ts - lastPoseTsRef.current >= budget) {
        lastPoseTsRef.current = ts
        lastPoseRef.current = { x: cur.x, z: cur.z, heading: cur.heading, speed: cur.speed, compact: cur.compact }
        const pos = toLngLat(cur.x, cur.z)
        p.marker.setLngLat(pos)
        p.map.jumpTo({
          center: pos,
          bearing: bearingOf(cur.heading),
          zoom: clusterZoom(cur.speed, cur.compact),
          pitch: cur.compact ? 42 : 52,
          padding: paddingRef.current,
        })
      }
      syncSplitRoute(p, cur.spans, cur.routeNext, cur.x, cur.z, cur.heading)
    }
    if (!poseRafRef.current) {
      poseRafRef.current = requestAnimationFrame(flush)
    }
  }, [
    useLiveMapLibre,
    manifestKey,
    state.telemetry.x,
    state.telemetry.z,
    state.telemetry.heading,
    state.telemetry.speed,
    compact,
    spans,
    state.routeNext,
  ])

  useEffect(() => {
    return () => {
      if (poseRafRef.current) {
        cancelAnimationFrame(poseRafRef.current)
        poseRafRef.current = 0
      }
    }
  }, [useLiveMapLibre, manifestKey])

  // Keep route color synced with cluster accent color on both Rest and Head layers.
  useEffect(() => {
    const pool = pooledMap
    if (!pool || !pool.styleLoaded) return
    const accent = state.settings.accentColor || '#0A84FF'
    if (pool.accentColor !== accent) {
      pool.accentColor = accent
      syncRouteAccent(pool.map, accent)
    }
  }, [state.settings.accentColor])

  // Observe 2D fallback canvas size via ResizeObserver to avoid per-frame getBoundingClientRect().
  useEffect(() => {
    if (liveMapReady) return
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect && rect.width > 0 && rect.height > 0) {
        canvasSizeRef.current = { width: rect.width, height: rect.height }
      }
    })
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [liveMapReady])

  // Clean Apple Maps Dark Mode vector canvas fallback (cabin preview, demo mode, loading, or no map built).
  useEffect(() => {
    if (liveMapReady) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let cssW = canvasSizeRef.current?.width ?? 0
    let cssH = canvasSizeRef.current?.height ?? 0
    if (cssW <= 0 || cssH <= 0) {
      const rect = canvas.getBoundingClientRect()
      cssW = rect.width || (compact ? 420 : 1200)
      cssH = rect.height || (compact ? 260 : 540)
      canvasSizeRef.current = { width: cssW, height: cssH }
    }

    const dpr = Math.min(1.5, window.devicePixelRatio || 1)
    const w = Math.max(240, Math.round(cssW * dpr))
    const h = Math.max(160, Math.round(cssH * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      canvasGradCacheRef.current = null
    }

    ctx.save()
    ctx.scale(dpr, dpr)
    const vw = w / dpr
    const vh = h / dpr
    const cx = vw * 0.5
    const cy = vh * 0.72
    const r = compact ? 13 : 18

    let grads = canvasGradCacheRef.current
    if (!grads || grads.ctx !== ctx || grads.vw !== vw || grads.vh !== vh || grads.compact !== compact) {
      const bg = ctx.createLinearGradient(0, 0, 0, vh)
      bg.addColorStop(0, '#06080c')
      bg.addColorStop(0.45, '#0b0f16')
      bg.addColorStop(1, '#07090e')

      const halo = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, r * 2.1)
      halo.addColorStop(0, 'rgba(255, 255, 255, 0.16)')
      halo.addColorStop(1, 'rgba(255, 255, 255, 0)')

      grads = { ctx, vw, vh, compact, bg, halo }
      canvasGradCacheRef.current = grads
    }

    ctx.fillStyle = grads.bg
    ctx.fillRect(0, 0, vw, vh)

    const drawRoad = (fn: () => void, width: number, fill: string) => {
      ctx.save()
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      fn()
      ctx.strokeStyle = '#040609'
      ctx.lineWidth = width + 3
      ctx.stroke()
      ctx.strokeStyle = fill
      ctx.lineWidth = width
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
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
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
          const sx = cx + right * scale
          const sy = cy - forward * scale
          if (!started) {
            ctx.moveTo(sx, sy)
            started = true
          } else {
            ctx.lineTo(sx, sy)
          }
        }
      }
    } else {
      ctx.moveTo(cx, vh * 1.04)
      ctx.lineTo(cx, vh * 0.5)
      ctx.quadraticCurveTo(cx, vh * 0.3, vw * 0.66, vh * 0.08)
    }

    // Stroke casing and accent fill on the same traced route path (single traversal).
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.76)'
    ctx.lineWidth = compact ? 9 : 13
    ctx.stroke()

    ctx.strokeStyle = accent
    ctx.lineWidth = compact ? 5.5 : 8.5
    ctx.stroke()
    ctx.restore()

    ctx.save()
    ctx.fillStyle = grads.halo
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
  }, [
    liveMapReady,
    compact,
    state.telemetry.x,
    state.telemetry.z,
    state.telemetry.heading,
    spans,
    state.routeNext,
    state.settings.accentColor,
  ])

  return (
    <div className="cl-minimap">
      {!liveMapReady && <canvas ref={canvasRef} className="cl-minimap-canvas" />}
      {useLiveMapLibre && (
        <div ref={containerRef} className={`cl-minimap-gl ${liveMapReady ? 'cl-minimap-gl-ready' : ''}`} />
      )}
    </div>
  )
}
