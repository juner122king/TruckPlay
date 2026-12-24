import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { RELEASED_ACCOUNT_SERVICES, type SignedIn, useSignedIn } from './accounts'
import {
  appVersion,
  call,
  closeWindow,
  minimizeWindow,
  PREVIEW_TUTORIAL,
  type ResizeDirection,
  startDraggingWindow,
  startResizingWindow,
} from './bridge'
import { Onboarding } from './onboarding/Onboarding'
import { chosenLanguage, percent, type Words, wordsFor } from './onboarding/words'
import { useHeldKey } from './pages/heldKey'
import { Lesson, TouchLayer } from './pages/Lesson'
import { Launch, TourCard } from './pages/Tour'
import { Accounts } from './pages/Accounts'
import { CabinPage } from './pages/CabinPage'
import { type MapProgress, useMapProgress } from './mapProgress'
import { MapPage } from './pages/MapPage'
import { MobileWebUiSheet } from './pages/MobileWebUiSheet'
import { Options } from './pages/Options'
import { type PageProps, screenState } from './pages/page'
import { ScreenPage } from './pages/ScreenPage'
import { SupportPage, type SupportTab } from './pages/SupportPage'
import { LanguageSheet } from './pages/LanguageSheet'
import { UninstallSheet } from './pages/UninstallSheet'
import { FinishUpdate, UpdateSheet } from './pages/UpdateSheet'
import { GameStoppedSheet } from './pages/GameStoppedSheet'
import { useGameStopped } from './gameStopped'
import { type CompanionWords, companionWords, type SectionId } from './pages/words'
import { RoomText, n, useTilt, WordsContext } from './room/room'
import './room/room.css'
import { GLOW, type Screen, ScreenContext } from './room/screen'
import { type Banner, GlassCursor, type Pose, TruckScreen } from './room/TruckScreen'
import { useDemo } from './room/useDemo'
import './companion.css'
import { defaultMapAddress, GAME_KINDS, GAME_SHORT_NAMES, type GameCheck, type SetupState, setupState } from './setup'
import { FILES_BASE, useCustomizations } from './customize'
import { type Offer, useUpdateOffer } from './update'
import {
  type HostStatus,
  useConnectHostStatus,
  useHostStatus,
  useHostStatusSelector,
  useStableHostStatus,
} from './useHostStatus'
import { useKeyName } from './keys'
import { DEFAULT_KEY, type SettingsState, useSettings } from './useSettings'

/**
 * The companion window: onboarding on first run, then the dark-room companion with 6 focused sections.
 * Visual cockpit sections (`overview`, `cabin`) show the live 3D cabin screen beside the content;
 * management sections (`map`, `accounts`, `preferences`, `support`) expand into a wide two-column layout.
 */
export function Companion() {
  useConnectHostStatus()
  const settings = useSettings()
  const [setup, setSetup] = useState<SetupState | null>(null)
  const [setupError, setSetupError] = useState<string | null>(null)
  const [tutorial, setTutorial] = useState<'lesson' | 'launch' | null>(PREVIEW_TUTORIAL)
  useEffect(() => {
    let active = true
    setupState(true)
      .then((initial) => {
        if (!active) return
        setSetup(initial)
        // Refresh full Steam/disk discovery & game-running state asynchronously after first paint.
        if (initial.finished) {
          setupState(false)
            .then((full) => {
              if (active) setSetup(full)
            })
            .catch(() => {})
        }
      })
      .catch((e: unknown) => {
        if (active) setSetupError(String(e))
      })
    return () => {
      active = false
    }
  }, [])
  useShowWhenReady(setup !== null || setupError !== null)

  const cw = companionWords(chosenLanguage(settings.settings?.language, setup?.language ?? null))
  const over = <GameStoppedOverlay cw={cw} />
  const content = !setup ? (
    <div className="cp-blank">{setupError ?? ''}</div>
  ) : !setup.finished && !tutorial ? (
    <OnboardingHost
      initial={setup}
      settings={settings}
      onFinished={(start) => {
        setupState()
          .then(setSetup, () => {})
          .finally(() => setTutorial(start))
      }}
      over={over}
    />
  ) : (
    <Room
      setup={setup}
      refreshSetup={() => setupState().then(setSetup, () => {})}
      settings={settings}
      tutorial={tutorial}
      tutorialDone={() => {
        setTutorial(null)
        setupState().then(setSetup, () => setSetup({ ...setup, finished: true }))
      }}
      over={over}
    />
  )

  const lite = settings.settings?.graphics.performance === 'lite'
  return (
    <WindowChrome labels={cw.window} lite={lite}>
      {content}
    </WindowChrome>
  )
}

