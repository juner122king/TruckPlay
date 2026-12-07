import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { NoteGlyph, PauseGlyph, PlayGlyph } from '../music/glyphs'
import { useNowPlayingTrack } from '../../dashboard/useNowPlaying'
import { smoothThrough } from './curve'
import { useWallpapers } from '../../state/looks'
import { pickVariant, prepareWallpaper } from '../../wallpapers'
import { type Appearance, resolveAppearance } from '../../state/appearance'
import { RELEASED_APP_IDS } from '../../state/apps'
import { visibleHomeApps } from '../../state/homeLayout'
import { useAppIcon, useLook, useScreenProfile } from '../../state/hooks'
import { engineName, SEARCH_ENGINES } from '../safari/address'
import {
  CLEAR_TIMEFRAMES,
  type ClearTimeframe,
  clearHistory,
  setEngine,
  setPageColour,
  setTabBar,
  timeframeStart,
  useSafari,
} from '../safari/safari'
import { timeframeName } from '../safari/SafariApp'
import { DASHBOARD_WIDGETS, type DashboardWidget, useCabin, useLive } from '../../state/store'
import { useSimulation } from '../../state/simulation'
import { MAP_UI_SIZES, MAP_ZOOM_INTENSITIES } from '../../maps/camera'
import { useText } from '../../state/text'
import { TEXT_SIZES } from '../../state/textSize'
import { CheckRow, Group, NavRow, Page, SwitchRow } from './components'
import { HomeLayoutPage } from './HomeLayoutPage'
import { SidebarSettingsPage } from './SidebarSettingsPage'
import {
  AppearanceGlyph,
  CheckGlyph,
  ClockGlyph,
  DashboardGlyph,
  HomeLayoutGlyph,
  NotificationsGlyph,
  NowPlayingGlyph,
  SidebarGlyph,
  SoundGlyph,
  SunGlyph,
  WallpaperGlyph,
} from './glyphs'
import {
  PARENT,
  rootSectionOf,
  SettingsLayoutContext,
  type SettingsPage,
  type TopSettingsPage,
  useSettings,
} from './settings'
import './settings.css'
import {
  cabClock,
  EQUALIZER_BANDS,
  EQUALIZER_MOST,
  type Equalizer,
  isInHost,
  type PerformanceMode,
  postToHost,
} from '../../../shared/host'

/** Minimum container width (page px) for wide master-detail split view; narrower displays (e.g. 7" Scania) fall
 * back to the single-column drill-down list. */
const SPLIT_MIN_WIDTH = 760

/**
 * The Settings app, in iOS 26 / iPadOS Settings look: responsive master-detail split view on standard and wide
 * screens, single-column drill-down on compact screens, with inset grouped cards, coloured tiles, and pill switches.
 */
