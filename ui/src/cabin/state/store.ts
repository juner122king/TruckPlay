import { MEDIA_APPS } from '../../shared/mediaGeneration'
import { releaseMedia } from '../apps/releaseMedia'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import {
  type ClusterSettings,
  type ClusterStatus,
  type CompanySnapshot,
  DEFAULT_CLUSTER_SETTINGS,
  type EngineProfile,
  type Equalizer,
  FLAT,
  type HostMessage,
  type GameWeather,
  hasTruck,
  type JobInfo,
  type JobMarketSnapshot,
  IS_DEMO,
  type KeybindAction,
  type LaneHint,
  isInHost,
  isPerformanceMode,
  type PerformanceMode,
  postToHost,
  type RouteTargetInfo,
  type SemaphoreInfo,
  type SpeedLimitChange,
  subscribeHostMessages,
  type Telemetry,
  toEqualizer,
  type TruckInfo,
} from '../../shared/host'
import type { Maneuver, TurnKind } from '../maps/guidance'
import { isMapUiSize, isMapZoomIntensity, type MapUiSize, type MapZoomIntensity } from '../maps/camera'
import { validLaneHints } from '../maps/laneGuidance'
import { validSpeedLimits } from '../maps/upcomingSpeedLimit'
import {
  receiveAnswer as receiveAppleMusicAnswer,
  receivePlayback as receiveAppleMusicPlayback,
  useAppleMusic,
} from '../apps/music/appleMusic'
import {
  receiveAnswer as receiveBilibiliAnswer,
  receivePlayback as receiveBilibiliPlayback,
  receiveState as receiveBilibiliState,
} from '../apps/bilibili/bilibili'
import {
  receiveAnswer as receiveXimalayaAnswer,
  receivePlayback as receiveXimalayaPlayback,
  receiveState as receiveXimalayaState,
} from '../apps/ximalaya/ximalaya'
import {
  receiveAnswer as receiveDouyinAnswer,
  receivePlayback as receiveDouyinPlayback,
  receiveState as receiveDouyinState,
} from '../apps/douyin/douyin'
import {
  receiveAnswer as receiveHongguoAnswer,
  receivePlayback as receiveHongguoPlayback,
  receiveState as receiveHongguoState,
} from '../apps/hongguo/hongguo'
import {
  receiveAnswer as receiveNeteaseAnswer,
  receivePlayback as receiveNeteasePlayback,
  receiveState as receiveNeteaseState,
} from '../apps/netease/netease'
import {
  receiveAnswer as receiveQqmusicAnswer,
  receivePlayback as receiveQqmusicPlayback,
  receiveState as receiveQqmusicState,
} from '../apps/qqmusic/qqmusic'
import { receiveAnswer, receiveState, useYouTube } from '../apps/youtube/youtube'
import { receiveFolder, receivePlayback as receivePlayerPlayback } from '../apps/player/player'
import {
  receiveClosed as receiveSafariClosed,
  receiveDialog as receiveSafariDialog,
  receiveLetGo as receiveSafariLetGo,
  receiveNoDownload as receiveSafariNoDownload,
  receiveOpened as receiveSafariOpened,
  receivePicture as receiveSafariPicture,
  receivePlaying as receiveSafariPlaying,
  receiveTab as receiveSafariTab,
} from '../apps/safari/safari'
import { useKeyboard } from '../keyboard/store'
import { receiveMapFolder } from '../maps/mapData'
import {
  receiveDetours,
  receiveFollowed,
  receiveRoadDistances,
  receiveRouteAnswer,
  receiveRoutePreview,
  receiveRoutes,
} from '../maps/routeChange'
import { type Point, restLine, type RouteNode, routeSpans } from '../maps/route'
import { DEFAULT_WALLPAPER_ID } from '../wallpapers'
import { type AppId, isReleasedApp } from './apps'
import type { AppearanceMode } from './appearance'
import {
  ALL_DASHBOARD_WIDGETS,
  type DashboardLayout,
  type DashboardWidget,
  type DashboardWidgetSide,
  DEFAULT_DASHBOARD_LAYOUT,
  moveDashboardWidget as moveDashboardWidgetInLayout,
  normalizeDashboardLayout,
  normalizeDashboardWidgets,
  stepDashboardWidget as stepDashboardWidgetInLayout,
} from './dashboardLayout'
import {
  DEFAULT_HOME_LAYOUT,
  type HomeDensity,
  type HomeLayout,
  moveVisibleHomeApp,
  normalizeHomeLayout,
  stepVisibleHomeApp,
  toggleHomeAppHidden,
} from './homeLayout'
import { afterRunningTransition, animateNavigation, launchFor, type LaunchOrigin } from './launch'
import {
  DEFAULT_PINNED_SIDEBAR_APPS,
  INITIAL_NAVIGATION,
  MAX_PINNED_SIDEBAR_APPS,
  navigate,
  type NavigationAction,
  type NavigationState,
  RECENTS_LIMIT,
  type Route,
  routeKey,
  sanitizePinnedSidebarApps,
  uniqueReleasedApps,
} from './navigation'
import { isIconStyle, setIcons, useLooks } from './looks'
import type { OemMode } from './oem'
import { INITIAL_POWER, power, type PowerEvent, type PowerState } from './power'
import { isScreenLayoutId, type ScreenLayoutId } from './screen'
import { DEFAULT_TEXT_SIZE, STEPS_ADDED_BELOW, toTextSize } from './textSize'
import { languageOf, stringsFor } from './strings'
import { clockStyleFor, resetSimulationTracker, type SuppressOptions, useSimulation } from './simulation'
import { receiveGameActionAnswer, resetPhoneTracker, usePhone } from './phone'

export {
  ALL_DASHBOARD_WIDGETS,
  DASHBOARD_WIDGETS,
  type DashboardLayout,
  type DashboardWidget,
  type DashboardWidgetSide,
  DEFAULT_DASHBOARD_LAYOUT,
} from './dashboardLayout'

/**
 * Cabin state that the UI renders from. Telemetry lives in its own store (`useLive`) because it updates
 * up to 20 times a second; components subscribe to just the fields they need.
 */