function GameStoppedOverlay({ cw }: { cw: CompanionWords }) {
  const status = useStableHostStatus()
  const [gameStopped, closeGameStopped] = useGameStopped(status)
  return gameStopped ? <GameStoppedSheet cw={cw} close={closeGameStopped} /> : null
}

function OnboardingHost({
  initial,
  settings,
  onFinished,
  over,
}: {
  initial: SetupState
  settings: SettingsState
  onFinished: (start: 'lesson' | 'launch' | null) => void
  over: ReactNode
}) {
  const status = useHostStatus()
  return <Onboarding initial={initial} status={status} settings={settings} onFinished={onFinished} over={over} />
}

const NON_DRAG_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [role="slider"], [role="switch"], [role="tab"], .ob-slider, .ob-group, .ob-key, .cp-tabs, .cp-row, .cp-sheet, .cp-tour, .ts-touch[data-active], .cp-win-resize, .cp-win-controls'

const RESIZE_HANDLES: { dir: ResizeDirection; className: string }[] = [
  { dir: 'North', className: 'n' },
  { dir: 'South', className: 's' },
  { dir: 'West', className: 'w' },
  { dir: 'East', className: 'e' },
  { dir: 'NorthWest', className: 'nw' },
  { dir: 'NorthEast', className: 'ne' },
  { dir: 'SouthWest', className: 'sw' },
  { dir: 'SouthEast', className: 'se' },
]

/** Frameless rounded glass window shell: top-right glass minimize/close buttons, drag-anywhere on empty spots
 * or the top edge, and thin edge handles for resizing. */
function WindowChrome({
  labels,
  lite = false,
  children,
}: {
  labels: CompanionWords['window']
  lite?: boolean
  children: ReactNode
}) {
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest(NON_DRAG_SELECTOR)) return
    void startDraggingWindow()
  }

  return (
    <div className="cp-window" data-lite={lite ? '' : undefined} onPointerDown={onPointerDown}>
      {children}
      <div className="cp-win-controls">
        <button
          type="button"
          className="cp-win-btn"
          aria-label={labels.minimize}
          title={labels.minimize}
          onClick={() => void minimizeWindow()}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M2.5 6h7" />
          </svg>
        </button>
        <button
          type="button"
          className="cp-win-btn"
          data-close
          aria-label={labels.close}
          title={labels.close}
          onClick={() => void closeWindow()}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true">
            <path d="M3 3l6 6M9 3l-6 6" />
          </svg>
        </button>
      </div>
      {RESIZE_HANDLES.map(({ dir, className }) => (
        <div
          key={dir}
          className={`cp-win-resize cp-win-resize-${className}`}
          aria-hidden="true"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return
            event.stopPropagation()
            void startResizingWindow(dir)
          }}
        />
      ))}
    </div>
  )
}

const SECTIONS: SectionId[][] = [
  ['overview', 'cabin'],
  ['map', 'accounts'],
  ['preferences', 'support'],
]

/** The sections in order: the tutorial's tour walks through these 6 modules. */
const TOUR = SECTIONS.flat()

type Phase = 'lesson' | 'tour' | 'launch' | 'room'

const POSE: Record<Phase, Pose> = { lesson: 'full', tour: 'aside', launch: 'final', room: 'aside' }

const SECTION_GLOW: Record<SectionId, string> = {
  overview: GLOW.home,
  cabin: GLOW.home,
  map: GLOW.maps,
  accounts: GLOW.youtube,
  preferences: GLOW.home,
  support: GLOW.dashboard,
}

const LEAVE_MS = 220
const ARRIVE_MS = 1300

