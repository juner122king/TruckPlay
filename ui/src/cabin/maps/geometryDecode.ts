/// Zero-copy Web Worker client for fetching and gzip-decompressing cabin map geometry tiles off the main thread.
/// Falls back to main-thread `fetch` + `DecompressionStream` when `Worker` is unavailable (e.g. Node unit tests).

type Pending = {
  resolve: (buffer: ArrayBuffer | null) => void
  onAbort?: () => void
  signal?: AbortSignal
}

let worker: Worker | null = null
let workerFailed = false
let nextId = 1
const pending = new Map<number, Pending>()

function ensureWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null
  if (worker) return worker
  try {
    const created = new Worker(new URL('./geometryWorker.ts', import.meta.url), { type: 'module' })
    created.onmessage = (event: MessageEvent<{ id: number; ok: boolean; buffer?: ArrayBuffer | null }>) => {
      const { id, ok, buffer } = event.data
      const entry = pending.get(id)
      if (!entry) return
      pending.delete(id)
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener('abort', entry.onAbort)
      }
      entry.resolve(ok ? (buffer ?? null) : null)
    }
    created.onerror = () => {
      workerFailed = true
      for (const entry of pending.values()) {
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener('abort', entry.onAbort)
        }
        entry.resolve(null)
      }
      pending.clear()
      created.terminate()
      worker = null
    }
    worker = created
    return created
  } catch {
    workerFailed = true
    return null
  }
}

export async function fetchGunzippedOffThread(url: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  if (signal?.aborted) return null
  const active = ensureWorker()
  if (!active) {
    const response = await fetch(url, { signal })
    if (!response.ok || !response.body) return null
    return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  }
  const id = nextId++
  return new Promise<ArrayBuffer | null>((resolve) => {
    const entry: Pending = { resolve, signal }
    if (signal) {
      entry.onAbort = () => {
        if (pending.delete(id)) resolve(null)
      }
      signal.addEventListener('abort', entry.onAbort, { once: true })
    }
    pending.set(id, entry)
    active.postMessage({ id, url })
  })
}
