import { useEffect, useRef } from 'react'
import { postToHost } from '../../shared/host'
import { useCabin, useLive } from '../state/store'
import { lightUnder } from './cursorLight'

/** How long the cursor stays without the mouse moving, clicking or scrolling, ms. */
const IDLE_MS = 5000
/** How often the cursor looks at what's under it: as it moves (at most), and while it stays (the page can move
 * under it), ms. */
const LOOK_MOVING = 80
const LOOK_STILL = 250

/**
 * Where the player points on the screen while holding the interaction key (the host sends the mouse as
 * ordinary mouse events, crates/host/src/pointer.rs). WebView2 draws no system cursor offscreen, so the page
 * draws its own: a soft touch point that follows the mouse and shrinks while pressed, gone when the player
 * lets go of the key (the host then sends the mouse out of the page). Left still for `IDLE_MS` (not
 * pressed), it fades away, off the map and the art, until the mouse moves again. Over something light (a light
 * page, a light cover) it goes dark, fading between (cursorLight.ts), as Apple Music's mini player does.
 *
 * Where the host draws it (crates/host cursor.rs: into the frames the game takes, the moment the mouse moves;
 * the page's showed three or four frames late), the page draws none, and only says what's under it: light or not.
 *
 * Zero React re-renders on pointer move / idle: all position, pressed, idle, and light updates are applied
 * imperatively to refs (or posted straight to the host when `byHost === true`), and 250ms under-cursor
 * sampling pauses completely while idle, outside the viewport, or handed over to the truck screen.
 */
export function Cursor() {
  const byHost = useLive((state) => state.cursorByHost)
  const truckScreen = useCabin((state) => state.truckScreen)

  const outerRef = useRef<HTMLDivElement>(null)
  const dotRef = useRef<HTMLDivElement>(null)
  const whereRef = useRef<{ x: number; y: number } | null>(null)
  const idleRef = useRef(true)
  const lightRef = useRef(false)
  const byHostRef = useRef(byHost)
  const truckScreenRef = useRef(truckScreen)

  useEffect(() => {
    byHostRef.current = byHost
    if (byHost) {
      postToHost({ type: 'cursorLight', light: lightRef.current })
    } else if (outerRef.current) {
      outerRef.current.classList.toggle('on-light', lightRef.current)
      outerRef.current.classList.toggle('idle', idleRef.current)
      if (!whereRef.current) outerRef.current.style.display = 'none'
    }
  }, [byHost])

  useEffect(() => {
    truckScreenRef.current = truckScreen
  }, [truckScreen])

  // Pointer tracking & light sampling — zero React state updates.
  useEffect(() => {
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let lookTimer: ReturnType<typeof setInterval> | undefined
    let showing = lightRef.current
    let pending = 0
    let lookedAt = 0

    const applyLight = (wanted: boolean) => {
      showing = wanted
      lightRef.current = wanted
      if (byHostRef.current) {
        postToHost({ type: 'cursorLight', light: wanted })
      } else if (outerRef.current) {
        outerRef.current.classList.toggle('on-light', wanted)
      }
    }

    const stopLookTimer = () => {
      if (lookTimer !== undefined) {
        clearInterval(lookTimer)
        lookTimer = undefined
      }
    }

    const look = () => {
      const at = whereRef.current
      if (!at || idleRef.current || truckScreenRef.current) {
        stopLookTimer()
        return
      }
      lookedAt = performance.now()
      const wanted = lightUnder(at.x, at.y, showing)
      if (wanted === null) return
      pending = wanted === showing ? 0 : pending + 1
      if (pending >= 2) {
        pending = 0
        applyLight(wanted)
      }
    }

    const ensureLookTimer = () => {
      if (lookTimer === undefined && whereRef.current && !idleRef.current && !truckScreenRef.current) {
        lookTimer = setInterval(look, LOOK_STILL)
      }
    }

    const setIdleDom = (isIdle: boolean) => {
      if (idleRef.current === isIdle) return
      idleRef.current = isIdle
      if (!byHostRef.current && outerRef.current) {
        outerRef.current.classList.toggle('idle', isIdle)
      }
      if (isIdle) stopLookTimer()
      else ensureLookTimer()
    }

    const awake = (pressed: boolean) => {
      setIdleDom(false)
      clearTimeout(idleTimer)
      if (!pressed) {
        idleTimer = setTimeout(() => setIdleDom(true), IDLE_MS)
      }
    }

    const move = (event: PointerEvent) => {
      const pressed = (event.buttons & 1) !== 0
      const x = event.clientX
      const y = event.clientY
      whereRef.current = { x, y }
      if (!byHostRef.current && outerRef.current) {
        outerRef.current.style.display = ''
        outerRef.current.style.transform = `translate(${x}px, ${y}px)`
        if (dotRef.current) dotRef.current.classList.toggle('pressed', pressed)
      }
      awake(pressed)
      if (!truckScreenRef.current && performance.now() - lookedAt >= LOOK_MOVING) {
        look()
      }
    }

    const wheel = (event: WheelEvent) => awake((event.buttons & 1) !== 0)

    const leave = () => {
      clearTimeout(idleTimer)
      stopLookTimer()
      whereRef.current = null
      idleRef.current = true
      if (!byHostRef.current && outerRef.current) {
        outerRef.current.style.display = 'none'
      }
    }

    window.addEventListener('pointermove', move, { passive: true })
    window.addEventListener('pointerdown', move, { passive: true })
    window.addEventListener('pointerup', move, { passive: true })
    window.addEventListener('wheel', wheel, { passive: true })
    document.documentElement.addEventListener('pointerleave', leave)
    return () => {
      clearTimeout(idleTimer)
      stopLookTimer()
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerdown', move)
      window.removeEventListener('pointerup', move)
      window.removeEventListener('wheel', wheel)
      document.documentElement.removeEventListener('pointerleave', leave)
    }
  }, [])

  if (byHost) return null
  return (
    // The outer element only positions; the dot inside shrinks while pressed. (Scaling the positioned
    // element itself would scale its position too, pulling the dot towards the top-left corner.)
    // Its own transition name keeps it live and on top while screens animate (shell/transitions.css).
    <div ref={outerRef} className="cursor" style={{ display: 'none', viewTransitionName: 'cursor' }} aria-hidden>
      <div ref={dotRef} className="cursor-dot" />
    </div>
  )
}