function Room({
  setup,
  refreshSetup,
  settings,
  tutorial = null,
  tutorialDone,
  over,
}: {
  setup: SetupState
  refreshSetup: () => void
  settings: SettingsState
  tutorial?: 'lesson' | 'launch' | null
  tutorialDone?: () => void
  over?: ReactNode
}) {
  const code = chosenLanguage(settings.settings?.language, setup.language)
  const words = wordsFor(code)
  const cw = companionWords(code)
  const [section, setSection] = useState<SectionId>('overview')
  const [supportTab, setSupportTab] = useState<SupportTab>('install')
  const [leaving, setLeaving] = useState(false)
  const [phase, setPhase] = useState<Phase>(tutorial ?? 'room')
  const [arrivedPose, setArrivedPose] = useState(false)
  const pose: Pose = arrivedPose ? POSE[phase] : 'dive'
  const showScreen = phase === 'lesson' || phase === 'launch' || section === 'overview' || section === 'cabin'
  const interactionKey = settings.settings?.interaction.key ?? DEFAULT_KEY
  const held = useHeldKey(interactionKey, settings.settings?.interaction.mode ?? 'hold', phase === 'lesson')
  const gameRunning = useHostStatusSelector((s) => Boolean(s?.gameConnected))
  const demo = useDemo({
    gameRunning,
    canHibernate: phase === 'room',
    active: showScreen,
  })
  const [powered, setPowered] = useState(false)
  const [banner, setBanner] = useState<Banner | null>(null)
  const [scanning, setScanning] = useState(false)
  const [glow, setGlow] = useState(GLOW.home)
  const [cursor, setCursor] = useState<{ x: number; y: number; pressing: boolean } | null>(null)
  const [checks, setChecks] = useState<Record<string, GameCheck>>({})
  const checked = useCallback((dir: string, check: GameCheck) => setChecks((known) => ({ ...known, [dir]: check })), [])
  const stableStatus = useStableHostStatus()
  const signedIn = useSignedIn(stableStatus)
  const [uninstalling, setUninstalling] = useState(false)
  const [choosingLanguage, setChoosingLanguage] = useState(false)
  const [mobileWebUiOpen, setMobileWebUiOpen] = useState(false)
  const [leavingPc, setLeavingPc] = useState(false)
  const update = useUpdateOffer()
  const { custom, refresh: refreshCustom } = useCustomizations()
  const [updateShown, setUpdateShown] = useState(false)
  const offered = useRef<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const arrived = useRef(performance.now() + ARRIVE_MS)
  const leaveTimerRef = useRef<number | null>(null)
  const rebootTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current)
      if (rebootTimerRef.current !== null) window.clearTimeout(rebootTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const frame = requestAnimationFrame(() => setArrivedPose(true))
    const timer = window.setTimeout(() => setArrivedPose(true), 150)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [])

  const { send } = demo
  const look = settings.settings?.look
  useEffect(() => {
    if (!demo.ready || !custom) return
    send({
      type: 'looks',
      custom,
      base: FILES_BASE,
      wallpaper: look?.wallpaper ?? null,
      iconSet: look?.iconSet ?? null,
      iconStyle: look?.iconStyle ?? 'auto',
    })
  }, [demo.ready, custom, look?.wallpaper, look?.iconSet, look?.iconStyle, send])
  const lastGo = useRef<{ route: string; at: number } | null>(null)
  const screen: Screen = {
    send,
    go: (route) => {
      const now = performance.now()
      if (lastGo.current?.route === route && now - lastGo.current.at < 500) return
      lastGo.current = { route, at: now }
      send({ type: 'go', to: route })
    },
    locate: demo.locate,
    ready: demo.ready,
    banner: setBanner,
    scan: setScanning,
    glow: setGlow,
    cursor: setCursor,
    reboot: () => {
      send({ type: 'power', on: false })
      if (rebootTimerRef.current !== null) window.clearTimeout(rebootTimerRef.current)
      rebootTimerRef.current = window.setTimeout(() => {
        rebootTimerRef.current = null
        send({ type: 'power', on: true })
      }, 450)
    },
    powered,
    leaving,
    settling: () => Math.max(0, arrived.current - performance.now()),
  }

  useEffect(() => {
    if (!demo.ready) {
      lastGo.current = null
      return
    }
    send({ type: 'power', on: true })
    setPowered(true)
  }, [demo.ready, send])
  useEffect(() => {
    if (demo.ready) send({ type: 'language', code })
  }, [demo.ready, code, send])
  const map = defaultMapAddress(stableStatus)
  const mapKey = map ? `${map.base}#${map.built}` : ''
  useEffect(() => {
    if (map) send({ type: 'map', base: map.base, built: map.built })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapKey, demo.ready, send])

  const open = (next: SectionId) => {
    if (next === section || leaving) return
    setLeaving(true)
    if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current)
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null
      setSection(next)
      setLeaving(false)
    }, LEAVE_MS)
  }

  useTilt(root, phase === 'lesson' || !showScreen)

  const nextInTour = () => {
    const at = TOUR.indexOf(section)
    if (at === TOUR.length - 1) setPhase('launch')
    else open(TOUR[at + 1])
  }
  const roomShown = phase === 'tour' || phase === 'room'
  useEffect(() => {
    if (!update || phase !== 'room' || offered.current === update.version) return
    offered.current = update.version
    setUpdateShown(true)
  }, [update, phase])

  const mapProgress = useMapProgress(stableStatus)
  const basePage: Omit<PageProps, 'status'> = {
    settings,
    setup,
    refreshSetup,
    cw,
    checks,
    mapProgress,
    checked,
    signedIn,
    uninstall: () => setUninstalling(true),
    chooseLanguage: () => setChoosingLanguage(true),
    openMobileWebUi: () => setMobileWebUiOpen(true),
    openDiagnostics: () => {
      setSupportTab('about')
      open('support')
    },
    update,
    showUpdate: () => setUpdateShown(true),
    custom,
    refreshCustom,
    tutorial: () => setPhase('lesson'),
  }
  return (
    <div
      ref={root}
      className="ob cp"
      lang={words.locale}
      data-power={powered || undefined}
      data-leaving-pc={leavingPc || undefined}
      data-phase={phase}
      data-layout={showScreen ? 'preview' : 'wide'}
      style={{ '--section-glow': SECTION_GLOW[section] } as CSSProperties}
    >
      {!(demo.hibernating && phase === 'room') && (
        <TruckScreen
          frame={demo.frame}
          ready={demo.ready}
          pose={pose}
          glow={glow}
          banner={banner}
          scanning={scanning}
          hidden={!showScreen}
        >
          <GlassCursor
            x={cursor?.x ?? 640}
            y={cursor?.y ?? 420}
            pressing={cursor?.pressing ?? false}
            visible={cursor !== null}
          />
          {phase === 'lesson' && <TouchLayer active={held} press={(at) => send({ type: 'press', ...at })} />}
        </TruckScreen>
      )}
      <WordsContext.Provider value={{ words, code }}>
        <RoomText.Provider value={{ locale: words.locale, back: words.back }}>
          <ScreenContext.Provider value={screen}>
            {phase === 'lesson' && (
              <Lesson
                cw={cw}
                interactionKey={interactionKey}
                held={held}
                route={demo.route}
                next={() => {
                  open('overview')
                  setPhase('tour')
                }}
              />
            )}
            {phase === 'launch' && (
              <Launch
                done={() => {
                  setPhase('room')
                  tutorialDone?.()
                }}
              />
            )}
            {roomShown && (
              <SectionList
                section={section}
                open={open}
                cw={cw}
                words={words}
                status={stableStatus}
                signedIn={signedIn}
                settings={settings}
                setup={setup}
                update={update}
                mapProgress={mapProgress}
              />
            )}
            {roomShown && (
              <ActiveSectionPage
                section={section}
                supportTab={supportTab}
                onSupportTabChange={setSupportTab}
                stableStatus={stableStatus}
                basePage={basePage}
              />
            )}
            {phase === 'tour' && (
              <TourCard cw={cw} section={section} last={section === TOUR[TOUR.length - 1]} next={nextInTour} />
            )}
            {mobileWebUiOpen && (
              <MobileWebUiSheet
                status={stableStatus}
                settings={settings}
                cw={cw}
                close={() => setMobileWebUiOpen(false)}
              />
            )}
            {choosingLanguage && (
              <LanguageSheet
                cw={cw}
                settings={settings}
                game={chosenLanguage(null, setup.language)}
                close={() => setChoosingLanguage(false)}
              />
            )}
            {uninstalling && (
              <UninstallSheet cw={cw} close={() => setUninstalling(false)} farewell={() => setLeavingPc(true)} />
            )}
            {updateShown && update && !uninstalling && (
              <UpdateSheet cw={cw} offer={update} close={() => setUpdateShown(false)} />
            )}
            {phase === 'room' && <FinishUpdate cw={cw} setup={setup} />}
            {over}
          </ScreenContext.Provider>
        </RoomText.Provider>
      </WordsContext.Provider>
    </div>
  )
}

