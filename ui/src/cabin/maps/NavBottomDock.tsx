import { useEffect, useRef, useState } from 'react'
import { formatTripDistance } from '../../shared/format'
import { useSettings } from '../apps/settings/settings'
import { SearchGlyph } from '../keyboard/glyphs'
import type { AppearanceMode } from '../state/appearance'
import { go, useCabin, useLive } from '../state/store'
import { type Strings, useText } from '../state/text'
import { MAP_UI_SIZES, MAP_ZOOM_INTENSITIES, type MapCameraMode, type MapUiSize, type MapZoomIntensity } from './camera'
import { cycleCameraMode, overviewLiveRoute, recentreLiveMap, resetCameraView, useMapBrowsing } from './liveMap'
import { useMapScale } from './mapData'
import { nameOf, usePlaces } from './places'
import { addNearestStop, type QuickStopCategory } from './quickStop'

const QUICK_CATEGORIES: readonly QuickStopCategory[] = ['fuel', 'rest', 'service']
const APPEARANCE_MODES: readonly AppearanceMode[] = ['auto', 'dark', 'light']

export type DockPopover = 'stops' | 'settings' | null

export interface NavBottomDockViewProps {
  hasRoute: boolean
  overview: boolean
  overviewLocked: boolean
  stopCount?: number
  cameraMode: MapCameraMode
  expanded: boolean
  popover: DockPopover
  busyStop: QuickStopCategory | null
  mapAutoZoom: boolean
  mapJunctionZoom: boolean
  mapZoomIntensity: MapZoomIntensity
  mapUiSize?: MapUiSize
  appearanceMode: AppearanceMode
  text: Strings
  onOverview?: () => void
  onResumeNav?: () => void
  onOpenSearch?: () => void
  onToggleExpand?: (next: boolean) => void
  onTogglePopover?: (target: Exclude<DockPopover, null>) => void
  onCycleCameraMode?: () => void
  onResetView?: () => void
  onQuickStop?: (category: QuickStopCategory) => void
  onSetMapAutoZoom?: (on: boolean) => void
  onSetMapJunctionZoom?: (on: boolean) => void
  onSetMapZoomIntensity?: (intensity: MapZoomIntensity) => void
  onSetMapUiSize?: (size: MapUiSize) => void
  onSetAppearanceMode?: (mode: AppearanceMode) => void
  onOpenAllSettings?: () => void
}

/**
 * Pure presentation for the bottom-left collapsible floating action dock:
 * - Active navigation: standalone [Overview] tile + collapsible pill ([Along | More] <->
 *   [Along | 3D/2D Head/North | Pit Stops | Reset | Settings | <]) with anchored sub-popovers.
 * - Route overview: active [Overview (timed/locked)] tile + [Resume] button.
 * - Free-driving cruise: [Where to?] search button + quick [Fuel | Rest | Service | View | Settings] pill.
 */