export function SettingsApp() {
  const text = useText()
  const rootRef = useRef<HTMLElement>(null)
  const [split, setSplit] = useState(true)
  const page = useSettings((state) => state.page)
  const lastSection = useSettings((state) => state.lastSection)
  const went = useSettings((state) => state.went)

  useLayoutEffect(() => {
    const element = rootRef.current
    if (!element) return
    const check = () => {
      if (element.clientWidth > 0) setSplit(element.clientWidth >= SPLIT_MIN_WIDTH)
    }
    check()
    const observer = new ResizeObserver(check)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // Opened again, the page it was left on comes with the window, without a slide of its own.
  useEffect(() => () => useSettings.setState({ went: 'none' }), [])

  const detailPage: SettingsPage = split && page === 'list' ? lastSection : page
  const activeSection = rootSectionOf(detailPage, lastSection)
  const showBack = !split || PARENT[detailPage] !== undefined

  return (
    <SettingsLayoutContext.Provider value={{ split, showBack }}>
      <section
        ref={rootRef}
        className={split ? 'app-panel settings-app split' : 'app-panel settings-app'}
        aria-label={text.apps.settings}
      >
        {split ? (
          <>
            <aside className="settings-master" aria-label={text.apps.settings}>
              <div className="settings-master-scroll">
                <h1 className="settings-large-title">{text.apps.settings}</h1>
                <SettingsCategoryGroups mode="master" activeSection={activeSection} />
              </div>
            </aside>
            <div className="settings-detail">
              <div key={detailPage} className={`settings-page went-${went}`}>
                <PageContent page={detailPage} />
              </div>
            </div>
          </>
        ) : (
          <div key={page} className={`settings-page went-${went}`}>
            <PageContent page={page} />
          </div>
        )}
      </section>
    </SettingsLayoutContext.Provider>
  )
}

function PageContent({ page }: { page: SettingsPage }) {
  switch (page) {
    case 'list':
      return <ListPage />
    case 'homeLayout':
      return <HomeLayoutPage />
    case 'sidebar':
      return <SidebarSettingsPage />
    case 'appearance':
      return <AppearancePage />
    case 'wallpaper':
      return <WallpaperPage />
    case 'dashboard':
      return <DashboardPage />
    case 'nowPlaying':
      return <NowPlayingPage />
    case 'sound':
      return <SoundPage />
    case 'equalizer':
      return <EqualizerPage />
    case 'textSize':
      return <TextSizePage />
    case 'dateTime':
      return <DateTimePage />
    case 'notifications':
      return <NotificationsPage />
    case 'maps':
      return <MapsPage />
    case 'safari':
      return <SafariPage />
    case 'searchEngine':
      return <SearchEnginePage />
    case 'clearHistory':
      return <ClearHistoryPage />
  }
}

/** The appearance the mode asks for now (before a wallpaper with one variant only overrules it). */
function useWantedAppearance(): Appearance {
  const mode = useCabin((state) => state.appearanceMode)
  return useLive((state) =>
    resolveAppearance(mode, {
      gameTime: state.telemetry ? cabClock(state.telemetry, state.clockShift) : null,
      lowBeam: state.telemetry?.lowBeam ?? false,
    }),
  )
}

function SettingsCategoryGroups({ mode, activeSection }: { mode: 'master' | 'list'; activeSection?: TopSettingsPage }) {
  const text = useText()
  const open = useSettings((state) => state.open)
  const selectSection = useSettings((state) => state.selectSection)
  const mapsIcon = useAppIcon('maps')
  const safariIcon = useAppIcon('safari')
  const appearanceMode = useCabin((state) => state.appearanceMode)
  const wanted = useWantedAppearance()
  const mapAutoZoom = useCabin((state) => state.mapAutoZoom)
  const mapZoomIntensity = useCabin((state) => state.mapZoomIntensity)
  const dnd = useSimulation((state) => state.dnd)
  const homeLayout = useCabin((state) => state.homeLayout)
  const pinnedSidebar = useCabin((state) => state.sidebarPinnedApps)
  const equalizerCustom = useCabin((state) => state.equalizerCustom)
  const hours24 = useCabin((state) => state.hours24)

  const visibleCount = visibleHomeApps(homeLayout).length
  const totalCount = RELEASED_APP_IDS.length
  const isMaster = mode === 'master'
  const pick = (section: TopSettingsPage) => (isMaster ? selectSection(section) : open(section))
  const isSelected = (section: TopSettingsPage) => isMaster && activeSection === section

  return (
    <>
      <Group header={isMaster ? text.settings.sections.layoutLook : undefined}>
        <NavRow
          tile="var(--apple-blue)"
          icon={<HomeLayoutGlyph />}
          label={isMaster ? text.settings.homeLayout.shortTitle : text.settings.homeLayout.title}
          value={text.settings.homeLayout.countSummary(visibleCount, totalCount)}
          selected={isSelected('homeLayout')}
          compactChevron={!isMaster}
          onOpen={() => pick('homeLayout')}
        />
        <NavRow
          tile="var(--apple-teal)"
          icon={<SidebarGlyph />}
          label={isMaster ? text.settings.sidebar.shortTitle : text.settings.sidebar.title}
          value={
            pinnedSidebar.length > 0
              ? text.settings.sidebar.pinnedCount(pinnedSidebar.length)
              : text.settings.sidebar.autoSummary
          }
          selected={isSelected('sidebar')}
          compactChevron={!isMaster}
          onOpen={() => pick('sidebar')}
        />
        <NavRow
          tile="var(--apple-blue)"
          icon={<AppearanceGlyph />}
          label={text.settings.appearance}
          value={appearanceMode === 'auto' ? text.settings.automatic : text.settings[wanted]}
          selected={isSelected('appearance')}
          compactChevron={!isMaster}
          onOpen={() => pick('appearance')}
        />
        <NavRow
          tile="var(--apple-cyan)"
          icon={<WallpaperGlyph />}
          label={text.settings.wallpaper}
          selected={isSelected('wallpaper')}
          compactChevron={!isMaster}
          onOpen={() => pick('wallpaper')}
        />
      </Group>
      <Group header={isMaster ? text.settings.sections.drivingMedia : undefined}>
        <NavRow
          tile="var(--apple-indigo)"
          icon={<DashboardGlyph />}
          label={text.settings.dashboard}
          selected={isSelected('dashboard')}
          compactChevron={!isMaster}
          onOpen={() => pick('dashboard')}
        />
        <NavRow
          tile="var(--apple-pink)"
          icon={<NowPlayingGlyph />}
          label={text.nowPlaying}
          selected={isSelected('nowPlaying')}
          compactChevron={!isMaster}
          onOpen={() => pick('nowPlaying')}
        />
        <NavRow
          tile="var(--apple-red)"
          icon={<SoundGlyph />}
          label={text.settings.sound}
          value={isMaster ? (equalizerCustom ? text.settings.custom : text.settings.recommended) : undefined}
          selected={isSelected('sound')}
          compactChevron={!isMaster}
          onOpen={() => pick('sound')}
        />
      </Group>
      <Group header={isMaster ? text.settings.sections.system : undefined}>
        <NavRow
          tile="var(--apple-gray)"
          icon={<ClockGlyph />}
          label={text.settings.dateTime}
          value={isMaster ? (hours24 ? '24h' : '12h') : undefined}
          selected={isSelected('dateTime')}
          compactChevron={!isMaster}
          onOpen={() => pick('dateTime')}
        />
        <NavRow
          tile="var(--apple-indigo)"
          icon={<NotificationsGlyph />}
          label={text.settings.notifications}
          value={dnd ? text.messages.dndBadge : undefined}
          selected={isSelected('notifications')}
          compactChevron={!isMaster}
          onOpen={() => pick('notifications')}
        />
      </Group>
      <Group header={isMaster ? text.settings.sections.apps : undefined}>
        <NavRow
          tile="transparent"
          icon={<img className="settings-app-icon" src={mapsIcon} alt="" />}
          label={text.apps.maps}
          value={mapAutoZoom ? text.settings.zoomIntensities[mapZoomIntensity] : text.settings.off}
          selected={isSelected('maps')}
          compactChevron={!isMaster}
          onOpen={() => pick('maps')}
        />
        <NavRow
          tile="transparent"
          icon={<img className="settings-app-icon" src={safariIcon} alt="" />}
          label={text.apps.safari}
          selected={isSelected('safari')}
          compactChevron={!isMaster}
          onOpen={() => pick('safari')}
        />
      </Group>
    </>
  )
}

function ListPage() {
  const text = useText()
  return (
    <Page title={text.apps.settings} list>
      <SettingsCategoryGroups mode="list" />
    </Page>
  )
}

/** Maps' driving camera preferences: dynamic speed zoom & tilt, junction approach zoom-in, and intensity. */
function MapsPage() {
  const text = useText()
  const autoZoom = useCabin((state) => state.mapAutoZoom)
  const setAutoZoom = useCabin((state) => state.setMapAutoZoom)
  const intensity = useCabin((state) => state.mapZoomIntensity)
  const setIntensity = useCabin((state) => state.setMapZoomIntensity)
  const junctionZoom = useCabin((state) => state.mapJunctionZoom)
  const setJunctionZoom = useCabin((state) => state.setMapJunctionZoom)
  const uiSize = useCabin((state) => state.mapUiSize)
  const setUiSize = useCabin((state) => state.setMapUiSize)
  return (
    <Page title={text.apps.maps}>
      <Group header={text.settings.mapUiSize} footer={text.settings.mapUiSizeFooter}>
        {MAP_UI_SIZES.map((choice) => (
          <CheckRow
            key={choice}
            label={text.settings.mapUiSizes[choice]}
            on={uiSize === choice}
            onPick={() => setUiSize(choice)}
          />
        ))}
      </Group>
      <Group footer={text.settings.mapDynamicViewFooter}>
        <SwitchRow label={text.settings.mapDynamicView} on={autoZoom} onToggle={setAutoZoom} />
        {autoZoom && <SwitchRow label={text.settings.mapJunctionZoom} on={junctionZoom} onToggle={setJunctionZoom} />}
      </Group>
      {autoZoom && (
        <Group header={text.settings.mapZoomIntensity} footer={text.settings.mapZoomIntensityFooter}>
          {MAP_ZOOM_INTENSITIES.map((choice) => (
            <CheckRow
              key={choice}
              label={text.settings.zoomIntensities[choice]}
              on={intensity === choice}
              onPick={() => setIntensity(choice)}
            />
          ))}
        </Group>
      )}
    </Page>
  )
}

/** Safari's settings, as iOS's Settings › Apps › Safari has them (those the cab's Safari has): its search engine,
 * the tab bar (Separate or Compact, and Show Color in Tab Bar), and History and Website Data. */
function SafariPage() {
  const text = useText()
  const open = useSettings((state) => state.open)
  const engine = useSafari((state) => state.engine)
  const tabBar = useSafari((state) => state.tabBar)
  const tinted = useSafari((state) => state.pageColour)
  return (
    <Page title={text.apps.safari}>
      <Group>
        <NavRow label={text.safari.searchEngine} value={engineName(engine)} onOpen={() => open('searchEngine')} />
      </Group>
      <Group header={text.safari.tabs}>
        <CheckRow label={text.safari.separateTabBar} on={tabBar === 'separate'} onPick={() => setTabBar('separate')} />
        <CheckRow label={text.safari.compactTabBar} on={tabBar === 'compact'} onPick={() => setTabBar('compact')} />
        <SwitchRow label={text.safari.showColor} on={tinted} onToggle={setPageColour} />
      </Group>
      <Group header={text.safari.historyAndData}>
        <button type="button" className="settings-row settings-action" onClick={() => open('clearHistory')}>
          {text.safari.clearData}
        </button>
      </Group>
    </Page>
  )
}

/** Clear History and Website Data, as Safari's sheet: how much (a timeframe), Close All Tabs, and Clear History. */
function ClearHistoryPage() {
  const text = useText()
  const back = useSettings((state) => state.back)
  const count = useSafari((state) => state.tabs.length)
  const [timeframe, setTimeframe] = useState<ClearTimeframe>('lastHour')
  const [closeTabs, setCloseTabs] = useState(false)
  return (
    <Page title={text.safari.clearHistory}>
      <Group header={text.safari.clearTimeframe}>
        {CLEAR_TIMEFRAMES.map((choice) => (
          <CheckRow
            key={choice}
            label={timeframeName(choice, text)}
            on={timeframe === choice}
            onPick={() => setTimeframe(choice)}
          />
        ))}
      </Group>
      <Group header={text.safari.additionalOptions} footer={text.safari.closesTabs(count)}>
        <SwitchRow label={text.safari.closeAllTabs} on={closeTabs} onToggle={setCloseTabs} />
      </Group>
      <Group>
        <button
          type="button"
          className="settings-row settings-action destructive"
          onClick={() => {
            clearHistory(timeframeStart(timeframe, Date.now()), closeTabs)
            back()
          }}
        >
          {text.safari.clearHistory}
        </button>
      </Group>
    </Page>
  )
}

/** Safari's search engine (owner 2026-11-07: the player picks; Google as an iPad's starts). */
function SearchEnginePage() {
  const text = useText()
  const engine = useSafari((state) => state.engine)
  return (
    <Page title={text.safari.searchEngine}>
      <Group>
        {SEARCH_ENGINES.map((choice) => (
          <CheckRow key={choice} label={engineName(choice)} on={engine === choice} onPick={() => setEngine(choice)} />
        ))}
      </Group>
    </Page>
  )
}

/** Date & Time: 24-Hour Time, as iOS's (owner 2026-10-28); off, every time WestPlay shows is 12-hour, with AM and
 * PM but in the sidebar. */
function DateTimePage() {
  const text = useText()
  const hours24 = useCabin((state) => state.hours24)
  const setHours24 = useCabin((state) => state.setHours24)
  return (
    <Page title={text.settings.dateTime}>
      <Group>
        <SwitchRow label={text.settings.hours24} on={hours24} onToggle={setHours24} />
      </Group>
    </Page>
  )
}

function NotificationsPage() {
  const text = useText()
  const dnd = useSimulation((state) => state.dnd)
  const setDnd = useSimulation((state) => state.setDnd)
  return (
    <Page title={text.settings.notifications}>
      <Group footer={text.settings.doNotDisturbFooter}>
        <SwitchRow label={text.settings.doNotDisturb} on={dnd} onToggle={setDnd} />
      </Group>
    </Page>
  )
}

/** Light or Dark, each a little picture of the screen, and Automatic (iOS's Display & Brightness). */
function AppearancePage() {
  const text = useText()
  const mode = useCabin((state) => state.appearanceMode)
  const setMode = useCabin((state) => state.setAppearanceMode)
  const wanted = useWantedAppearance()
  // The Vehicle Bar: only on a screen that has one (the truck's own bar, beside WestPlay).
  const hasBar = useScreenProfile().oemStrip !== null
  const oemMode = useCabin((state) => state.oemMode)
  const chooseOemMode = useCabin((state) => state.chooseOemMode)
  const performanceMode = useCabin((state) => state.performanceMode)
  const choosePerformanceMode = useCabin((state) => state.choosePerformanceMode)
  const open = useSettings((state) => state.open)
  return (
    <Page title={text.settings.appearance}>
      <Group footer={text.settings.automaticFooter}>
        <div className="appearance-choices">
          {(['light', 'dark'] as const).map((appearance) => (
            <button
              key={appearance}
              type="button"
              className="appearance-choice"
              aria-pressed={wanted === appearance}
              onClick={() => setMode(appearance)}
            >
              <ScreenPicture appearance={appearance} />
              <span className="appearance-name">{text.settings[appearance]}</span>
              <span className={wanted === appearance ? 'settings-radio on' : 'settings-radio'}>
                {wanted === appearance && <CheckGlyph />}
              </span>
            </button>
          ))}
        </div>
        <SwitchRow
          label={text.settings.automatic}
          on={mode === 'auto'}
          // Off, it keeps what Automatic shows now.
          onToggle={(on) => setMode(on ? 'auto' : wanted)}
        />
      </Group>
      <Group header={text.settings.brightness}>
        <BrightnessSlider />
      </Group>
      <Group>
        <NavRow label={text.settings.textSize} onOpen={() => open('textSize')} />
      </Group>
      {hasBar && (
        <Group footer={text.settings.vehicleBarFooter}>
          <SwitchRow
            label={text.settings.vehicleBar}
            on={oemMode === 'auto'}
            onToggle={(on) => chooseOemMode(on ? 'auto' : 'off')}
          />
        </Group>
      )}
      <Group header={text.settings.performanceMode} footer={text.settings.performanceModeFooter}>
        {(['auto', 'lite', 'quality'] as readonly PerformanceMode[]).map((choice) => (
          <CheckRow
            key={choice}
            label={text.settings.performanceModes[choice]}
            on={performanceMode === choice}
            onPick={() => choosePerformanceMode(choice)}
          />
        ))}
      </Group>
    </Page>
  )
}

/**
 * The screen's brightness, as iOS's (Display & Brightness): a slider between a small and a large sun, dragged or
 * tapped, the screen following it at once. Its light is scaled by the host, for everything on the screen
 * (store.ts `brightness`).
 */
function BrightnessSlider() {
  const text = useText()
  const level = useCabin((state) => state.brightness)
  const setLevel = useCabin((state) => state.setBrightness)
  const track = useRef<HTMLDivElement>(null)
  const [held, setHeld] = useState(false)
  const follow = (event: PointerEvent) => {
    const box = track.current?.getBoundingClientRect()
    if (!box || box.width === 0) return
    setLevel(Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)))
  }
  const at = `${level * 100}%`
  return (
    <div className="text-size-row">
      <span className="brightness-sun">
        <SunGlyph />
      </span>
      <div
        ref={track}
        className={held ? 'text-size-track dragging' : 'text-size-track'}
        data-own-drag
        role="slider"
        aria-label={text.settings.brightness}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          setHeld(true)
          follow(event)
        }}
        onPointerMove={(event) => held && follow(event)}
        onPointerUp={() => setHeld(false)}
        onPointerCancel={() => setHeld(false)}
      >
        <span className="text-size-line" />
        <span className="brightness-fill" style={{ width: at }} />
        <span className="text-size-thumb" style={{ left: at }} />
      </div>
      <span className="brightness-sun">
        <SunGlyph large />
      </span>
    </div>
  )
}