/**
 * Isolates live 1 Hz FPS/dropped-frame status subscriptions to the only views that display them
 * (`overview` and `support` → `about`), keeping all other pages and the shell idle on 1 Hz heartbeats.
 */
function ActiveSectionPage({
  section,
  supportTab,
  onSupportTabChange,
  stableStatus,
  basePage,
}: {
  section: SectionId
  supportTab: SupportTab
  onSupportTabChange: (tab: SupportTab) => void
  stableStatus: HostStatus | null
  basePage: Omit<PageProps, 'status'>
}) {
  if (section === 'overview') return <LiveScreenPage basePage={basePage} />
  if (section === 'support' && supportTab === 'about') {
    return <LiveSupportAboutPage basePage={basePage} tab={supportTab} onTabChange={onSupportTabChange} />
  }
  const page: PageProps = { ...basePage, status: stableStatus }
  switch (section) {
    case 'cabin':
      return <CabinPage {...page} />
    case 'map':
      return <MapPage {...page} />
    case 'accounts':
      return <Accounts {...page} />
    case 'preferences':
      return <Options {...page} />
    case 'support':
      return <SupportPage {...page} tab={supportTab} onTabChange={onSupportTabChange} />
  }
}

function LiveScreenPage({ basePage }: { basePage: Omit<PageProps, 'status'> }) {
  const status = useHostStatus()
  return <ScreenPage {...basePage} status={status} />
}

