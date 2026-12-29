import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useCabin } from '../state/store'
import { resetIdleClock, useMapGrown } from './idle'
import { MapView } from './MapView'
import { useIsDashboardVideoPlaying } from './useNowPlaying'
import { DashboardWidgetColumn } from './widgets'
import { useVisibleDashboardWidgets } from './widgetState'
import './dashboard.css'

/** Must match --motion-duration in shell.css: how long the map takes to grow or shrink. */
const MOTION_MS = 650

/** Thresholds for downgrading the widget column from 3 slots to 2 on genuinely tiny scaled displays (e.g. Scania 7"). */
const TINY_SCREEN_MAX_WIDTH = 700
const TINY_SCREEN_MAX_HEIGHT = 480

/**
 * Where the map's growing is (dashboard.css): resting beside the widgets; `wide`, its content made the whole
 * width a frame before it grows; grown; shrinking back, still the whole width until it has.
 */
type Growth = 'rest' | 'wide' | 'grown' | 'shrinking'

/**
 * CarPlay-style Dashboard:
 * - Main live map tile with persistent top-left compact navigation / free-drive HUD, speed capsule,
 *   bottom-left ETA pill, tap-to-open Maps, and integrated bottom-right zoom + panel collapse capsule.
 * - Configurable side widget column (right default, optional left) holding up to 3 user-ordered widgets
 *   (2 on tiny scaled screens), with urgent vehicle alert elevation.
 * - Smooth GPU-only map expansion triggered manually or automatically at >= 30 km/h after 30 s untouched
 *   (paused while a live video widget is actively playing; manual collapse persists until reopened).
 */
export function Dashboard() {
  const sectionRef = useRef<HTMLElement>(null)
  const maxSlots = useSlotCapacity(sectionRef)
  const visibleWidgets = useVisibleDashboardWidgets(maxSlots)
  const anyWidget = visibleWidgets.length > 0
  const side = useCabin((state) => state.dashboardLayout.side)
  const growing = useCabin((state) => state.mapGrows)
  const videoPlaying = useIsDashboardVideoPlaying()
  const [manualCollapsed, setManualCollapsed] = useState(false)
  const [notice, setNotice] = useState<{ text: string; id: number } | null>(null)

  const autoGrown = useMapGrown(growing && anyWidget && !manualCollapsed, videoPlaying)
  const grown = anyWidget && (manualCollapsed || autoGrown)
  const growth = useGrowth(grown)

  const handleToggleWidgets = useCallback(() => {
    if (grown) {
      setManualCollapsed(false)
      resetIdleClock()
    } else {
      setManualCollapsed(true)
    }
  }, [grown])

  const handleNotify = useCallback((message: string) => {
    setNotice({ text: message, id: Date.now() })
  }, [])

  const classes = ['screen', 'dashboard', side === 'left' ? 'widgets-left' : 'widgets-right']
  if (anyWidget) classes.push('has-widgets')
  if (growth !== 'rest') classes.push('map-wide')
  if (growth === 'grown') classes.push('map-grown')
  if (growth === 'grown' || growth === 'shrinking') classes.push('map-moving')

  return (
    <section ref={sectionRef} className={classes.join(' ')} aria-label="Dashboard">
      <MapView
        canToggleWidgets={anyWidget}
        widgetsCollapsed={grown}
        widgetSide={side}
        onToggleWidgets={handleToggleWidgets}
        externalNotice={notice}
      />
      <DashboardWidgetColumn visible={visibleWidgets} onNotify={handleNotify} />
    </section>
  )
}

/**
 * Returns 2 on genuinely tiny scaled screens (e.g. Scania 7" at 1.7x scale) so widgets stay roomy and legible,
 * and 3 on standard, tall, and ultra-short wide screens (which switch to compact horizontal card styling via CSS).
 */
function useSlotCapacity(ref: React.RefObject<HTMLElement | null>): 2 | 3 {
  const [slots, setSlots] = useState<2 | 3>(3)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      if (w <= 0 || h <= 0) return
      setSlots(w < TINY_SCREEN_MAX_WIDTH && h < TINY_SCREEN_MAX_HEIGHT ? 2 : 3)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return slots
}

/**
 * The map's growing as `grown` asks for it, by transforms alone (dashboard.css): growing, the map's content is
 * made the whole width first (the map drawn at that size once, before anything moves), and grows only once that
 * has been on the screen; shrunk back, it's made just what shows again.
 */
function useGrowth(grown: boolean): Growth {
  const [prevGrown, setPrevGrown] = useState(grown)
  const [growth, setGrowth] = useState<Growth>('rest')
  if (grown !== prevGrown) {
    setPrevGrown(grown)
    setGrowth((now) => {
      if (grown) return now === 'rest' ? 'wide' : now === 'shrinking' ? 'grown' : now
      return now === 'grown' ? 'shrinking' : now === 'wide' ? 'rest' : now
    })
  }
  useEffect(() => {
    if (growth === 'wide') {
      // Two frames: the whole width laid out, the map drawn at it and shown, before the move starts from there.
      let second = 0
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setGrowth('grown'))
      })
      return () => {
        cancelAnimationFrame(first)
        cancelAnimationFrame(second)
      }
    }
    if (growth === 'shrinking') {
      // Once the move has surely ended (it starts a little after this, as the page draws the change).
      const done = setTimeout(() => setGrowth('rest'), MOTION_MS + 100)
      return () => clearTimeout(done)
    }
  }, [growth])
  return growth
}
