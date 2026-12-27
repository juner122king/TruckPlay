import { afterEach, describe, expect, it, vi } from 'vitest'
import type maplibregl from 'maplibre-gl'
import { buildingMeshes, lightAt, readModel, readTile } from './buildingMeshes'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A model's file as crates/mapdata meshes.rs writes it: one level, a triangle. */
function modelBytes(): ArrayBuffer {
  const bytes = new ArrayBuffer(16 + 12 + 20 + 8)
  const view = new DataView(bytes)
  view.setUint32(0, 0x314d5057, true)
  view.setFloat32(4, 0.5, true)
  view.setFloat32(8, 4, true)
  view.setUint32(12, 1, true)
  view.setUint32(16, 3, true)
  view.setUint32(20, 3, true)
  view.setUint32(24, 2, true)
  const vertices = [0, 0, 0, 8, 0, 0, 8, 8, 0]
  vertices.forEach((value, i) => view.setInt16(28 + i * 2, value, true))
  ;[0, 1, 2].forEach((value, i) => view.setUint16(48 + i * 2, value, true))
  return bytes
}

/** A tile's file: two placings of model 3, one of model 5, and a bridge's triangle. */
function tileBytes(): ArrayBuffer {
  const bytes = new ArrayBuffer(12 + 3 * 28 + 3 * 6 + 2)
  const view = new DataView(bytes)
  view.setUint32(0, 0x31545057, true)
  view.setUint32(4, 3, true)
  view.setUint32(8, 3, true)
  ;[3, 3, 5].forEach((model, i) => view.setUint32(12 + i * 28, model, true))
  return bytes
}