/**
 * The apps' text size, as iOS's Text Size (owner 2026-10-22): its own text at the size chosen, and a slider
 * of nine steps between a small and a large A, dragged or tapped (state/textSize.ts).
 */
function TextSizePage() {
  const text = useText()
  return (
    <Page title={text.settings.textSize}>
      <p className="text-size-about">{text.settings.textSizeAbout}</p>
      <Group>
        <TextSizeSlider />
      </Group>
    </Page>
  )
}

/** The slider: a line with a tick at each step and the thumb on the one chosen. Dragged, the thumb follows the
 * finger and the size changes at each step it passes; let go, it settles on the step. */
function TextSizeSlider() {
  const text = useText()
  const step = useCabin((state) => state.textSize)
  const setStep = useCabin((state) => state.setTextSize)
  const track = useRef<HTMLDivElement>(null)
  // Where along the track the finger is while it drags (0 to 1), `null` otherwise.
  const [held, setHeld] = useState<number | null>(null)
  const last = TEXT_SIZES.length - 1
  const follow = (event: PointerEvent) => {
    const box = track.current?.getBoundingClientRect()
    if (!box || box.width === 0) return
    const along = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width))
    setHeld(along)
    const nearest = Math.round(along * last)
    if (nearest !== step) setStep(nearest)
  }
  const at = (index: number) => `${(index / last) * 100}%`
  return (
    <div className="text-size-row">
      <span className="text-size-a small" aria-hidden>
        A
      </span>
      <div
        ref={track}
        className={held === null ? 'text-size-track' : 'text-size-track dragging'}
        data-own-drag
        role="slider"
        aria-label={text.settings.textSize}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={step}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          follow(event)
        }}
        onPointerMove={(event) => held !== null && follow(event)}
        onPointerUp={() => setHeld(null)}
        onPointerCancel={() => setHeld(null)}
      >
        <span className="text-size-line" />
        {TEXT_SIZES.map((_, index) => (
          <span key={index} className="text-size-tick" style={{ left: at(index) }} />
        ))}
        <span className="text-size-thumb" style={{ left: held === null ? at(step) : `${held * 100}%` }} />
      </div>
      <span className="text-size-a large" aria-hidden>
        A
      </span>
    </div>
  )
}

