import { useEffect, useRef, useState } from 'react'
import { useWallpapers } from '../state/looks'
import { allWallpaperSources, prepareWallpaper } from '../wallpapers'

/** Must match --motion-duration in shell.css: how long the outgoing wallpaper stays under the incoming one. */
const TRANSITION_MS = 650

interface Layer {
  src: string
  key: number
}

/**
 * The wallpaper behind everything. A change of image crossfades: the incoming layer fades in on top of
 * the outgoing one, which is removed once the fade is over. Only the active wallpaper is prepared immediately
 * at startup; remaining variants warm up opportunistically when idle.
 */
export function Wallpaper({ src }: { src: string }) {
  const [layers, setLayers] = useState<Layer[]>([{ src, key: 0 }])
  const prepared = usePreparedWallpapers(src)

  // A new image starts a crossfade. Adjusting state while rendering (instead of in an effect) is React's
  // pattern for state that follows a prop: the new layer is there in the very first render with it.
  const top = layers[layers.length - 1]
  if (top.src !== src) {
    setLayers([top, { src, key: top.key + 1 }])
  }

  useEffect(() => {
    if (layers.length < 2) return
    const timer = setTimeout(() => setLayers((current) => current.slice(-1)), TRANSITION_MS)
    return () => clearTimeout(timer)
  }, [layers])

  return (
    <div className="wallpaper-stack">
      {layers.map((layer) => (
        <img key={layer.key} className="wallpaper" src={prepared[layer.src] ?? layer.src} alt="" />
      ))}
    </div>
  )
}

/** Screen-sized bitmaps of wallpapers: prepares `activeSrc` right away and defers all other variants to idle time. */
function usePreparedWallpapers(activeSrc: string): Record<string, string> {
  const wallpapers = useWallpapers()
  const [prepared, setPrepared] = useState<Record<string, string>>({})
  const started = useRef(new Set<string>())
  const urls = useRef<string[]>([])
  const alive = useRef(true)
  const sources = allWallpaperSources(wallpapers)
  const key = sources.join('\n')

  const prepareOne = (source: string) => {
    if (started.current.has(source)) return
    started.current.add(source)
    prepareWallpaper(source, window.innerWidth, window.innerHeight)
      .then((url) => {
        if (url !== source) urls.current.push(url)
        if (alive.current) setPrepared((current) => ({ ...current, [source]: url }))
      })
      .catch((error: unknown) => console.warn(`cannot prepare wallpaper ${source}`, error))
  }

  // Always prepare the currently active wallpaper immediately.
  useEffect(() => {
    if (activeSrc) prepareOne(activeSrc)
  }, [activeSrc])

  // Warm remaining variants lazily on idle so boot never blocks encoding unseen wallpapers.
  useEffect(() => {
    const rest = sources.filter((source) => source !== activeSrc && !started.current.has(source))
    if (rest.length === 0) return
    let cancelled = false
    let idleId: number | null = null
    let timerId: ReturnType<typeof setTimeout> | null = null
    let idx = 0

    const next = () => {
      if (cancelled || !alive.current || idx >= rest.length) return
      prepareOne(rest[idx++])
      if (idx < rest.length) schedule()
    }

    const schedule = () => {
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(next, { timeout: 6000 })
      } else {
        timerId = setTimeout(next, 2000)
      }
    }

    timerId = setTimeout(schedule, 2500)
    return () => {
      cancelled = true
      if (timerId !== null) clearTimeout(timerId)
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId)
      }
    }
    // Keyed by the sources list itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => {
    alive.current = true
    const made = urls.current
    return () => {
      alive.current = false
      made.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [])
  return prepared
}