interface CabinState {
  navigation: NavigationState
  homeLayout: HomeLayout
  sidebarPinnedApps: AppId[]
  appearanceMode: AppearanceMode
  wallpaperId: string
  /** The Dashboard's widgets shown (Settings › Dashboard). */
  dashboardWidgets: Record<DashboardWidget, boolean>
  /** Priority order, side placement, and alert elevation for the Dashboard widget column. */
  dashboardLayout: DashboardLayout
  /** Album art on Now Playing and in Music (Settings, Now Playing): off, a plain note instead. */
  albumArt: boolean
  /** The Dashboard's map filling it while driving, the screen left alone (Settings › Dashboard; owner
   * 2026-11-03): off, the widgets always shown. */
  mapGrows: boolean
  /** Speed-based dynamic zoom & tilt in the standalone Maps app (Settings › Maps). */
  mapAutoZoom: boolean
  /** How strongly the Maps app zooms and tilts with speed and junctions. */
  mapZoomIntensity: MapZoomIntensity
  /** Whether approaching an upcoming turn/junction pulls the Maps camera closer & more overhead. */
  mapJunctionZoom: boolean
  /** Overall HUD UI scale preset in the standalone Maps app (Settings › Maps). */
  mapUiSize: MapUiSize
  /** The clock in 24-hour time (Settings › Date & Time; owner 2026-10-28): off, 12-hour with AM and PM. */
  hours24: boolean
  /** The apps' text size, a step of `TEXT_SIZES` (Settings › Appearance › Text Size). */
  textSize: number
  /** The truck's own strip: kept (`auto`) or not, as set in the companion window (the host sends it). */
  oemMode: OemMode
  /** Whether the map's buildings rise from it, as set in the companion window (the host sends it). */
  mapBuildings: boolean
  /** Whether its roads rise to their real heights, as set there too. */
  mapRoads: boolean
  /** Performance profile (`auto`, `lite`, `quality`), persisted in WestPlay's settings. */
  performanceMode: PerformanceMode
  /** Effective low-spec / lite rendering state (true in `lite`, or in `auto` on integrated GPUs / sustained GPU contention). */
  liteMode: boolean
  /** Digital instrument cluster configuration synced with host & Companion. */
  clusterSettings: ClusterSettings
  /** The player's own tone curve (Settings › Equalizer), and whether it plays (Custom) or the speakers as tuned
   * (Recommended, flat): kept with WestPlay's settings, the host sends them. */
  equalizer: Equalizer
  equalizerCustom: boolean
  /** The screen's brightness (Settings › Appearance): the slider's place, 0 to 1, full at 1. The host scales the
   * light of everything on the screen by it (owner 2026-11-11: "real brightness. Not just a black overlay"). */
  brightness: number
  power: PowerState
  /**
   * The screen is handed back to the truck (its stock screen shows, with WestPlay's button to come back),
   * like CarPlay's car button. Not kept: WestPlay comes back with every power-up, like CarPlay reconnecting.
   * Never on WestPlay's tablet, which is no truck's screen: nothing would show there (owner 2026-11-11).
   */
  truckScreen: boolean
  navigate(action: NavigationAction): void
  moveHomeApp(app: AppId, toVisibleIndex: number): void
  stepHomeApp(app: AppId, delta: -1 | 1): void
  toggleHomeAppHidden(app: AppId): void
  setHomeDensity(density: HomeDensity): void
  setHomeShowLabels(showLabels: boolean): void
  resetHomeLayout(): void
  toggleSidebarPin(app: AppId): void
  moveSidebarPin(app: AppId, toIndex: number): void
  stepSidebarPin(app: AppId, delta: -1 | 1): void
  resetSidebarPinnedApps(): void
  setAppearanceMode(mode: AppearanceMode): void
  setWallpaper(id: string): void
  setDashboardWidget(widget: DashboardWidget, shown: boolean): void
  moveDashboardWidget(widget: DashboardWidget, toIndex: number): void
  stepDashboardWidget(widget: DashboardWidget, delta: -1 | 1): void
  setDashboardSide(side: DashboardWidgetSide): void
  setDashboardElevateAlerts(on: boolean): void
  resetDashboardLayout(): void
  setAlbumArt(shown: boolean): void
  setMapGrows(on: boolean): void
  setMapAutoZoom(on: boolean): void
  setMapZoomIntensity(intensity: MapZoomIntensity): void
  setMapJunctionZoom(on: boolean): void
  setMapUiSize(size: MapUiSize): void
  setHours24(on: boolean): void
  setTextSize(step: number): void
  /** One band of the curve, set in Settings › Equalizer (choosing Custom): played by every player, and kept with
   * WestPlay's settings. */
  setEqualizerBand(band: keyof Equalizer, db: number): void
  /** Custom (the curve plays) or Recommended (flat), the curve kept either way. */
  chooseEqualizer(custom: boolean): void
  /** The curve flat again. */
  resetEqualizer(): void
  setBrightness(level: number): void
  setOemMode(mode: OemMode): void
  /** The player's choice, in Settings: applied, and kept with WestPlay's settings. */
  chooseOemMode(mode: OemMode): void
  /** The player's performance mode choice (`auto`, `lite`, `quality`), synced to the host and Companion. */
  choosePerformanceMode(mode: PerformanceMode): void
  setClusterSettings(settings: ClusterSettings): void
  cycleClusterDesign(): void
  resetClusterTrip(target: 'a' | 'b' | 'all'): void
  powerEvent(event: PowerEvent): void
  setTruckScreen(shown: boolean): void
}

/** What survives a restart of the app: where you were and your choices, never the power state. */
type Persisted = Pick<
  CabinState,
  | 'navigation'
  | 'homeLayout'
  | 'sidebarPinnedApps'
  | 'appearanceMode'
  | 'wallpaperId'
  | 'dashboardWidgets'
  | 'dashboardLayout'
  | 'albumArt'
  | 'mapGrows'
  | 'mapAutoZoom'
  | 'mapZoomIntensity'
  | 'mapJunctionZoom'
  | 'mapUiSize'
  | 'hours24'
  | 'textSize'
  | 'brightness'
>

