import { beforeEach, describe, expect, it } from 'vitest'
import { progressOf, routeSpans } from '../../cabin/maps/route'
import {
  buildClusterMapStyle,
  buildClusterRouteGeoJson,
  buildClusterRouteHeadGeoJson,
  buildClusterRouteRestGeoJson,
  clearClusterMapManifestCache,
  CLUSTER_MAP_SOURCE,
  CLUSTER_ROUTE_FILL_LAYER,
  CLUSTER_ROUTE_HEAD_FILL_LAYER,
  CLUSTER_ROUTE_HEAD_SOURCE,
  CLUSTER_ROUTE_REST_SOURCE,
  CLUSTER_ROUTE_SOURCE,
  CLUSTER_SURFACE_SOURCE,
  loadClusterMapManifest,
} from './clusterMapStyle'

describe('clusterMapStyle', () => {
  beforeEach(() => {
    clearClusterMapManifestCache()
  })

  it('loads versioned tiles, surfaces, and seaTiles URL from map.json', async () => {
    const calls: string[] = []
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      if (url.endsWith('/map.json')) {
        return new Response(
          JSON.stringify({
            tiles: 'tiles-98765',
            surfaces: 'surfaces-98765',
            minzoom: 5,
            maxzoom: 14,
            bounds: [-10, -8, 12, 10],
            centre: [1, 2],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(null, { status: 404 })
    }) as typeof fetch

    const manifest = await loadClusterMapManifest('ets2 main', 42, mockFetch)
    expect(calls[0]).toBe('https://westplay.maps/ets2%20main/map.json')
    expect(manifest).toEqual({
      tiles: 'https://westplay.maps/ets2%20main/tiles-98765/{z}/{x}/{y}.pbf',
      surfaces: 'https://westplay.maps/ets2%20main/surfaces-98765/{z}/{x}/{y}.pbf',
      minzoom: 5,
      maxzoom: 14,
      bounds: [-10, -8, 12, 10],
      world: null,
      centre: [1, 2],
    })
  })

  it('builds real WestPlay vector layers (road/class, sea, land, water, area, surface, route)', () => {
    const style = buildClusterMapStyle(
      {
        tiles: 'westplay-sea://https://westplay.maps/ets2/tiles-1/{z}/{x}/{y}.pbf',
        surfaces: 'https://westplay.maps/ets2/surfaces-1/{z}/{x}/{y}.pbf',
        minzoom: 4,
        maxzoom: 14,
        bounds: [-12, -10, 14, 12],
        world: null,
        centre: [0, 0],
      },
      '#FF453A',
    )

    expect(style.sources).toHaveProperty(CLUSTER_MAP_SOURCE)
    expect(style.sources).toHaveProperty(CLUSTER_SURFACE_SOURCE)
    expect(style.sources).toHaveProperty(CLUSTER_ROUTE_SOURCE)

    const sourceLayers = new Set(
      style.layers.map((l) => ('source-layer' in l ? l['source-layer'] : undefined)).filter(Boolean),
    )
    expect(sourceLayers.has('road')).toBe(true)
    expect(sourceLayers.has('roads')).toBe(false)
    expect(sourceLayers.has('sea')).toBe(true)
    expect(sourceLayers.has('land')).toBe(true)
    expect(sourceLayers.has('water')).toBe(true)
    expect(sourceLayers.has('area')).toBe(true)
    expect(sourceLayers.has('surface')).toBe(true)

    const routeFill = style.layers.find((l) => l.id === CLUSTER_ROUTE_FILL_LAYER)
    expect(routeFill?.type === 'line' ? routeFill.paint?.['line-color'] : null).toBe('#FF453A')
  })

  it('projects active GPS spans ahead of the truck into a GeoJSON LineString', () => {
    const spans = routeSpans([
      { position: [0, 0], forward: [0, -1] },
      { position: [0, -100], forward: [0, -1] },
      { position: [60, -200], forward: [1, 0] },
    ])
    const geo = buildClusterRouteGeoJson(spans, 1, 0, -20, 0) as {
      type: string
      features: { geometry: { type: string; coordinates: [number, number][] } }[]
    }
    expect(geo.type).toBe('FeatureCollection')
    expect(geo.features).toHaveLength(1)
    const line = geo.features[0].geometry
    expect(line.type).toBe('LineString')
    expect(line.coordinates.length).toBeGreaterThan(4)
  })

  it('splits route style and GeoJSON cleanly into static Rest and dynamic Head sources', () => {
    const style = buildClusterMapStyle(
      {
        tiles: 'https://westplay.maps/ets2/tiles-1/{z}/{x}/{y}.pbf',
        surfaces: null,
        minzoom: 4,
        maxzoom: 14,
        bounds: [-12, -10, 14, 12],
        world: null,
        centre: [0, 0],
      },
      '#30D158',
    )

    expect(style.sources).toHaveProperty(CLUSTER_ROUTE_REST_SOURCE)
    expect(style.sources).toHaveProperty(CLUSTER_ROUTE_HEAD_SOURCE)
    const headFill = style.layers.find((l) => l.id === CLUSTER_ROUTE_HEAD_FILL_LAYER)
    expect(headFill?.type === 'line' ? headFill.paint?.['line-color'] : null).toBe('#30D158')

    const spans = routeSpans([
      { position: [0, 0], forward: [0, -1] },
      { position: [0, -100], forward: [0, -1] },
      { position: [60, -200], forward: [1, 0] },
    ])
    const progress = progressOf(spans, 1, [0, -20], [0, -1])
    expect(progress).not.toBeNull()

    const head = buildClusterRouteHeadGeoJson(spans, progress, [0, -20], [0, -1]) as {
      features: { geometry: { coordinates: [number, number][] } }[]
    }
    const rest = buildClusterRouteRestGeoJson(spans, progress!.span + 1) as {
      features: { geometry: { coordinates: [number, number][] } }[]
    }
    expect(head.features).toHaveLength(1)
    expect(rest.features).toHaveLength(1)
    expect(head.features[0].geometry.coordinates.length).toBeGreaterThanOrEqual(2)
    expect(rest.features[0].geometry.coordinates.length).toBeGreaterThanOrEqual(2)
  })
})
