import { Suspense, lazy, useEffect, useState } from 'react'
import { IS_DEMO, isInHost, postToHost } from '../shared/host'
import { appleMusicPlayer } from './apps/music/pauseWithGame'
import { BRIGHTNESS_STEP, createMediaCoordinator, type MediaCoordinator, stepped } from './apps/media/coordinator'
import { bilibiliPlayer } from './apps/bilibili/pauseWithGame'
import { ximalayaPlayer } from './apps/ximalaya/pauseWithGame'
import { douyinPlayer } from './apps/douyin/pauseWithGame'
import { hongguoPlayer } from './apps/hongguo/pauseWithGame'
import { neteasePlayer } from './apps/netease/pauseWithGame'
import { qqmusicPlayer } from './apps/qqmusic/pauseWithGame'
import { youtubePlayer } from './apps/youtube/pauseWithGame'
import { playerAppPlayer } from './apps/player/pauseWithGame'
import { safariPlayer } from './apps/safari/pauseWithGame'
import { AppScreen } from './apps/AppScreen'
import { startClusterBridgeSync } from './apps/cluster/useClusterBridgeSync'
import { BootScreen } from './boot/BootScreen'
import { Home } from './home/Home'

const loadDashboard = () => import('./dashboard/Dashboard').then((m) => ({ default: m.Dashboard }))
const Dashboard = lazy(loadDashboard)
import { followTruckersMp } from './maps/truckersmp'
import { logGuidance } from './maps/guidanceLog'
import { routeClicksDuringTransitions } from './shell/clickThrough'
import { installDragScroll } from './shell/dragScroll'
import { Cursor } from './shell/Cursor'
import { Shell } from './shell/Shell'
import { showBrightness, showTrackChange, showVolume } from './shell/volumeShown'
import { type Route, routeKey } from './state/navigation'
import { nextPhaseAt, type PowerPhase } from './state/power'
import { meterFrames } from './state/frameMeter'
import { connectHost, useCabin, useLive } from './state/store'
import { useText } from './state/text'
import { followTimeZone } from './state/timeZone'

/**
 * Plain browser previews have no truck to power the screen; they show it as if the electrics were on.
 * `?power` simulates the real sequence there too (drive it with `useCabin.getState().powerEvent`).
 */
const FORCE_POWER = new URLSearchParams(location.search).has('power')
const FOLLOW_POWER = isInHost() || FORCE_POWER

/** The cab's music players. */
const PLAYERS = [
  youtubePlayer,
  neteasePlayer,
  qqmusicPlayer,
  bilibiliPlayer,
  ximalayaPlayer,
  douyinPlayer,
  hongguoPlayer,
  appleMusicPlayer,
  playerAppPlayer,
  safariPlayer,
]

/** The in-cabin screen: the shell around the screen for the current route, after the boot sequence. */
export function CabinApp() {
  const route = useCabin((state) => state.navigation.route)
  const phase = useCabin((state) => state.power.phase)
  const game = useLive((state) => state.game)
  const hasTelemetry = useLive((state) => state.telemetry !== null)
  // In desktop dev mode (`DevWindow`) with no game running, power the cabin on automatically so real host
  // features (Apple Music, Bilibili, Safari, etc.) can be tested without launching ETS2/ATS; once a real game
  // connects and sends telemetry, ignition state takes over normally.
  const devAutoPower = import.meta.env.DEV && isInHost() && !IS_DEMO && !FORCE_POWER && !game && !hasTelemetry
  useEffect(() => {
    if (!devAutoPower || phase === 'on') return
    useCabin.setState({ power: { phase: 'on', since: performance.now(), observed: true } })
  }, [devAutoPower, phase])
  useEffect(() => connectHost(), [])
  // Pre-warm Dashboard (and its MapLibre chunk) in the background after BootScreen first paint.
  useEffect(() => {
    const timer = setTimeout(() => {
      void loadDashboard()
    }, 800)
    return () => clearTimeout(timer)
  }, [])
  // Centralized media arbitration: one player at a time, game pause/return fades, truck power-off hard stop,
  // and in-game media keybinds (apps/media/coordinator.ts).
  useEffect(() => {
    const coordinator = createMediaCoordinator(PLAYERS)
    const stopKeys = followKeybinds(coordinator)
    return () => {
      stopKeys()
      coordinator.stop()
    }
  }, [])
  // The clock where the truck is: its country's time zone, as the game's own clock (state/timeZone.ts).
  useEffect(() => followTimeZone(), [])
  // TruckersMP: its other players, read while the game runs under it (the map's dots, a route's traffic).
  useEffect(() => followTruckersMp(), [])
  // The page's own frames while the game runs, for the host's performance line (state/frameMeter.ts).
  useEffect(() => meterFrames(), [])
  // The guidance shown, every 30 s with a route, for the host's log (maps/guidanceLog.ts).
  useEffect(() => logGuidance(), [])
  useEffect(() => routeClicksDuringTransitions(), [])
  // Lists follow a drag, as on a touch screen (the cab has a mouse).
  useEffect(() => installDragScroll(), [])
  // The page's language, so text set in capitals follows its rules (Turkish: i to İ, not I).
  const { locale } = useText()
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  usePowerClock()
  useEffect(() => startClusterBridgeSync(), [])
  const entering = usePowerOnEntry(phase)
  // For the host's startup log: when each boot screen comes up.
  useEffect(() => postToHost({ type: 'startup', stage: `power ${phase}` }), [phase])

  const powered = !FOLLOW_POWER || phase === 'on'

  return (
    <Shell
      entering={entering}
      overlay={
        <>
          {FOLLOW_POWER && phase !== 'on' && <BootScreen phase={phase} />}
          {/* In a plain browser the system cursor is there already. */}
          {isInHost() && <Cursor />}
        </>
      }
    >
      {/* The screen mounts when the power is on, and fades in after the boot. */}
      {powered && <Screens route={route} />}
    </Shell>
  )
}