function LiveSupportAboutPage({
  basePage,
  tab,
  onTabChange,
}: {
  basePage: Omit<PageProps, 'status'>
  tab: SupportTab
  onTabChange: (tab: SupportTab) => void
}) {
  const status = useHostStatus()
  return <SupportPage {...basePage} status={status} tab={tab} onTabChange={onTabChange} />
}

function SectionList({
  section,
  open,
  cw,
  words,
  status,
  signedIn,
  settings,
  setup,
  update,
  mapProgress,
}: {
  section: SectionId
  open(section: SectionId): void
  cw: CompanionWords
  words: Words
  status: HostStatus | null
  signedIn: SignedIn
  settings: SettingsState
  setup: SetupState
  update: Offer | null
  mapProgress: MapProgress
}) {
  const list = useRef<HTMLDivElement>(null)
  const [lit, setLit] = useState<{ top: number; height: number } | null>(null)
  const version = useVersion()
  const state = screenState(status)
  const keyName = useKeyName(settings.settings?.interaction.key ?? DEFAULT_KEY, words)

  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>(`[data-section="${section}"]`)
    if (row) setLit({ top: row.offsetTop, height: row.offsetHeight })
  }, [section])

  const signedInCount = RELEASED_ACCOUNT_SERVICES.filter((service) => signedIn[service] === true).length
  const perf = settings.settings?.graphics.performance ?? 'auto'
  const perfValue =
    perf === 'lite'
      ? cw.screen.performanceLite
      : perf === 'quality'
        ? cw.screen.performanceQuality
        : cw.screen.performanceAuto
  const gamesSummary = GAME_KINDS.filter((kind) => setup.games.some((game) => game.kind === kind))
    .map((kind) => GAME_SHORT_NAMES[kind])
    .join(' & ')

  const value: Record<SectionId, string> = {
    overview:
      state === 'live'
        ? cw.values.on
        : state === 'original'
          ? cw.values.off
          : state === 'notInCab'
            ? cw.values.waiting
            : state === 'unsupported'
              ? cw.screen.screenUnsupported
              : '',
    cabin: keyName,
    map: mapValue(status, mapProgress, cw, words),
    accounts: signedInCount > 0 ? cw.values.signedInCount.replace('{n}', String(signedInCount)) : cw.values.none,
    preferences: perfValue,
    support: update ? cw.update.badge : gamesSummary || version,
  }

  let place = 2
  return (
    <nav className="cp-list" aria-label="TruckPlay">
      <header className="cp-brand ob-in" style={n(0)}>
        <img src="/truckplay.png" alt="" />
        <span>
          <b>TruckPlay</b>
          <span className="cp-state" data-state={state}>
            <i />
            {cw.state[state]}
          </span>
        </span>
      </header>
      <div ref={list} className="cp-list-items">
        {lit && <i className="cp-lit" style={{ height: lit.height, transform: `translate3d(0, ${lit.top}px, 0)` }} />}
        {SECTIONS.map((group, g) => (
          <div key={g} className="cp-group">
            {group.map((id) => (
              <button
                key={id}
                type="button"
                className="cp-row ob-in"
                style={n(place++)}
                data-section={id}
                data-here={id === section || undefined}
                onClick={() => open(id)}
              >
                <b>{cw.sections[id]}</b>
                <span>{value[id]}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </nav>
  )
}

function mapValue(status: HostStatus | null, progress: MapProgress, cw: CompanionWords, words: Words): string {
  const map = status?.map
  switch (map?.state) {
    case 'ready':
    case 'building':
      return progress.building ? percent(words, progress.shown) : cw.values.ready
    case 'waitingForGame':
    case 'waitingForMemory':
      return cw.values.waiting
    case 'failed':
    case 'notAllowed':
      return cw.values.failed
    default:
      return ''
  }
}

function useVersion(): string {
  const [version, setVersion] = useState('')
  useEffect(() => {
    appVersion().then(setVersion, () => setVersion(''))
  }, [])
  return version
}

function useShowWhenReady(ready: boolean) {
  useEffect(() => {
    if (!ready) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        call('companion_ready').then(
          () => window.dispatchEvent(new Event('focus')),
          (error: unknown) => console.error('The window could not be shown', error),
        )
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [ready])
}