/** A little picture of the screen in an appearance: a wallpaper, the sidebar and the Dashboard's widgets. */
function ScreenPicture({ appearance }: { appearance: Appearance }) {
  return (
    <span className={`screen-picture ${appearance}`} aria-hidden>
      <span className="screen-picture-sidebar" />
      <span className="screen-picture-widget large" />
      <span className="screen-picture-widget" />
      <span className="screen-picture-widget" />
    </span>
  )
}

function WallpaperPage() {
  const text = useText()
  const wallpaperId = useCabin((state) => state.wallpaperId)
  const setWallpaper = useCabin((state) => state.setWallpaper)
  const wallpapers = useWallpapers()
  const { appearance } = useLook()
  return (
    <Page title={text.settings.wallpaper}>
      <Group>
        <div className="wallpaper-choices">
          {wallpapers.map((wallpaper) => (
            <button
              key={wallpaper.id}
              type="button"
              className="wallpaper-choice"
              aria-pressed={wallpaper.id === wallpaperId}
              onClick={() => setWallpaper(wallpaper.id)}
            >
              <WallpaperThumbnail src={pickVariant(wallpaper, appearance).src} />
              <span className="wallpaper-name">{wallpaper.name}</span>
            </button>
          ))}
        </div>
      </Group>
    </Page>
  )
}