export const useCabin = create<CabinState>()(
  persist(
    (set) => ({
      navigation: INITIAL_NAVIGATION,
      homeLayout: DEFAULT_HOME_LAYOUT,
      sidebarPinnedApps: [...DEFAULT_PINNED_SIDEBAR_APPS],
      appearanceMode: 'auto',
      wallpaperId: DEFAULT_WALLPAPER_ID,
      dashboardWidgets: { ...ALL_DASHBOARD_WIDGETS },
      dashboardLayout: { ...DEFAULT_DASHBOARD_LAYOUT, order: [...DEFAULT_DASHBOARD_LAYOUT.order] },
      albumArt: true,
      mapGrows: true,
      mapAutoZoom: true,
      mapZoomIntensity: 'standard',
      mapJunctionZoom: true,
      mapUiSize: 'standard',
      hours24: true,
      textSize: DEFAULT_TEXT_SIZE,
      oemMode: 'auto',
      mapBuildings: true,
      mapRoads: true,
      performanceMode: 'auto',
      liteMode: false,
      clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS },
      equalizer: FLAT,
      equalizerCustom: false,
      brightness: 1,
      power: INITIAL_POWER,
      navigate: (action) => set((state) => ({ navigation: navigate(state.navigation, action) })),
      moveHomeApp: (app, toVisibleIndex) =>
        set((state) => ({ homeLayout: moveVisibleHomeApp(state.homeLayout, app, toVisibleIndex) })),
      stepHomeApp: (app, delta) => set((state) => ({ homeLayout: stepVisibleHomeApp(state.homeLayout, app, delta) })),
      toggleHomeAppHidden: (app) => set((state) => ({ homeLayout: toggleHomeAppHidden(state.homeLayout, app) })),
      setHomeDensity: (density) => set((state) => ({ homeLayout: { ...state.homeLayout, density } })),
      setHomeShowLabels: (showLabels) => set((state) => ({ homeLayout: { ...state.homeLayout, showLabels } })),
      resetHomeLayout: () => set({ homeLayout: DEFAULT_HOME_LAYOUT }),
      toggleSidebarPin: (app) =>
        set((state) => {
          if (!isReleasedApp(app)) return state
          const exists = state.sidebarPinnedApps.includes(app)
          if (exists) {
            return { sidebarPinnedApps: state.sidebarPinnedApps.filter((item) => item !== app) }
          }
          if (state.sidebarPinnedApps.length >= MAX_PINNED_SIDEBAR_APPS) return state
          return { sidebarPinnedApps: [...state.sidebarPinnedApps, app] }
        }),
      moveSidebarPin: (app, toIndex) =>
        set((state) => {
          const fromIndex = state.sidebarPinnedApps.indexOf(app)
          if (fromIndex === -1) return state
          const clamped = Math.max(0, Math.min(state.sidebarPinnedApps.length - 1, Math.round(toIndex)))
          if (fromIndex === clamped) return state
          const next = [...state.sidebarPinnedApps]
          next.splice(fromIndex, 1)
          next.splice(clamped, 0, app)
          return { sidebarPinnedApps: next }
        }),
      stepSidebarPin: (app, delta) =>
        set((state) => {
          const fromIndex = state.sidebarPinnedApps.indexOf(app)
          if (fromIndex === -1) return state
          const toIndex = Math.max(0, Math.min(state.sidebarPinnedApps.length - 1, fromIndex + delta))
          if (fromIndex === toIndex) return state
          const next = [...state.sidebarPinnedApps]
          next.splice(fromIndex, 1)
          next.splice(toIndex, 0, app)
          return { sidebarPinnedApps: next }
        }),
      resetSidebarPinnedApps: () => set({ sidebarPinnedApps: [...DEFAULT_PINNED_SIDEBAR_APPS] }),
      setAppearanceMode: (appearanceMode) => set({ appearanceMode }),
      setWallpaper: (id) => {
        set({ wallpaperId: id })
        // Kept with WestPlay's settings, where the companion's Customize sees it.
        if (isInHost()) postToHost({ type: 'wallpaper', id })
      },
      setDashboardWidget: (widget, shown) =>
        set((state) => ({ dashboardWidgets: { ...state.dashboardWidgets, [widget]: shown } })),
      moveDashboardWidget: (widget, toIndex) =>
        set((state) => ({ dashboardLayout: moveDashboardWidgetInLayout(state.dashboardLayout, widget, toIndex) })),
      stepDashboardWidget: (widget, delta) =>
        set((state) => ({ dashboardLayout: stepDashboardWidgetInLayout(state.dashboardLayout, widget, delta) })),
      setDashboardSide: (side) => set((state) => ({ dashboardLayout: { ...state.dashboardLayout, side } })),
      setDashboardElevateAlerts: (elevateAlerts) =>
        set((state) => ({ dashboardLayout: { ...state.dashboardLayout, elevateAlerts } })),
      resetDashboardLayout: () =>
        set({
          dashboardWidgets: { ...ALL_DASHBOARD_WIDGETS },
          dashboardLayout: { ...DEFAULT_DASHBOARD_LAYOUT, order: [...DEFAULT_DASHBOARD_LAYOUT.order] },
        }),
      setAlbumArt: (albumArt) => set({ albumArt }),
      setMapGrows: (mapGrows) => set({ mapGrows }),
      setMapAutoZoom: (mapAutoZoom) => set({ mapAutoZoom }),
      setMapZoomIntensity: (mapZoomIntensity) => set({ mapZoomIntensity }),
      setMapJunctionZoom: (mapJunctionZoom) => set({ mapJunctionZoom }),
      setMapUiSize: (mapUiSize) => set({ mapUiSize }),
      setHours24: (hours24) => set({ hours24 }),
      setTextSize: (step) => set({ textSize: toTextSize(step) }),
      setEqualizerBand: (band, db) => {
        const equalizer = toEqualizer({ ...useCabin.getState().equalizer, [band]: db })
        set({ equalizer, equalizerCustom: true })
        if (isInHost()) postToHost({ type: 'equalizer', custom: true, ...equalizer })
      },
      chooseEqualizer: (custom) => {
        set({ equalizerCustom: custom })
        if (isInHost()) postToHost({ type: 'equalizer', custom, ...useCabin.getState().equalizer })
      },
      resetEqualizer: () => {
        set({ equalizer: FLAT })
        if (isInHost()) postToHost({ type: 'equalizer', custom: useCabin.getState().equalizerCustom, ...FLAT })
      },
      setBrightness: (level) => set({ brightness: Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 1 }),
      setOemMode: (oemMode) => set({ oemMode }),
      chooseOemMode: (oemMode) => {
        set({ oemMode })
        if (isInHost()) postToHost({ type: 'truckStrip', strip: oemMode })
      },
      choosePerformanceMode: (performanceMode) => {
        set((state) => ({
          performanceMode,
          liteMode: performanceMode === 'lite' ? true : performanceMode === 'quality' ? false : state.liteMode,
        }))
        if (isInHost()) postToHost({ type: 'performance', mode: performanceMode })
      },
      setClusterSettings: (clusterSettings) => {
        set({ clusterSettings })
        if (isInHost()) postToHost({ type: 'clusterSettings', settings: clusterSettings })
      },
      cycleClusterDesign: () => {
        set((state) => {
          const list = state.clusterSettings.enabledDesigns
          const active = state.clusterSettings.activeDesign
          const idx = list.indexOf(active)
          const next = list.length > 0 ? list[(idx + 1) % list.length] : active
          return { clusterSettings: { ...state.clusterSettings, activeDesign: next } }
        })
        if (isInHost()) postToHost({ type: 'clusterCycle' })
      },
      resetClusterTrip: (target) => {
        if (isInHost()) postToHost({ type: 'clusterTripReset', target })
      },
      powerEvent: (event) =>
        set((state) => {
          const next = power(state.power, event)
          return { power: next, truckScreen: next.phase === 'off' ? false : state.truckScreen }
        }),
      truckScreen: false,
      setTruckScreen: (truckScreen) =>
        set({ truckScreen: truckScreen && useLive.getState().screenLayout !== 'tablet' }),
    }),
    {
      // The onboarding's demo keeps its own: it never changes the player's.
      name: IS_DEMO ? 'westplay.cabin.demo' : 'westplay.cabin',
      // 2: Text Size's steps moved larger (2026-10-24): a step kept from before means another size now, so each
      // player starts on the new default. 3: two smaller steps added below them (the same day): a step kept is the
      // same size two steps further on.
      version: 3,
      migrate: (stored, version) => {
        const kept = (stored ?? {}) as Partial<Persisted>
        if (version < 2) return { ...kept, textSize: DEFAULT_TEXT_SIZE }
        if (version < 3 && typeof kept.textSize === 'number') {
          return { ...kept, textSize: kept.textSize + STEPS_ADDED_BELOW }
        }
        return kept
      },
      storage: createJSONStorage(() => localStorage),
      partialize: (state): Persisted => ({
        navigation: state.navigation,
        homeLayout: state.homeLayout,
        sidebarPinnedApps: state.sidebarPinnedApps,
        appearanceMode: state.appearanceMode,
        wallpaperId: state.wallpaperId,
        dashboardWidgets: state.dashboardWidgets,
        dashboardLayout: state.dashboardLayout,
        albumArt: state.albumArt,
        mapGrows: state.mapGrows,
        mapAutoZoom: state.mapAutoZoom,
        mapZoomIntensity: state.mapZoomIntensity,
        mapJunctionZoom: state.mapJunctionZoom,
        mapUiSize: state.mapUiSize,
        hours24: state.hours24,
        textSize: state.textSize,
        brightness: state.brightness,
      }),
      // Stored data comes from an earlier version of WestPlay (or was edited): keep only what is valid.
      merge: (stored, current) => ({ ...current, ...sanitize(stored as Partial<Persisted> | undefined) }),
    },
  ),
)