describe('buildingMeshes', () => {
  it('reads a model file as written', () => {
    const model = readModel(modelBytes())
    expect(model).not.toBeNull()
    expect(model!.unit).toBe(0.5)
    expect(model!.top).toBe(4)
    expect(model!.levels).toHaveLength(1)
    expect([...model!.levels[0].vertices]).toEqual([0, 0, 0, 8, 0, 0, 8, 8, 0])
    expect([...model!.levels[0].indices]).toEqual([0, 1, 2])
  })

  it('takes no model from a file that isn’t whole', () => {
    expect(readModel(modelBytes().slice(0, 40))).toBeNull()
    expect(readModel(new ArrayBuffer(4))).toBeNull()
  })

  it('reads a tile’s placings in runs of a model, and its bridges', () => {
    const tile = readTile(1, 2, tileBytes())
    expect(tile).not.toBeNull()
    expect(tile!.runs).toEqual([
      { model: 3, first: 0, count: 2 },
      { model: 5, first: 2, count: 1 },
    ])
    expect(tile!.bridge.length).toBe(9)
    expect(readTile(1, 2, tileBytes().slice(0, 50))).toBeNull()
  })

  it('lights as MapLibre does, the light turned with the map', () => {
    // MapLibre's position [1.15, 210, 30]: azimuth 300° from x, 30° from straight up.
    const [x, y, z] = lightAt(0)
    expect(x).toBeCloseTo(0.2875, 3)
    expect(y).toBeCloseTo(-0.498, 3)
    expect(z).toBeCloseTo(0.996, 3)
    const [tx, ty] = lightAt(90)
    expect(tx).toBeCloseTo(0.498, 3)
    expect(ty).toBeCloseTo(0.2875, 3)
  })

  it('does not repeatedly schedule triggerRepaint when the camera view is static and no tiles are loading', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => [[0, 0]],
      })),
    )
    let zoom = 16
    let pitch = 45
    let bearing = 30
    let lng = 10
    let lat = 50
    const triggerRepaint = vi.fn()
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      triggerRepaint,
      getZoom: () => zoom,
      getPitch: () => pitch,
      getBearing: () => bearing,
      getCenter: () => ({ lng, lat }),
      getBounds: () => ({
        getWest: () => lng - 0.01,
        getEast: () => lng + 0.01,
        getNorth: () => lat + 0.01,
        getSouth: () => lat - 0.01,
      }),
    } as unknown as maplibregl.Map

    const meshes = buildingMeshes(map, '/meshes', () => 'dark')
    // Flush index.json fetch microtasks.
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(meshes.stats().known).toBe(1)

    // Initial scan completes for the static camera.
    meshes.update(1000)
    expect(triggerRepaint).toHaveBeenCalledTimes(0)

    // Subsequent frames with identical camera view must NOT schedule triggerRepaint timers.
    meshes.update(1016)
    meshes.update(1032)
    meshes.update(1048)
    vi.advanceTimersByTime(1000)
    expect(triggerRepaint).toHaveBeenCalledTimes(0)

    meshes.update(2016)
    meshes.update(2032)
    vi.advanceTimersByTime(1000)
    expect(triggerRepaint).toHaveBeenCalledTimes(0)

    // Moving the camera within LOOK_EVERY_MS of a fresh scan schedules a single deferred repaint.
    lng = 10.5
    meshes.update(3000) // runs scan immediately (3000 - 1000 >= 300)
    expect(triggerRepaint).toHaveBeenCalledTimes(0)

    bearing = 45
    meshes.update(3050) // camera changed within 300ms -> schedules deferred triggerRepaint
    vi.advanceTimersByTime(300)
    expect(triggerRepaint).toHaveBeenCalledTimes(1)

    // Once the deferred scan completes, a stationary camera stays idle again.
    meshes.update(3350)
    meshes.update(3366)
    meshes.update(3382)
    vi.advanceTimersByTime(1000)
    expect(triggerRepaint).toHaveBeenCalledTimes(1)

    meshes.dispose()
  })

  it('never evicts or re-fetches in-view models when visible unique models exceed the Lite cap, then evicts once out of view', async () => {
    const MODEL_COUNT = 540 // exceeds MODELS_KEPT_LITE (500)
    const tileX = 8192
    const tileY = 8192

    const tileBuf = new ArrayBuffer(12 + MODEL_COUNT * 28)
    const tileView = new DataView(tileBuf)
    tileView.setUint32(0, 0x31545057, true)
    tileView.setUint32(4, MODEL_COUNT, true)
    tileView.setUint32(8, 0, true)
    for (let i = 0; i < MODEL_COUNT; i++) {
      tileView.setUint32(12 + i * 28, i + 1, true)
    }

    const gzip = async (buf: ArrayBuffer): Promise<Uint8Array> => {
      const stream = new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))
      return new Uint8Array(await new Response(stream).arrayBuffer())
    }
    const gzTile = await gzip(tileBuf)
    const gzModel = await gzip(modelBytes())
    const streamOf = (bytes: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      })

    let modelFetches = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.endsWith('/index.json')) {
          return { ok: true, json: async () => [[tileX, tileY]] }
        }
        if (url.endsWith(`/${tileX}/${tileY}.bin`)) {
          return { ok: true, body: streamOf(gzTile) }
        }
        if (url.includes('/models/')) {
          modelFetches++
          return { ok: true, body: streamOf(gzModel) }
        }
        return { ok: false, body: null }
      }),
    )

    let lng = 0.01
    let lat = -0.01
    let bearing = 0
    const map = {
      on: vi.fn(),
      off: vi.fn(),
      triggerRepaint: vi.fn(),
      getZoom: () => 16,
      getPitch: () => 55,
      getBearing: () => bearing,
      getCenter: () => ({ lng, lat }),
      getBounds: () => ({
        getWest: () => lng - 0.02,
        getEast: () => lng + 0.02,
        getNorth: () => lat + 0.02,
        getSouth: () => lat - 0.02,
      }),
    } as unknown as maplibregl.Map

    const flush = async (ticks = 120) => {
      for (let i = 0; i < ticks; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }

    const meshes = buildingMeshes(map, '/meshes', () => 'dark')
    meshes.setLite(true)
    await flush(5)

    // Initial scan loads the tile; second scan after tile finishes queues all 540 models.
    meshes.update(1000)
    await flush(10)
    meshes.update(1400)
    await flush(160)

    expect(meshes.stats().tiles).toBe(1)
    expect(meshes.stats().models).toBe(MODEL_COUNT)
    expect(modelFetches).toBe(MODEL_COUNT)

    // Repeated camera movement / 300ms scans must keep all 540 in-view models with zero re-fetches.
    for (let step = 1; step <= 5; step++) {
      bearing = step * 5
      meshes.update(1400 + step * 400)
      await flush(10)
    }
    expect(meshes.stats().models).toBe(MODEL_COUNT)
    expect(modelFetches).toBe(MODEL_COUNT)

    // Toggling Lite mode while the dense tile is in view must also protect in-view models.
    meshes.setLite(false)
    meshes.setLite(true)
    expect(meshes.stats().models).toBe(MODEL_COUNT)

    // Moving far away leaves the dense tile out of view and trims out-of-view models back down to MODELS_KEPT_LITE (500).
    lng = 5
    lat = 5
    meshes.update(5000)
    await flush(10)
    expect(meshes.stats().models).toBe(500)

    meshes.dispose()
  })
})