/** Acts on each keybind pressed in the game, for the cab's players, showing a volume it sets; the brightness keys
 * step the screen's brightness (as Settings' slider sets it), shown as the volume is. Returns the function that
 * stops it. */
function followKeybinds(coordinator: MediaCoordinator): () => void {
  return useLive.subscribe((live, before) => {
    if (!live.keybind || live.keybind.count === before.keybind?.count) return
    const { action } = live.keybind
    if (action === 'brightnessDown' || action === 'brightnessUp') {
      const { brightness, setBrightness } = useCabin.getState()
      const level = stepped(brightness, action === 'brightnessUp' ? 1 : -1, BRIGHTNESS_STEP)
      setBrightness(level)
      showBrightness(level)
      return
    }
    const shown = coordinator.pressKeybind(action)
    if (shown?.kind === 'volume' && !shown.silent) showVolume(shown.volume)
    else if (shown?.kind === 'track') showTrackChange(shown.direction, shown.title)
  })
}

/** Must match --motion-duration in shell.css: how long the first screen takes to fade in. */
const ENTRY_MS = 650

/** True for the first moments after the power sequence ends, while the first screen fades in. */
function usePowerOnEntry(phase: PowerPhase): boolean {
  const [entering, setEntering] = useState(false)
  // Adjusting state during render: the phase is a prop-like value this state follows.
  const [lastPhase, setLastPhase] = useState(phase)
  if (phase !== lastPhase) {
    setLastPhase(phase)
    if (phase === 'on') setEntering(true)
  }
  useEffect(() => {
    if (!entering) return
    const timer = setTimeout(() => setEntering(false), ENTRY_MS)
    return () => clearTimeout(timer)
  }, [entering])
  return entering
}

/** Advances timed power phases (splash, connecting) when their time is up. A timer may fire a little early
 * (browsers round its delay down to whole milliseconds), so its tick says the moment it was set for, at the
 * earliest: a tick that didn't advance the phase would leave it there, with no timer left to try again. */
function usePowerClock() {
  const power = useCabin((state) => state.power)
  const powerEvent = useCabin((state) => state.powerEvent)
  useEffect(() => {
    const due = nextPhaseAt(power)
    if (due === null) return
    const wait = Math.ceil(Math.max(0, due - performance.now()))
    const timer = setTimeout(() => powerEvent({ type: 'tick', at: Math.max(performance.now(), due) }), wait)
    return () => clearTimeout(timer)
  }, [power, powerEvent])
}

/** Must match --switch-duration in shell/transitions.css. */
const SWITCH_MS = 420

/**
 * The screen for the route. Home and the Dashboard trade places live: the old one stays a moment, moving
 * and fading out while the new one comes in (shell/transitions.css). Any other change swaps at once; app
 * launches are animated by View Transitions (state/launch.ts). A press during a switch starts the next one
 * from wherever things are.
 */
function Screens({ route }: { route: Route }) {
  const [shown, setShown] = useState(route)
  const [leaving, setLeaving] = useState<{ route: Route; to: 'home' | 'dashboard' } | null>(null)

  // Adjusting state during render: the shown screen follows the route.
  if (routeKey(route) !== routeKey(shown)) {
    const betweenBases = shown.kind !== 'app' && route.kind !== 'app'
    setLeaving(betweenBases ? { route: shown, to: route.kind as 'home' | 'dashboard' } : null)
    setShown(route)
  }

  // The switch ends when its animation does: it starts on the first frame after the change, which a busy
  // page draws late (the Dashboard starting its map), so a timer from the change would cut it off before
  // its end. The timer is there only for an animation that never runs.
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => setLeaving(null), SWITCH_MS * 3)
    return () => clearTimeout(timer)
  }, [leaving])

  const switching = leaving ? ` to-${leaving.to}` : ''
  return (
    <>
      {leaving && (
        <div key={routeKey(leaving.route)} className={`screen-slot leaving${switching}`} aria-hidden>
          <RouteScreen route={leaving.route} />
        </div>
      )}
      <div
        key={routeKey(shown)}
        className={leaving ? `screen-slot entering${switching}` : 'screen-slot'}
        // Its own animation, not one of its icons' (theirs bubble up here too).
        onAnimationEnd={(event) => {
          if (leaving && event.target === event.currentTarget) setLeaving(null)
        }}
      >
        <RouteScreen route={shown} />
      </div>
    </>
  )
}

/** The screen of one route. */
function RouteScreen({ route }: { route: Route }) {
  switch (route.kind) {
    case 'home':
      return <Home />
    case 'dashboard':
      return (
        <Suspense fallback={null}>
          <Dashboard />
        </Suspense>
      )
    case 'app':
      return <AppScreen app={route.app} />
  }
}