function sanitize(stored: Partial<Persisted> | undefined): Partial<Persisted> {
  if (!stored) return {}
  const result: Partial<Persisted> = {}
  if (stored.navigation && isRoute(stored.navigation.route) && Array.isArray(stored.navigation.recents)) {
    const { route, recents, base } = stored.navigation
    const cleanRecents = uniqueReleasedApps(recents, RECENTS_LIMIT)
    result.navigation = {
      route,
      recents: cleanRecents.length > 0 ? cleanRecents : [...INITIAL_NAVIGATION.recents],
      // Saved before WestPlay remembered it: the screen shown, or the Dashboard (where it starts).
      base: base === 'home' || base === 'dashboard' ? base : route.kind === 'home' ? 'home' : 'dashboard',
    }
  }
  if (stored.homeLayout !== undefined) {
    result.homeLayout = normalizeHomeLayout(stored.homeLayout)
  }
  const pinnedSidebar = sanitizePinnedSidebarApps(stored.sidebarPinnedApps)
  if (pinnedSidebar !== undefined) {
    result.sidebarPinnedApps = pinnedSidebar
  }
  if (stored.appearanceMode === 'auto' || stored.appearanceMode === 'dark' || stored.appearanceMode === 'light') {
    result.appearanceMode = stored.appearanceMode
  }
  // Any id: one of the player's wallpapers is only known once the host lists them (one gone shows the default).
  if (typeof stored.wallpaperId === 'string') result.wallpaperId = stored.wallpaperId
  if (typeof stored.dashboardWidgets === 'object' && stored.dashboardWidgets !== null) {
    result.dashboardWidgets = normalizeDashboardWidgets(stored.dashboardWidgets)
  }
  if (stored.dashboardLayout !== undefined) {
    result.dashboardLayout = normalizeDashboardLayout(stored.dashboardLayout)
  }
  if (typeof stored.albumArt === 'boolean') result.albumArt = stored.albumArt
  if (typeof stored.mapGrows === 'boolean') result.mapGrows = stored.mapGrows
  if (typeof stored.mapAutoZoom === 'boolean') result.mapAutoZoom = stored.mapAutoZoom
  if (isMapZoomIntensity(stored.mapZoomIntensity)) result.mapZoomIntensity = stored.mapZoomIntensity
  if (typeof stored.mapJunctionZoom === 'boolean') result.mapJunctionZoom = stored.mapJunctionZoom
  if (isMapUiSize(stored.mapUiSize)) result.mapUiSize = stored.mapUiSize
  if (typeof stored.hours24 === 'boolean') result.hours24 = stored.hours24
  if (stored.textSize !== undefined) result.textSize = toTextSize(stored.textSize)
  if (typeof stored.brightness === 'number' && Number.isFinite(stored.brightness)) {
    result.brightness = Math.max(0, Math.min(1, stored.brightness))
  }
  return result
}

function isRoute(route: unknown): route is Route {
  if (typeof route !== 'object' || route === null) return false
  const { kind, app } = route as { kind?: unknown; app?: unknown }
  return kind === 'home' || kind === 'dashboard' || (kind === 'app' && isReleasedApp(app))
}

