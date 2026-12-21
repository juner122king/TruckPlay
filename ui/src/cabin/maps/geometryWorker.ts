/// Dedicated Web Worker that fetches and gzip-decompresses binary 3D mesh, model, and raised-road tiles
/// off the cabin main thread, transferring the resulting `ArrayBuffer` zero-copy.

interface DecodeRequest {
  id: number
  url: string
}

type DecodeResponse = { id: number; ok: true; buffer: ArrayBuffer | null } | { id: number; ok: false }

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  const { id, url } = event.data
  try {
    const response = await fetch(url)
    if (!response.ok || !response.body) {
      ;(self as unknown as Worker).postMessage({ id, ok: true, buffer: null } satisfies DecodeResponse)
      return
    }
    const buffer = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    ;(self as unknown as Worker).postMessage({ id, ok: true, buffer } satisfies DecodeResponse, [buffer])
  } catch {
    ;(self as unknown as Worker).postMessage({ id, ok: false } satisfies DecodeResponse)
  }
}