/** Thumbnails, each drawn once from its wallpaper: the files are up to 4000 px wide. */
const thumbnails = new Map<string, Promise<string>>()

function WallpaperThumbnail({ src }: { src: string }) {
  const [thumbnail, setThumbnail] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    let made = thumbnails.get(src)
    if (!made) {
      made = prepareWallpaper(src, THUMBNAIL_WIDTH, (THUMBNAIL_WIDTH * 9) / 16).catch(() => src)
      thumbnails.set(src, made)
    }
    void made.then((url) => current && setThumbnail(url))
    return () => {
      current = false
    }
  }, [src])
  return thumbnail ? <img src={thumbnail} alt="" /> : <span className="wallpaper-thumbnail-empty" />
}

/** Twice a thumbnail's width on the screen, so it stays sharp. */
const THUMBNAIL_WIDTH = 600

/** Which widgets the Dashboard shows (turn-by-turn always does while there's a route), and whether its map fills
 * it while driving (dashboard/idle.ts). */
function DashboardPage() {
  const text = useText()
  const widgets = useCabin((state) => state.dashboardWidgets)
  const setWidget = useCabin((state) => state.setDashboardWidget)
  const mapGrows = useCabin((state) => state.mapGrows)
  const setMapGrows = useCabin((state) => state.setMapGrows)
  const names: Record<DashboardWidget, string> = {
    nowPlaying: text.nowPlaying,
    destination: text.destination,
    weather: text.apps.weather,
  }
  return (
    <Page title={text.settings.dashboard}>
      <Group header={text.settings.widgets}>
        {DASHBOARD_WIDGETS.map((widget) => (
          <SwitchRow key={widget} label={names[widget]} on={widgets[widget]} onToggle={(on) => setWidget(widget, on)} />
        ))}
      </Group>
      <Group footer={text.settings.mapWhileDrivingFooter}>
        <SwitchRow label={text.settings.mapWhileDriving} on={mapGrows} onToggle={setMapGrows} />
      </Group>
    </Page>
  )
}