/** Live data from the game. */
export interface LiveState {
  mapPreparation: { state: string; cached: boolean } | null
  telemetry: Telemetry | null
  truck: TruckInfo | null
  truckEngine: EngineProfile | null
  /** The player's job (`null`: none). */
  job: JobInfo | null
  /** The kind of screen the game draws WestPlay on; `null` until it has drawn one. */
  screenLayout: ScreenLayoutId | null
  /** The cities whose garages the player owns, and their headquarters' (none until the host has read their
   * save). */
  ownedGarages: string[]
  headquarters: string | null
  /** Company financial status, garage details, hired AI drivers, and used-truck market listings from the latest save. */
  company: CompanySnapshot | null
  /** Priced, localized Freight Market / Quick Jobs snapshot parsed from the latest save and game definitions. */
  jobMarket: JobMarketSnapshot | null
  /** Wall-clock epoch ms when `jobMarket` was last received by the cabin UI. */
  jobMarketReceivedAt: number | null
  /** The player plays on a map by HVT, which WestPlay doesn't allow: the game's language to say so in.
   * `null`: not (or not known yet). */
  hvtMap: { language: string | null } | null
  /** The game's language (its `g_lang_init`, e.g. `tr_tr`; `null` until the host has read it). */
  gameLanguage: string | null
  /** The language the player chose in the companion, over the game's (a game code); `null`: the game's. */
  chosenLanguage: string | null
  /** The player's profile has the game's time zones on (its `g_time_zones`): the clock is the time where
   * the truck is (state/timeZone.ts). */
  timeZones: boolean
  /** The player's profile is in miles and mph (its `g_mph`, Options › Regional settings): every speed and
   * distance shown in them; else kilometres and km/h. */
  mph: boolean
  /** How far the clock where the truck is runs from the game's time, minutes: its country's time zone with
   * the profile's time zones on, else 0 (state/timeZone.ts). Every clock shown adds it (`cabClock`). */
  clockShift: number
  /** The route the game's GPS plans (`null`: none): its map nodes, each one's distance left to the
   * destination (as the game counts distances), the ways through its junctions and the turns there (by the
   * node each starts at, once the host has found them), how far right of its way it runs at its nodes on
   * roads (on the carriageway it drives on), and the node ahead of the truck along it. */
  route: {
    id: number
    nodes: RouteNode[]
    distances: number[]
    /** How high each node is in the game, metres. */
    heights: number[]
    paths: ReadonlyMap<number, Point[]>
    laneHints?: LaneHint[]
    speedLimits?: SpeedLimitChange[]
    maneuvers: Maneuver[]
    shifts: ReadonlyMap<number, number>
  } | null
  routeNext: number
  /** The player's stops along the route: their map nodes' indices in it, in route order. */
  routeStops: readonly number[]
  /** The navigator's ordered targets (intermediate stops and trailing destination, with job lock flag). */
  routeTargets: readonly RouteTargetInfo[]
  /** The routes offered for the `routes` request `id` that the host has read so far, drawn as the game's route is, by
   * their place among them. */
  offeredLines: { id: number; lines: (Point[] | undefined)[] } | null
  /** The game's weather (`null`: not known). */
  weather: GameWeather | null
  /** Whether the game's window shows, in front or not (no game: as if it did). */
  gameShown: boolean
  /** The game's menu gone while it's still paused (the music comes back then, not 1.5 s later). */
  menuGone: boolean
  /** The keybind last pressed in the game, and how many so far (each press a new one). */
  keybind: { action: KeybindAction; count: number } | null
  /** Which game is currently running (`null`: stopped or not yet reported). */
  game: 'ets2' | 'ats' | null
  /** Whether the game runs under TruckersMP. */
  truckersmp: boolean
  /** Which game it runs (`null`: not known): only that game's servers are the player's. */
  truckersmpGame: 'ets2' | 'ats' | null
  /** Under TruckersMP, the players around the player from its SDK, as the host last said (`null`: none). */
  nearby: Nearby | null
  /** Traffic light semaphores around the truck: coordinates, heading, state, countdown. */
  semaphores: readonly SemaphoreInfo[]
  /** The music's spectrum as the host last said it (Settings › Equalizer's, `HostMessage` `spectrum`). */
  spectrum: readonly number[]
  /** The host draws the screen's cursor (`cursor` message): the page draws none of its own then. */
  cursorByHost: boolean
  /** Live digital instrument cluster status reported by the host. */
  clusterStatus: ClusterStatus | null
}

/** TruckersMP's players around the player, from its SDK: its game server's id, the player's own number on it,
 * the others (number, world x and z, heading in turns), and when it came (page clock, ms). */
export interface Nearby {
  server: number
  local: number
  players: [id: number, x: number, z: number, heading: number][]
  at: number
}

export const useLive = create<LiveState>()(() => ({
  telemetry: null,
  truck: previewTruck(),
  truckEngine: null,
  job: null,
  screenLayout: previewLayout(),
  ownedGarages: [],
  headquarters: null,
  company: null,
  jobMarket: null,
  jobMarketReceivedAt: null,
  hvtMap: null,
  gameLanguage: previewLanguage(),
  chosenLanguage: null,
  mapPreparation: null,
  timeZones: false,
  mph: false,
  clockShift: 0,
  route: null,
  routeNext: 0,
  routeStops: [],
  routeTargets: [],
  offeredLines: null,
  weather: null,
  gameShown: true,
  menuGone: false,
  keybind: null,
  game: previewGame(),
  truckersmp: false,
  truckersmpGame: null,
  nearby: null,
  semaphores: [],
  spectrum: [],
  cursorByHost: false,
  clusterStatus: null,
}))

/** Plain browser previews have no game to report the screen: `?layout=scania-2025` stands in for it. */
/** In a browser, `?truck=scania.s_2016` drives that truck (its screen profile). */
function previewTruck(): TruckInfo | null {
  if (isInHost() || typeof location === 'undefined') return null
  const model = new URLSearchParams(location.search).get('truck')
  if (!model) return null
  const brandId = model.split('.')[0]
  return { brandId, brand: brandId, id: `vehicle.${model}`, name: model }
}

function previewLayout(): ScreenLayoutId | null {
  if (isInHost() || typeof location === 'undefined') return null
  const layout = new URLSearchParams(location.search).get('layout')
  return isScreenLayoutId(layout) ? layout : null
}

/** In a browser preview, `?lang=zh_cn` selects the cabin language. */
function previewLanguage(): string | null {
  if (isInHost() || typeof location === 'undefined') return null
  return new URLSearchParams(location.search).get('lang')
}

/** In a browser preview, `?game=ats` or `?game=ets2` selects the active game (e.g. speed limit sign region). */
function previewGame(): 'ets2' | 'ats' | null {
  if (isInHost() || typeof location === 'undefined') return null
  const game = new URLSearchParams(location.search).get('game')
  return game === 'ats' || game === 'ets2' ? game : null
}