export function NavBottomDockView({
  hasRoute,
  overview,
  overviewLocked,
  stopCount = 0,
  cameraMode,
  expanded,
  popover,
  busyStop,
  mapAutoZoom,
  mapJunctionZoom,
  mapZoomIntensity,
  mapUiSize = 'standard',
  appearanceMode,
  text,
  onOverview,
  onResumeNav,
  onOpenSearch,
  onToggleExpand,
  onTogglePopover,
  onCycleCameraMode,
  onResetView,
  onQuickStop,
  onSetMapAutoZoom,
  onSetMapJunctionZoom,
  onSetMapZoomIntensity,
  onSetMapUiSize,
  onSetAppearanceMode,
  onOpenAllSettings,
}: NavBottomDockViewProps) {
  const focusgroupAttrs = { focusgroup: 'toolbar wrap' } as Record<string, string>
  const toolbarRef = useRef<HTMLDivElement>(null)

  // Progressive roving-tabindex fallback when native CSS/HTML `focusgroup` is unsupported.
  useEffect(() => {
    const bar = toolbarRef.current
    if (!bar || typeof HTMLElement === 'undefined' || 'focusGroup' in HTMLElement.prototype) return
    const items = () => Array.from(bar.querySelectorAll<HTMLButtonElement>('button'))
    const syncTabs = (active?: HTMLButtonElement) => {
      const list = items()
      if (list.length === 0) return
      const target = active && list.includes(active) ? active : (list.find((b) => b.tabIndex === 0) ?? list[0])
      for (const btn of list) btn.tabIndex = btn === target ? 0 : -1
    }
    syncTabs()
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (target instanceof HTMLButtonElement && bar.contains(target)) syncTabs(target)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const list = items()
      const idx = list.indexOf(document.activeElement as HTMLButtonElement)
      if (idx < 0 || list.length < 2) return
      let next = -1
      if (event.key === 'ArrowRight') next = (idx + 1) % list.length
      else if (event.key === 'ArrowLeft') next = (idx - 1 + list.length) % list.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = list.length - 1
      if (next >= 0) {
        event.preventDefault()
        syncTabs(list[next])
        list[next].focus()
      }
    }
    bar.addEventListener('focusin', onFocusIn)
    bar.addEventListener('keydown', onKeyDown)
    return () => {
      bar.removeEventListener('focusin', onFocusIn)
      bar.removeEventListener('keydown', onKeyDown)
    }
  }, [hasRoute, overview, expanded])

  return (
    <div className={`nav-bottom-dock${expanded ? ' is-expanded' : ''}${!hasRoute ? ' is-cruise' : ''}`}>
      {popover === 'stops' && (
        <div
          className="nav-popover nav-popover-stops glass"
          role="region"
          aria-label={text.destinations.quickStops.alongTitle}
        >
          <div className="nav-popover-head">
            <span className="nav-popover-title">{text.destinations.quickStops.alongTitle}</span>
          </div>
          <div className="nav-popover-stops-grid">
            {QUICK_CATEGORIES.map((category) => (
              <button
                key={category}
                type="button"
                className={`nav-pop-stop pitstop-${category}${busyStop === category ? ' busy' : ''}`}
                aria-disabled={busyStop !== null || undefined}
                onClick={() => {
                  if (busyStop === null) onQuickStop?.(category)
                }}
              >
                <span className="nav-pop-stop-icon" aria-hidden="true">
                  <PitStopGlyph category={category} />
                </span>
                <span className="nav-pop-stop-label">
                  {busyStop === category
                    ? text.destinations.quickStops.searching
                    : text.destinations.quickStops[category]}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {popover === 'settings' && (
        <div
          className="nav-popover nav-popover-settings glass"
          role="region"
          aria-label={text.nav.settingsPopover.title}
        >
          <div className="nav-popover-head">
            <span className="nav-popover-title">{text.nav.settingsPopover.title}</span>
          </div>

          <div className="nav-set-row">
            <span className="nav-set-label">{text.nav.settingsPopover.dynamicView}</span>
            <button
              type="button"
              role="switch"
              className="nav-switch"
              aria-checked={mapAutoZoom}
              onClick={() => onSetMapAutoZoom?.(!mapAutoZoom)}
            >
              <span className="nav-switch-thumb" />
            </button>
          </div>

          {mapAutoZoom && (
            <>
              <div className="nav-set-row">
                <span className="nav-set-label">{text.nav.settingsPopover.junctionZoom}</span>
                <button
                  type="button"
                  role="switch"
                  className="nav-switch"
                  aria-checked={mapJunctionZoom}
                  onClick={() => onSetMapJunctionZoom?.(!mapJunctionZoom)}
                >
                  <span className="nav-switch-thumb" />
                </button>
              </div>

              <div className="nav-set-group">
                <span className="nav-set-label">{text.nav.settingsPopover.zoomIntensity}</span>
                <div className="nav-seg-group" role="group" aria-label={text.nav.settingsPopover.zoomIntensity}>
                  {MAP_ZOOM_INTENSITIES.map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      className="nav-seg-btn"
                      aria-pressed={mapZoomIntensity === choice}
                      onClick={() => onSetMapZoomIntensity?.(choice)}
                    >
                      {text.settings.zoomIntensities[choice]}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <div className="nav-set-group">
            <span className="nav-set-label">{text.nav.settingsPopover.uiSize}</span>
            <div className="nav-seg-group" role="group" aria-label={text.nav.settingsPopover.uiSize}>
              {MAP_UI_SIZES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="nav-seg-btn"
                  aria-pressed={mapUiSize === choice}
                  onClick={() => onSetMapUiSize?.(choice)}
                >
                  {text.settings.mapUiSizes[choice]}
                </button>
              ))}
            </div>
          </div>

          <div className="nav-set-group">
            <span className="nav-set-label">{text.nav.settingsPopover.appearance}</span>
            <div className="nav-seg-group" role="group" aria-label={text.nav.settingsPopover.appearance}>
              {APPEARANCE_MODES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="nav-seg-btn"
                  aria-pressed={appearanceMode === choice}
                  onClick={() => onSetAppearanceMode?.(choice)}
                >
                  {choice === 'auto' ? text.settings.automatic : text.settings[choice]}
                </button>
              ))}
            </div>
          </div>

          <button type="button" className="nav-set-all-btn" onClick={onOpenAllSettings}>
            <span>{text.nav.settingsPopover.allSettings}</span>
            <ChevronRightGlyph />
          </button>
        </div>
      )}

      <div
        ref={toolbarRef}
        className="nav-dock-row"
        role="toolbar"
        aria-label={text.nav.toolbarLabel}
        {...focusgroupAttrs}
      >
        {overview ? (
          <>
            <button
              type="button"
              className={`nav-dock-tile glass${overviewLocked ? ' is-locked' : ''}`}
              aria-pressed="true"
              data-overview-mode={overviewLocked ? 'locked' : 'timed'}
              onClick={onOverview}
            >
              <OverviewGlyph />
              <span>{text.nav.overviewShort}</span>
              {overviewLocked && (
                <span className="nav-dock-lock-badge" aria-hidden="true">
                  <LockSmallGlyph />
                </span>
              )}
            </button>
            <button type="button" className="nav-dock-resume glass" onClick={onResumeNav}>
              <ResumeNavGlyph />
              <span>{text.nav.resumeNav}</span>
            </button>
          </>
        ) : hasRoute ? (
          <>
            <button
              type="button"
              className="nav-dock-tile glass"
              aria-pressed="false"
              aria-label={
                stopCount > 0 ? `${text.nav.overviewShort} · ${text.destinations.stopsCount(stopCount)}` : undefined
              }
              data-overview-mode="off"
              onClick={onOverview}
            >
              <OverviewGlyph />
              <span>{text.nav.overviewShort}</span>
              {stopCount > 0 && (
                <span className="nav-dock-stop-badge" aria-hidden="true">
                  {stopCount}
                </span>
              )}
            </button>

            <div
              className={`nav-dock-capsule glass${expanded ? ' expanded' : ''}`}
              role="group"
              aria-label={text.nav.toolbarLabel}
            >
              <button type="button" className="nav-dock-item" onClick={onOpenSearch}>
                <SearchGlyph />
                <span>{text.nav.alongSearch}</span>
              </button>

              {!expanded ? (
                <button
                  type="button"
                  className="nav-dock-item"
                  aria-expanded="false"
                  onClick={() => onToggleExpand?.(true)}
                >
                  <MoreGlyph />
                  <span>{text.nav.more}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="nav-dock-item"
                    data-camera-mode={cameraMode}
                    onClick={onCycleCameraMode}
                  >
                    <CameraModeGlyph mode={cameraMode} />
                    <span>{text.nav.cameraModes[cameraMode]}</span>
                  </button>

                  <button
                    type="button"
                    className="nav-dock-item"
                    aria-expanded={popover === 'stops'}
                    aria-pressed={popover === 'stops'}
                    onClick={() => onTogglePopover?.('stops')}
                  >
                    <PitStopsMenuGlyph />
                    <span>{text.nav.quickStop}</span>
                  </button>

                  <button type="button" className="nav-dock-item" onClick={onResetView}>
                    <RefreshViewGlyph />
                    <span>{text.nav.resetView}</span>
                  </button>

                  <button
                    type="button"
                    className="nav-dock-item"
                    aria-expanded={popover === 'settings'}
                    aria-pressed={popover === 'settings'}
                    onClick={() => onTogglePopover?.('settings')}
                  >
                    <SettingsHexGlyph />
                    <span>{text.nav.settings}</span>
                  </button>

                  <button
                    type="button"
                    className="nav-dock-collapse"
                    aria-label={text.nav.collapse}
                    onClick={() => onToggleExpand?.(false)}
                  >
                    <CollapseChevronGlyph />
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <button type="button" className="nav-cruise-search glass" onClick={onOpenSearch}>
              <SearchGlyph />
              <span>{text.nav.searchDest}</span>
            </button>

            <div
              className="nav-dock-capsule nav-cruise-capsule glass"
              role="group"
              aria-label={text.destinations.quickStops.nearbyTitle}
            >
              {QUICK_CATEGORIES.map((category) => (
                <button
                  key={category}
                  type="button"
                  className={`nav-dock-item nav-cruise-stop pitstop-${category}${busyStop === category ? ' busy' : ''}`}
                  aria-disabled={busyStop !== null || undefined}
                  aria-label={text.destinations.quickStops[category]}
                  onClick={() => {
                    if (busyStop === null) onQuickStop?.(category)
                  }}
                >
                  <span className="nav-cruise-stop-icon" aria-hidden="true">
                    <PitStopGlyph category={category} />
                  </span>
                  <span className="nav-cruise-stop-label">
                    {busyStop === category
                      ? text.destinations.quickStops.searching
                      : text.destinations.quickStops[category]}
                  </span>
                </button>
              ))}

              <span className="nav-dock-sep" role="separator" aria-orientation="vertical" />

              <button type="button" className="nav-dock-item" data-camera-mode={cameraMode} onClick={onCycleCameraMode}>
                <CameraModeGlyph mode={cameraMode} />
                <span>{text.nav.cameraModes[cameraMode]}</span>
              </button>

              <button
                type="button"
                className="nav-dock-item"
                aria-expanded={popover === 'settings'}
                aria-pressed={popover === 'settings'}
                onClick={() => onTogglePopover?.('settings')}
              >
                <SettingsHexGlyph />
                <span>{text.nav.settings}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** Connected standalone Maps bottom-left collapsible floating action dock. */
export function NavBottomDock({
  hasRoute,
  overview,
  searchOpen,
  onOpenSearch,
  onNotify,
}: {
  hasRoute: boolean
  overview: boolean
  searchOpen: boolean
  onOpenSearch: () => void
  onNotify?: (message: string) => void
}) {
  const text = useText()
  const overviewLocked = useMapBrowsing((s) => s.routeOverviewLocked)
  const cameraMode = useMapBrowsing((s) => s.cameraMode)
  const stopCount = useLive((s) => s.routeStops.length)
  const mapAutoZoom = useCabin((s) => s.mapAutoZoom)
  const mapJunctionZoom = useCabin((s) => s.mapJunctionZoom)
  const mapZoomIntensity = useCabin((s) => s.mapZoomIntensity)
  const mapUiSize = useCabin((s) => s.mapUiSize)
  const appearanceMode = useCabin((s) => s.appearanceMode)
  const places = usePlaces()
  const scale = useMapScale()

  const [expanded, setExpanded] = useState(false)
  const [popover, setPopover] = useState<DockPopover>(null)
  const [busyStop, setBusyStop] = useState<QuickStopCategory | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  // Reset transient expansion / popovers when entering overview, opening search, or losing route.
  if ((overview || searchOpen) && (expanded || popover !== null)) {
    setExpanded(false)
    setPopover(null)
  }
  if (!hasRoute && expanded) {
    setExpanded(false)
  }
  if (!hasRoute && popover === 'stops') {
    setPopover(null)
  }

  // Light-dismiss popovers on outside click or Escape key.
  useEffect(() => {
    if (!popover) return
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        setPopover(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopover(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [popover])

  const handleQuickStop = async (category: QuickStopCategory) => {
    if (busyStop) return
    setBusyStop(category)
    try {
      const live = useLive.getState()
      const result = await addNearestStop(places, category, {
        telemetry: live.telemetry,
        route: live.route,
        routeNext: live.routeNext,
        job: live.job,
      })
      if (result.status === 'added' && result.place) {
        const label = nameOf(result.place, text.destinations.kinds[result.place.kind])
        const dist =
          result.distanceMeters !== undefined && result.distanceMeters > 0
            ? formatTripDistance(result.distanceMeters * scale, text.decimal, live.mph)
            : ''
        setPopover(null)
        onNotify?.(
          dist ? text.destinations.quickStops.addedDistance(label, dist) : text.destinations.quickStops.added(label),
        )
      } else if (result.status === 'noPlaces') {
        onNotify?.(text.destinations.quickStops.noNearby)
      } else {
        onNotify?.(text.destinations.failed)
      }
    } finally {
      setBusyStop(null)
    }
  }

  const handleResetView = () => {
    setPopover(null)
    resetCameraView()
    onNotify?.(text.nav.viewResetNotice)
  }

  const handleOpenAllSettings = () => {
    setPopover(null)
    useSettings.getState().open('maps')
    go({ type: 'openApp', app: 'settings' })
  }

  if (searchOpen) return null

  return (
    <div ref={rootRef} className="nav-bottom-dock-anchor">
      <NavBottomDockView
        hasRoute={hasRoute}
        overview={overview}
        overviewLocked={overviewLocked}
        stopCount={stopCount}
        cameraMode={cameraMode}
        expanded={expanded}
        popover={popover}
        busyStop={busyStop}
        mapAutoZoom={mapAutoZoom}
        mapJunctionZoom={mapJunctionZoom}
        mapZoomIntensity={mapZoomIntensity}
        mapUiSize={mapUiSize}
        appearanceMode={appearanceMode}
        text={text}
        onOverview={() => {
          setPopover(null)
          overviewLiveRoute()
        }}
        onResumeNav={() => {
          setPopover(null)
          recentreLiveMap()
        }}
        onOpenSearch={() => {
          setPopover(null)
          onOpenSearch()
        }}
        onToggleExpand={(next) => {
          setExpanded(next)
          if (!next) setPopover(null)
        }}
        onTogglePopover={(target) => setPopover((cur) => (cur === target ? null : target))}
        onCycleCameraMode={() => {
          setPopover(null)
          cycleCameraMode()
        }}
        onResetView={handleResetView}
        onQuickStop={handleQuickStop}
        onSetMapAutoZoom={(on) => useCabin.getState().setMapAutoZoom(on)}
        onSetMapJunctionZoom={(on) => useCabin.getState().setMapJunctionZoom(on)}
        onSetMapZoomIntensity={(intensity) => useCabin.getState().setMapZoomIntensity(intensity)}
        onSetMapUiSize={(size) => useCabin.getState().setMapUiSize(size)}
        onSetAppearanceMode={(mode) => useCabin.getState().setAppearanceMode(mode)}
        onOpenAllSettings={handleOpenAllSettings}
      />
    </div>
  )
}

function OverviewGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6.5 18.5h8a3.2 3.2 0 0 0 0-6.4h-5a3.2 3.2 0 0 1 0-6.4h7" />
      <circle cx="5.5" cy="18.5" r="1.7" />
      <circle cx="18" cy="5.7" r="1.7" />
    </svg>
  )
}

function MoreGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle className="glyph-fill" cx="5.5" cy="12" r="1.8" />
      <circle className="glyph-fill" cx="12" cy="12" r="1.8" />
      <circle className="glyph-fill" cx="18.5" cy="12" r="1.8" />
    </svg>
  )
}

function CameraModeGlyph({ mode }: { mode: MapCameraMode }) {
  if (mode === '2d-north') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <path className="glyph-fill" d="M12 5.6 14.8 12 12 10.6 9.2 12Z" />
        <path d="M12 18.4v-5.2" />
      </svg>
    )
  }
  if (mode === '2d-heading') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <path className="glyph-fill" d="M12 6.4 16.2 16 12 13.8 7.8 16Z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4.5 16.5 12 5l7.5 11.5L12 14l-7.5 2.5Z" />
      <path d="M3.5 19.5h17" />
    </svg>
  )
}

function PitStopsMenuGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5.5 20V7a2.5 2.5 0 0 1 2.5-2.5h5A2.5 2.5 0 0 1 15.5 7v13M4 20h13" />
      <path d="M8 8.5h5v3.5H8z" />
      <path d="M15.5 10h1.5a2 2 0 0 1 2 2v3.8a1.4 1.4 0 0 0 2.8 0v-4.6l-2.2-2.2" />
    </svg>
  )
}

function RefreshViewGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4.5v4.8h-4.8" />
    </svg>
  )
}

function SettingsHexGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.2 19.4 7.5v9L12 20.8 4.6 16.5v-9Z" />
      <circle cx="12" cy="12" r="2.7" />
    </svg>
  )
}

function CollapseChevronGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14.5 6.5 9 12l5.5 5.5" />
    </svg>
  )
}

function ChevronRightGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M7.5 4.8 12.7 10l-5.2 5.2" />
    </svg>
  )
}

function ResumeNavGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path className="glyph-fill" d="M12 4.2 19 19.2 12 15.8 5 19.2Z" />
    </svg>
  )
}

function LockSmallGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect className="glyph-fill" x="3.5" y="7.5" width="9" height="6.5" rx="1.6" />
      <path d="M5.5 7.5V5.3a2.5 2.5 0 0 1 5 0v2.2" />
    </svg>
  )
}

function PitStopGlyph({ category }: { category: QuickStopCategory }) {
  switch (category) {
    case 'fuel':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 20V6.5A2.5 2.5 0 0 1 7.5 4h5A2.5 2.5 0 0 1 15 6.5V20M3.5 20h13" />
          <path d="M7.5 8h5v4h-5z" />
          <path d="M15 9.5h1.5a2 2 0 0 1 2 2v4a1.5 1.5 0 0 0 3 0v-5l-2.5-2.5" />
        </svg>
      )
    case 'rest':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 18V7.5M4 14h16v4M4 12.5h5.5a2.5 2.5 0 0 1 2.5 2.5v-1h8v-1.5a3 3 0 0 0-3-3h-5.5" />
          <circle cx="8" cy="9.5" r="1.6" />
        </svg>
      )
    case 'service':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8l-4.6 4.6a1.6 1.6 0 0 0 2.3 2.3l4.6-4.6a4.5 4.5 0 0 0 5.8-5.8l-2.3 2.3-2.3-2.3 2.3-2.3Z" />
        </svg>
      )
  }
}