/** The album art on Now Playing and in Music. */
function NowPlayingPage() {
  const text = useText()
  const albumArt = useCabin((state) => state.albumArt)
  const setAlbumArt = useCabin((state) => state.setAlbumArt)
  return (
    <Page title={text.nowPlaying}>
      <Group>
        <SwitchRow label={text.settings.showAlbumArt} on={albumArt} onToggle={setAlbumArt} />
      </Group>
    </Page>
  )
}

/** Sound: the Equalizer (more of the sound's settings may come here). */
function SoundPage() {
  const text = useText()
  const open = useSettings((state) => state.open)
  const custom = useCabin((state) => state.equalizerCustom)
  return (
    <Page title={text.settings.sound}>
      <Group>
        <NavRow
          label={text.settings.equalizer}
          value={custom ? text.settings.custom : text.settings.recommended}
          onOpen={() => open('equalizer')}
        />
      </Group>
    </Page>
  )
}

/**
 * The players' tone, as iOS 27's AirPods Equalizer (owner 2026-10-22): Recommended (the speakers as tuned) or
 * Custom (the player's own curve, kept while Recommended plays); the track playing, to hear it by; and the
 * curve over its three bands, Low, Mid and High, each dragged up or down (one for every truck, ±6 dB).
 */
function EqualizerPage() {
  const text = useText()
  const custom = useCabin((state) => state.equalizerCustom)
  const curve = useCabin((state) => state.equalizer)
  const choose = useCabin((state) => state.chooseEqualizer)
  const reset = useCabin((state) => state.resetEqualizer)
  const flat = EQUALIZER_BANDS.every((band) => curve[band] === 0)
  // The music's spectrum, for the graph's waveform, while the page is open.
  useEffect(() => {
    if (!isInHost()) return
    postToHost({ type: 'spectrum', on: true })
    return () => postToHost({ type: 'spectrum', on: false })
  }, [])
  return (
    <Page title={text.settings.equalizer}>
      <Group footer={text.settings.equalizerFooter}>
        <CheckRow label={text.settings.recommended} on={!custom} onPick={() => choose(false)} />
        <CheckRow label={text.settings.custom} on={custom} onPick={() => choose(true)} />
      </Group>
      <Group>
        <TrackRow />
        {/* In a box of its own: the card's separator lines are drawn before its rows, which an svg can't take. */}
        <div>
          <EqualizerGraph />
        </div>
      </Group>
      <Group>
        <button type="button" className="settings-row settings-action" disabled={!custom || flat} onClick={reset}>
          {text.settings.resetEqualizer}
        </button>
      </Group>
    </Page>
  )
}