/**
 * Feeds host messages into the stores, and tells the host whether WestPlay is open on the truck's screen
 * (as the page connects, and whenever it opens or closes). Returns the unsubscribe function; call once at
 * startup. The power sequence follows the truck's electrics (and only changes when they change).
 */
export function connectHost(now: () => number = () => performance.now()): () => void {
  const stopMessages = subscribeHostMessages(receiveHostMessage(now))
  const report = () => postToHost({ type: 'westplay', open: !useCabin.getState().truckScreen })
  report()
  const lastForeground = new Map<(typeof MEDIA_APPS)[number], boolean>()
  const reportMedia = () => {
    const state = useCabin.getState()
    const route = state.navigation.route
    const active =
      !state.truckScreen && (!state.power.observed || state.power.phase === 'on') && route.kind === 'app'
        ? route.app
        : null
    const normalized = active === 'radio' ? 'ximalaya' : active
    for (const app of MEDIA_APPS) {
      const foreground = normalized === (app === 'appleMusic' ? 'music' : app)
      if (lastForeground.get(app) === foreground) continue
      lastForeground.set(app, foreground)
      postToHost({
        type: 'mediaActivity',
        app,
        foreground,
      })
    }
  }
  reportMedia()
  const reportBrightness = () => postToHost({ type: 'brightness', level: useCabin.getState().brightness })
  reportBrightness()
  const stopReports = useCabin.subscribe((state, previous) => {
    if (state.truckScreen !== previous.truckScreen) report()
    if (state.brightness !== previous.brightness) reportBrightness()
    if (
      state.navigation.route !== previous.navigation.route ||
      state.truckScreen !== previous.truckScreen ||
      state.power !== previous.power
    )
      reportMedia()
  })
  // The field selected, for the player's own keyboard to type into (the host passes it to the game plugin).
  const reportSelection = () => postToHost({ type: 'typing', selection: useKeyboard.getState().selection })
  reportSelection()
  const stopSelections = useKeyboard.subscribe((state, previous) => {
    if (state.selection !== previous.selection) reportSelection()
  })
  return () => {
    stopMessages()
    stopReports()
    stopSelections()
  }
}

function simStrings() {
  const live = useLive.getState()
  return stringsFor(languageOf(live.chosenLanguage ?? live.gameLanguage))
}

function simOptions(): SuppressOptions {
  const cabin = useCabin.getState()
  const sim = useSimulation.getState()
  const viewingMessages =
    !cabin.truckScreen && cabin.navigation.route.kind === 'app' && cabin.navigation.route.app === 'messages'
  return { viewingThread: viewingMessages ? sim.activeThread : null }
}

function receiveHostMessage(now: () => number): (message: HostMessage) => void {
  let lastSimEvalAt = -Infinity
  let lastSimJobRef: JobInfo | null = null
  return (message) => {
    switch (message.type) {
      case 'mediaResource':
        if (!message.resident) releaseMedia(message.app)
        break
      case 'telemetry': {
        const previous = useLive.getState().telemetry
        useLive.setState({ telemetry: message.data })
        const electricsChanged = previous?.electricEnabled !== message.data.electricEnabled
        if (electricsChanged) {
          // The tablet isn't the truck's screen: no brand as it starts.
          const truckScreen = useLive.getState().screenLayout !== 'tablet'
          useCabin
            .getState()
            .powerEvent({ type: 'electrics', on: message.data.electricEnabled, at: now(), truckScreen })
        }
        const live = useLive.getState()
        const t = now()
        const stateEdge =
          !previous ||
          electricsChanged ||
          previous.engineEnabled !== message.data.engineEnabled ||
          previous.paused !== message.data.paused ||
          previous.brakeAirPressureWarning !== message.data.brakeAirPressureWarning ||
          previous.brakeAirPressureEmergency !== message.data.brakeAirPressureEmergency ||
          previous.oilPressureWarning !== message.data.oilPressureWarning ||
          previous.waterTemperatureWarning !== message.data.waterTemperatureWarning ||
          previous.batteryVoltageWarning !== message.data.batteryVoltageWarning ||
          previous.adblueWarning !== message.data.adblueWarning ||
          previous.cargoDamage !== message.data.cargoDamage ||
          live.job !== lastSimJobRef
        if (stateEdge || t - lastSimEvalAt >= 500) {
          lastSimEvalAt = t
          lastSimJobRef = live.job
          const strings = simStrings()
          useSimulation
            .getState()
            .ingestTelemetry(message.data, live.job, live.clockShift, live.mph, strings, simOptions())
          usePhone
            .getState()
            .evaluateIncomingCalls(
              message.data,
              live.job,
              live.truck,
              live.clockShift,
              live.mph,
              useSimulation.getState().dnd,
              strings,
            )
        }
        break
      }
      case 'truck': {
        const nextTruck = hasTruck(message.data) ? message.data : null
        const prevEngine = useLive.getState().truckEngine
        const keepEngine = nextTruck && prevEngine && prevEngine.vehicleId === nextTruck.id ? prevEngine : null
        useLive.setState({ truck: nextTruck, truckEngine: keepEngine })
        break
      }
      case 'truckEngine':
        useLive.setState({ truckEngine: message.data })
        break
      case 'job': {
        useLive.setState({ job: message.data.active ? message.data : null })
        const live = useLive.getState()
        const strings = simStrings()
        const clockStyle = clockStyleFor(useCabin.getState().hours24, strings)
        useSimulation
          .getState()
          .ingestJob(message.data, live.telemetry, live.clockShift, clockStyle, strings, simOptions())
        break
      }
      case 'gameplayEvent': {
        const live = useLive.getState()
        useSimulation
          .getState()
          .ingestGameplayEvent(
            message.data,
            live.job,
            live.telemetry,
            live.clockShift,
            live.mph,
            simStrings(),
            simOptions(),
          )
        break
      }
      case 'garages':
        useLive.setState({ ownedGarages: message.owned, headquarters: message.headquarters })
        break
      case 'company': {
        useLive.setState({ company: message.data })
        const live = useLive.getState()
        useSimulation
          .getState()
          .ingestCompany(message.data, live.telemetry, live.clockShift, live.mph, simStrings(), simOptions())
        break
      }
      case 'jobMarket':
        useLive.setState({ jobMarket: message.data, jobMarketReceivedAt: Date.now() })
        break
      case 'gameActionAnswer':
        receiveGameActionAnswer(message.id, message.answer)
        break
      case 'routeAnswer':
        receiveRouteAnswer(message.id, message.answer)
        break
      case 'routes':
        receiveRoutes(message.id, message.routes)
        break
      case 'offeredWays': {
        const known = useLive.getState().offeredLines
        const lines = known?.id === message.id ? [...known.lines] : []
        const nodes = message.nodes.map(([x, z, fx, fz]): RouteNode => ({ position: [x, z], forward: [fx, fz] }))
        lines[message.index] = restLine(routeSpans(nodes, new Map(message.paths), new Map(message.shifts)), -1)
        useLive.setState({ offeredLines: { id: message.id, lines } })
        break
      }
      case 'followed':
        receiveFollowed(message.id, message.follows, message.answer)
        break
      case 'detours':
        receiveDetours(message.id, message.seconds)
        break
      case 'routePreview':
        receiveRoutePreview(message.id, {
          line: message.line,
          length: message.length,
          seconds: message.seconds,
          gameLength: message.gameLength,
          gameSeconds: message.gameSeconds,
        })
        break
      case 'roadDistances':
        receiveRoadDistances(message.id, message.distances)
        break
      case 'typed':
        for (const event of message.events) useKeyboard.getState().typed(event)
        break
      case 'typingState':
        useKeyboard.setState({ physical: message.state })
        break
      case 'mapBlock':
        useLive.setState({
          hvtMap: message.hvt ? { language: message.language } : null,
          gameLanguage: message.language,
        })
        break
      case 'timeZones':
        useLive.setState({ timeZones: message.on })
        break
      case 'units':
        if (message.mph !== null) useLive.setState({ mph: message.mph })
        break
      case 'route':
        useLive.setState({
          route:
            message.id === null || message.nodes === null
              ? null
              : {
                  id: message.id,
                  nodes: message.nodes.map(([x, z, fx, fz]) => ({ position: [x, z], forward: [fx, fz] })),
                  distances: message.nodes.map((node) => node[4]),
                  heights: message.nodes.map((node) => node[5]),
                  paths: new Map(),
                  maneuvers: [],
                  laneHints: [],
                  speedLimits: [],
                  shifts: new Map(),
                },
          routeNext: 0,
          routeStops: [],
          routeTargets: [],
        })
        break
      case 'routeStops':
        if (useLive.getState().route?.id === message.id) {
          useLive.setState({ routeStops: message.stops, routeTargets: message.targets ?? [] })
        }
        break
      case 'routePaths': {
        const route = useLive.getState().route
        if (route?.id !== message.id) break
        const maneuvers = message.maneuvers.map(([node, turn, angle, exit]) => ({
          node,
          turn: turn as TurnKind,
          angle,
          exit,
        }))
        const shifts = new Map(message.shifts ?? [])
        useLive.setState({
          route: {
            ...route,
            paths: new Map(message.paths),
            maneuvers,
            shifts,
            laneHints: validLaneHints(message.laneHints, route.nodes.length),
            speedLimits: validSpeedLimits(message.speedLimits, route.nodes.length),
          },
        })
        break
      }
      case 'routeNext':
        useLive.setState({ routeNext: message.next })
        break
      case 'weather': {
        useLive.setState({ weather: message.weather })
        const live = useLive.getState()
        useSimulation
          .getState()
          .ingestWeather(message.weather, live.telemetry, live.clockShift, simStrings(), simOptions())
        break
      }
      case 'screen':
        // A layout this UI doesn't know yet (newer plugin) is treated like a screen without a profile.
        useLive.setState({ screenLayout: isScreenLayoutId(message.layout) ? message.layout : null })
        break
      case 'settings': {
        const cabin = useCabin.getState()
        cabin.setOemMode(message.truckStrip === 'off' ? 'off' : 'auto')
        if (message.wallpaper) useCabin.setState({ wallpaperId: message.wallpaper })
        // Chosen here before WestPlay kept it with its settings: kept now.
        else if (cabin.wallpaperId !== DEFAULT_WALLPAPER_ID) postToHost({ type: 'wallpaper', id: cabin.wallpaperId })
        useCabin.setState({
          equalizer: toEqualizer(message.equalizer),
          equalizerCustom: message.equalizerCustom === true,
          mapBuildings: message.buildings !== false,
          mapRoads: message.roads !== false,
          ...(isPerformanceMode(message.performance) ? { performanceMode: message.performance } : {}),
          ...(typeof message.lite === 'boolean'
            ? { liteMode: message.lite }
            : isPerformanceMode(message.performance)
              ? { liteMode: message.performance === 'lite' }
              : {}),
          ...(message.cluster ? { clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, ...message.cluster } } : {}),
        })
        useLive.setState({ chosenLanguage: typeof message.language === 'string' ? message.language : null })
        setIcons({
          iconSet: message.iconSet ?? null,
          iconStyle: isIconStyle(message.iconStyle) ? message.iconStyle : 'auto',
        })
        break
      }
      case 'spectrum':
        useLive.setState({ spectrum: message.bars })
        break
      case 'cursor':
        useLive.setState({ cursorByHost: message.host })
        break
      case 'clusterStatus':
        useLive.setState({
          clusterStatus: {
            drawing: message.drawing,
            active: message.active,
            fps: message.fps,
            supported: message.supported,
            activeDesign: message.activeDesign,
            vehicle: message.vehicle,
          },
        })
        break
      case 'customize':
        useLooks.setState({ custom: { wallpapers: message.wallpapers, iconSets: message.iconSets } })
        break
      case 'westplay':
        useCabin.getState().setTruckScreen(!message.open)
        break
      case 'youtube':
        receiveState(message.state)
        break
      case 'gameShown':
        useLive.setState({ gameShown: message.shown })
        break
      case 'menuGone':
        useLive.setState({ menuGone: message.gone })
        break
      case 'keybind':
        useLive.setState((live) => ({ keybind: { action: message.action, count: (live.keybind?.count ?? 0) + 1 } }))
        break
      case 'truckersmp': {
        useLive.setState({
          truckersmp: message.on,
          truckersmpGame: message.game ?? null,
          ...(message.on ? {} : { nearby: null }),
        })
        const live = useLive.getState()
        useSimulation
          .getState()
          .ingestTruckersMp(
            message.on,
            live.nearby?.players.length ?? 0,
            live.telemetry,
            live.clockShift,
            simStrings(),
            simOptions(),
          )
        break
      }
      case 'nearby': {
        useLive.setState({
          nearby:
            message.server === null || message.local === null
              ? null
              : { server: message.server, local: message.local, players: message.players, at: now() },
        })
        const live = useLive.getState()
        if (live.truckersmp) {
          useSimulation
            .getState()
            .ingestTruckersMp(true, message.players.length, live.telemetry, live.clockShift, simStrings(), simOptions())
        }
        break
      }
      case 'semaphores':
        useLive.setState({ semaphores: message.data })
        break
      case 'game':
        // The game closed: the screen goes off as with the truck's electrics (the kept apps go with it), and
        // the next game's first telemetry powers it on afresh.
        if (!message.running) {
          useLive.setState({ telemetry: null, semaphores: [], game: null })
          useCabin.getState().powerEvent({ type: 'electrics', on: false, at: now() })
          resetSimulationTracker()
          resetPhoneTracker()
        } else if (message.game !== undefined) {
          useLive.setState({ game: message.game })
        }
        break
      case 'youtubeAccount':
        useYouTube.setState({ account: { signedIn: message.signedIn, avatar: message.avatar } })
        break
      case 'youtubeSignIn':
        useYouTube.setState({ signingIn: message.open })
        break
      case 'mapPreparation':
        useLive.setState({ mapPreparation: { state: message.state.state, cached: message.cached } })
        break
      case 'map':
        receiveMapFolder(message.folder, message.built)
        break
      case 'bilibili':
        receiveBilibiliState(
          message.signedIn,
          message.playing,
          message.signingIn,
          message.name,
          message.avatar,
          message.mid,
        )
        break
      case 'bilibiliAnswer': {
        const { type: _, id, ...answer } = message
        receiveBilibiliAnswer(id, answer)
        break
      }
      case 'bilibiliPlayback':
        receiveBilibiliPlayback(message.playback)
        break
      case 'ximalaya':
        receiveXimalayaState(message.signedIn, message.playing, message.signingIn)
        break
      case 'ximalayaAnswer': {
        const { type: _, id, ...answer } = message
        receiveXimalayaAnswer(id, answer)
        break
      }
      case 'ximalayaPlayback':
        receiveXimalayaPlayback(message.playback)
        break
      case 'douyin':
        receiveDouyinState(message.signedIn, message.playing, message.signingIn, message.nickname, message.avatar)
        break
      case 'douyinAnswer':
        receiveDouyinAnswer(message.id, message.failed, message.error, message.videos, message.channel)
        break
      case 'douyinPlayback':
        receiveDouyinPlayback(message.playback)
        break
      case 'hongguo':
        receiveHongguoState(message.signedIn, message.playing, message.signingIn)
        break
      case 'hongguoAnswer': {
        const { type: _, id, ...answer } = message
        receiveHongguoAnswer(id, answer)
        break
      }
      case 'hongguoPlayback':
        receiveHongguoPlayback(message.playback)
        break
      case 'netease':
        receiveNeteaseState(
          message.signedIn,
          message.playing,
          message.signingIn,
          message.nickname,
          message.avatarUrl,
          message.vipType,
        )
        break
      case 'neteaseAnswer':
        receiveNeteaseAnswer(
          message.id,
          message.failed,
          message.error,
          message.songs,
          message.playlists,
          message.lyric,
          message.radios,
          message.artists,
        )
        break
      case 'neteasePlayback':
        receiveNeteasePlayback(message.playback)
        break
      case 'qqmusic':
        receiveQqmusicState(
          message.signedIn,
          message.playing,
          message.signingIn,
          message.nickname,
          message.avatarUrl,
          message.vipType,
        )
        break
      case 'qqmusicAnswer':
        receiveQqmusicAnswer(
          message.id,
          message.failed,
          message.error,
          message.songs,
          message.playlists,
          message.lyric,
          message.radios,
          message.artists,
        )
        break
      case 'qqmusicPlayback':
        receiveQqmusicPlayback(message.playback)
        break
      case 'appleMusic':
        useAppleMusic.setState({
          signedIn: message.signedIn,
          playing: message.playing,
          signingIn: message.signingIn,
          avatar: message.avatar,
        })
        break
      case 'appleMusicAnswer':
        receiveAppleMusicAnswer(message)
        break
      case 'appleMusicPlayback':
        receiveAppleMusicPlayback(message.playback)
        break
      case 'musicFolder':
        receiveFolder(message.folder, message.songs, message.videosFolder ?? null, message.videos ?? [])
        break
      case 'playerPlayback':
        receivePlayerPlayback(message.playback)
        break
      case 'safariTab':
        receiveSafariTab(message.tab, message.state)
        break
      case 'safariOpened':
        receiveSafariOpened(message.tab, message.opener)
        break
      case 'safariClosed':
        receiveSafariClosed(message.tab)
        break
      case 'safariLetGo':
        receiveSafariLetGo(message.tab)
        break
      case 'safariDialog':
        receiveSafariDialog(message.tab, message.dialog)
        break
      case 'safariPicture':
        receiveSafariPicture(message.tab, message.version)
        break
      case 'safariNoDownload':
        receiveSafariNoDownload()
        break
      case 'safariPlaying':
        receiveSafariPlaying(message.playing)
        break
      case 'youtubeAnswer': {
        const { type: _, id, ...answer } = message
        receiveAnswer(id, answer)
        break
      }
    }
  }
}

let latestNavigation = 0

/**
 * Navigates the way a player does, animated: an app grows out of the icon that opened it (`origin`) and
 * shrinks back into its Home or sidebar icon when it closes; Home and the Dashboard trade places
 * (state/launch.ts).
 *
 * Like a touchscreen, every press counts and the last one is what you see: a press during an animation
 * finishes it, presses overtaken by a later one apply at once, and the last one animates.
 */
export function go(action: NavigationAction, origin: LaunchOrigin | null = null): void {
  const id = ++latestNavigation
  afterRunningTransition(() => {
    const cabin = useCabin.getState()
    const before = cabin.navigation.route
    const after = navigate(cabin.navigation, action).route
    // Overtaken by a later press, nothing to change, or Home and the Dashboard trading places (animated live
    // by CabinApp's `Screens`): no View Transition.
    const betweenBases = before.kind !== 'app' && after.kind !== 'app'
    if (id !== latestNavigation || routeKey(after) === routeKey(before) || betweenBases) {
      cabin.navigate(action)
      return
    }
    animateNavigation(launchFor(before, after, origin), () => useCabin.getState().navigate(action))
  })
}