/** The track Now Playing shows (the Dashboard's), to hear the tone by: its cover, title and artist, and a
 * button to play or pause it; none, an empty cover and the button greyed. */
function TrackRow() {
  const text = useText()
  const track = useNowPlayingTrack()
  const albumArt = useCabin((state) => state.albumArt)
  const cover = albumArt ? (track?.artwork ?? null) : null
  return (
    <div className="eq-track">
      <span className="eq-track-art">{cover ? <img src={cover} alt="" /> : track && <NoteGlyph size={32} />}</span>
      <span className="eq-track-lines">
        {track && <span className="eq-track-title">{track.title}</span>}
        {track && <span className="eq-track-by">{track.by}</span>}
      </span>
      <button
        type="button"
        className="eq-track-play"
        aria-label={track?.playing ? text.pause : text.play}
        disabled={!track?.playPause}
        onClick={() => track?.playPause?.()}
      >
        {track?.playing ? <PauseGlyph size={34} /> : <PlayGlyph size={34} />}
      </button>
    </div>
  )
}

/** The graph's drawing, in its own units: its width and height, where the three bands stand across it, and
 * how high a band is from its dB (flat in the middle, ±EQUALIZER_MOST at the top and bottom margins). */
const GRAPH = { width: 600, height: 300, top: 24, bottom: 236 }
const BAND_AT: Record<keyof Equalizer, number> = { bass: 100, mid: 300, treble: 500 }
const heightOf = (db: number) =>
  (GRAPH.top + GRAPH.bottom) / 2 - (db / EQUALIZER_MOST) * ((GRAPH.bottom - GRAPH.top) / 2)

/**
 * The curve over the three bands (Low, Mid, High: each a dashed line down the graph, the middle one's column
 * shaded), as iOS draws it: the music's waveform along the middle and, Custom, a smooth line through each
 * band's point over it. A band follows the finger up and down anywhere in its third of the graph, in whole
 * dB; moving one picks Custom.
 */
function EqualizerGraph() {
  const text = useText()
  const custom = useCabin((state) => state.equalizerCustom)
  const curve = useCabin((state) => state.equalizer)
  const setBand = useCabin((state) => state.setEqualizerBand)
  const svg = useRef<SVGSVGElement>(null)
  const [dragging, setDragging] = useState<keyof Equalizer | null>(null)
  const inGraph = (event: PointerEvent) => {
    const matrix = svg.current?.getScreenCTM()?.inverse()
    if (!matrix) return null
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix)
  }
  const drag = (band: keyof Equalizer, event: PointerEvent) => {
    const at = inGraph(event)
    if (!at) return
    const middle = (GRAPH.top + GRAPH.bottom) / 2
    const db = Math.round(((middle - at.y) / ((GRAPH.bottom - GRAPH.top) / 2)) * EQUALIZER_MOST)
    const kept = Math.max(-EQUALIZER_MOST, Math.min(EQUALIZER_MOST, db))
    if (kept !== curve[band] || !custom) setBand(band, kept)
  }
  const shown = custom ? curve : { bass: 0, mid: 0, treble: 0 }
  const points: [number, number][] = [
    [0, heightOf(shown.bass)],
    ...EQUALIZER_BANDS.map((band): [number, number] => [BAND_AT[band], heightOf(shown[band])]),
    [GRAPH.width, heightOf(shown.treble)],
  ]
  const names: Record<keyof Equalizer, string> = {
    bass: text.settings.low,
    mid: text.settings.mid,
    treble: text.settings.high,
  }
  return (
    <svg
      ref={svg}
      className={dragging ? 'eq-graph dragging' : 'eq-graph'}
      viewBox={`0 0 ${GRAPH.width} ${GRAPH.height}`}
      role="group"
      aria-label={text.settings.equalizer}
      // Its own drags (the page's drag to scroll leaves them: shell/dragScroll.ts).
      data-own-drag
      onPointerDown={(event) => {
        const at = inGraph(event)
        if (!at) return
        const band: keyof Equalizer = at.x < GRAPH.width / 3 ? 'bass' : at.x < (2 * GRAPH.width) / 3 ? 'mid' : 'treble'
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(band)
        drag(band, event)
      }}
      onPointerMove={(event) => dragging && drag(dragging, event)}
      onPointerUp={() => setDragging(null)}
      onPointerCancel={() => setDragging(null)}
    >
      <defs>
        <linearGradient id="eq-middle-column" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="eq-column-edge" />
          <stop offset="0.5" className="eq-column-middle" />
          <stop offset="1" className="eq-column-edge" />
        </linearGradient>
      </defs>
      <rect x={200} y={0} width={200} height={GRAPH.bottom + 14} fill="url(#eq-middle-column)" />
      {EQUALIZER_BANDS.map((band) => (
        <line key={band} className="eq-band-line" x1={BAND_AT[band]} x2={BAND_AT[band]} y1={8} y2={GRAPH.bottom + 6} />
      ))}
      <Waveform />
      {custom && (
        <>
          <path className="eq-curve" d={smoothThrough(points)} />
          {EQUALIZER_BANDS.map((band) => (
            <circle
              key={band}
              className={dragging === band ? 'eq-point dragged' : 'eq-point'}
              cx={BAND_AT[band]}
              cy={heightOf(curve[band])}
              r={14}
              role="slider"
              aria-label={names[band]}
              aria-valuemin={-EQUALIZER_MOST}
              aria-valuemax={EQUALIZER_MOST}
              aria-valuenow={curve[band]}
            />
          ))}
        </>
      )}
      {EQUALIZER_BANDS.map((band) => (
        <text key={band} className="eq-band-name" x={BAND_AT[band]} y={GRAPH.height - 16}>
          {names[band]}
        </text>
      ))}
    </svg>
  )
}

/** How many of the waveform's bars there are, and how far up and down from the middle the loudest reaches. */
const WAVEFORM = { bars: 48, reach: 84, thick: 6 }

/**
 * The music's waveform, as iOS draws it under the curve: a row of dots along the middle, each a part of the
 * music's spectrum (the lows on the left, the highs on the right, as the bands stand), growing up and down
 * with its loudness as it plays; stopped, or nothing playing, the dots at rest.
 */
function Waveform() {
  const bars = useLive((state) => state.spectrum)
  const step = (GRAPH.width - 2 * WAVEFORM.thick) / (WAVEFORM.bars - 1)
  return (
    <g className="eq-waveform">
      {Array.from({ length: WAVEFORM.bars }, (_, i) => {
        const loud = Math.min(1, Math.max(0, (bars[i] ?? 0) / 255))
        const tall = WAVEFORM.thick + loud * 2 * WAVEFORM.reach
        return (
          <rect
            key={i}
            x={WAVEFORM.thick / 2 + i * step}
            y={heightOf(0) - tall / 2}
            width={WAVEFORM.thick}
            height={tall}
            rx={WAVEFORM.thick / 2}
          />
        )
      })}
    </g>
  )
}
