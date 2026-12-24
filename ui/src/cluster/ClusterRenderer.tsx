import { type CSSProperties, memo, Suspense, lazy } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ClusterDesign, ClusterSettings } from '../shared/host'
import { CLUSTER_DESIGN_META, migrateClusterDesign, resolveEffectiveAccent } from './clusterMeta'
import { BackgroundLayer } from './components/BackgroundLayer'
import { BottomBar, LiveBottomBar } from './components/BottomBar'
import { ClusterNotification } from './components/ClusterNotification'
import { StartupOverlay } from './components/StartupOverlay'
import { LiveWarningStrip, WarningStrip } from './components/WarningStrip'
import { useClusterStartupSweep } from './hooks/useClusterStartupSweep'
import {
  type ClusterState,
  type GlobalClusterAlert,
  isOverspeed,
  resolveGlobalClusterAlert,
  useClusterStore,
} from './state/clusterStore'
import { BarsView } from './views/BarsView'
import { DialsView } from './views/DialsView'
import { InfoView } from './views/InfoView'

const AssistView = lazy(() => import('./views/AssistView').then((m) => ({ default: m.AssistView })))
const MapView = lazy(() => import('./views/MapView').then((m) => ({ default: m.MapView })))

interface Props {
  state: ClusterState
  settingsOverride?: ClusterSettings
  preview?: boolean
}

function clampInsetPct(fraction: number): string {
  if (!Number.isFinite(fraction) || fraction <= 0) return '0%'
  return `${(Math.min(0.25, fraction) * 100).toFixed(2)}%`
}

export function ClusterRenderer({ state, settingsOverride, preview = false }: Props) {
  const settings = settingsOverride ?? state.settings
  const effectiveState: ClusterState = settingsOverride ? { ...state, settings } : state
  const { profile, telemetry, truck, electricsTurnedOnAt, nowMs } = effectiveState

  const effectiveAccent = resolveEffectiveAccent(settings, truck)
  const insetAdjust = Math.max(-0.02, Math.min(0.06, ((settings.safeInsetAdjust ?? 0) || 0) / 100))
  const insets = preview
    ? { top: 0, right: 0, bottom: 0, left: 0 }
    : {
        top: Math.max(0, profile.insets.top + insetAdjust * 0.6),
        right: Math.max(0, profile.insets.right + insetAdjust),
        bottom: Math.max(0, profile.insets.bottom + insetAdjust * 0.6),
        left: Math.max(0, profile.insets.left + insetAdjust),
      }
  const styleVars = {
    '--cl-accent': effectiveAccent,
    paddingTop: clampInsetPct(insets.top),
    paddingRight: clampInsetPct(insets.right),
    paddingBottom: clampInsetPct(insets.bottom),
    paddingLeft: clampInsetPct(insets.left),
  } as CSSProperties

  const startupActive =
    effectiveState.startupActive !== undefined
      ? effectiveState.startupActive
      : electricsTurnedOnAt > 0 && nowMs - electricsTurnedOnAt >= 0 && nowMs - electricsTurnedOnAt <= 2800
  const startupFading =
    effectiveState.startupFading !== undefined
      ? effectiveState.startupFading
      : electricsTurnedOnAt > 0 && nowMs - electricsTurnedOnAt > 2200

  const sweepProgress = useClusterStartupSweep({
    electricsTurnedOnAt,
    electricEnabled: telemetry.electricEnabled,
    showStartup: settings.showStartup,
    preview,
    lite: Boolean(effectiveState.lite),
  })

  const activeDesign = migrateClusterDesign(settings.activeDesign) ?? 'dials'
  const designMeta = CLUSTER_DESIGN_META[activeDesign]
  const isFullBleed = designMeta.isFullBleed
  const nightActive = Boolean(
    settings.nightDimming && (preview ? telemetry.lowBeam : (effectiveState.nightMode ?? telemetry.lowBeam)),
  )
  const overspeedActive = Boolean(
    settings.showSpeedLimit &&
    telemetry.electricEnabled &&
    isOverspeed(telemetry.speed, telemetry.navigationSpeedLimit, effectiveState.mph),
  )
  const globalAlert = preview ? null : resolveGlobalClusterAlert(effectiveState)
  const topSlotOccupied = Boolean(globalAlert)
  const edgeGlow = !preview ? (globalAlert?.edgeGlow ?? null) : null

  const renderDesign = () => {
    switch (activeDesign) {
      case 'bars':
        return <BarsView state={effectiveState} />
      case 'map':
        return <MapView state={effectiveState} preview={preview} topSlotOccupied={topSlotOccupied} />
      case 'info':
        return <InfoView state={effectiveState} />
      case 'assist':
        return (
          <AssistView
            state={effectiveState}
            preview={preview}
            sweepProgress={sweepProgress}
            topSlotOccupied={topSlotOccupied}
          />
        )
      case 'dials':
      default:
        return <DialsView state={effectiveState} preview={preview} sweepProgress={sweepProgress} />
    }
  }

  return (
    <div
      className={`cl-root ${preview ? 'cl-preview' : ''} ${nightActive ? 'cl-night' : 'cl-day'} ${overspeedActive ? 'cl-overspeed' : ''} ${edgeGlow ? `cl-edge-glow-${edgeGlow}` : ''}`}
      data-lite={effectiveState.lite ? '' : undefined}
      style={styleVars}
    >
      {designMeta.supportsBackground && (
        <BackgroundLayer
          background={settings.background}
          accent={effectiveAccent}
          artwork={effectiveState.media?.artwork}
          ambientFromArtwork={activeDesign === 'info' && Boolean(effectiveState.media?.playing)}
        />
      )}

      <div className={`cl-shell ${isFullBleed ? 'cl-shell-bleed' : ''}`}>
        <WarningStrip state={effectiveState} />
        <div className={`cl-stage ${isFullBleed ? 'cl-stage-bleed' : ''}`}>
          <Suspense fallback={null}>
            <div key={activeDesign} className="cl-stage-view">
              {renderDesign()}
            </div>
          </Suspense>
        </div>
        <BottomBar state={effectiveState} />
      </div>

      {!preview && (
        <>
          <ClusterNotification alert={globalAlert} lite={Boolean(effectiveState.lite)} />
          <StartupOverlay
            truck={effectiveState.truck}
            accent={effectiveAccent}
            active={startupActive}
            fading={startupFading}
            showStartup={settings.showStartup && telemetry.electricEnabled}
          />
        </>
      )}
    </div>
  )
}

const LiveBackgroundLayer = memo(function LiveBackgroundLayer({
  activeDesign,
  effectiveAccent,
}: {
  activeDesign: ClusterDesign
  effectiveAccent: string
}) {
  const { background, artwork, playing } = useClusterStore(
    useShallow((s) => ({
      background: s.settings.background,
      artwork: s.media?.artwork ?? null,
      playing: Boolean(s.media?.playing),
    })),
  )
  return (
    <BackgroundLayer
      background={background}
      accent={effectiveAccent}
      artwork={artwork}
      ambientFromArtwork={activeDesign === 'info' && playing}
    />
  )
})

const LiveClusterNotification = memo(function LiveClusterNotification() {
  const { lite, source, tier, kind, edgeGlow, title, subtitle, key } = useClusterStore(
    useShallow((s) => {
      const a = resolveGlobalClusterAlert(s)
      return {
        lite: Boolean(s.lite),
        source: a?.source ?? null,
        tier: a?.tier ?? null,
        kind: a?.kind ?? null,
        edgeGlow: a?.edgeGlow ?? null,
        title: a?.title ?? null,
        subtitle: a?.subtitle ?? null,
        key: a?.key ?? null,
      }
    }),
  )
  const alert: GlobalClusterAlert | null =
    source && tier && kind && title && key
      ? { source, tier, kind, edgeGlow, title, subtitle: subtitle ?? undefined, key }
      : null
  return <ClusterNotification alert={alert} lite={lite} />
})

const LiveStartupOverlay = memo(function LiveStartupOverlay({ effectiveAccent }: { effectiveAccent: string }) {
  const { truck, startupActive, startupFading, showStartup } = useClusterStore(
    useShallow((s) => {
      const { electricsTurnedOnAt, nowMs, telemetry, settings } = s
      const active =
        s.startupActive !== undefined
          ? s.startupActive
          : electricsTurnedOnAt > 0 && nowMs - electricsTurnedOnAt >= 0 && nowMs - electricsTurnedOnAt <= 2800
      const fading =
        s.startupFading !== undefined ? s.startupFading : electricsTurnedOnAt > 0 && nowMs - electricsTurnedOnAt > 2200
      return {
        truck: s.truck,
        startupActive: active,
        startupFading: fading,
        showStartup: settings.showStartup && telemetry.electricEnabled,
      }
    }),
  )
  return (
    <StartupOverlay
      truck={truck}
      accent={effectiveAccent}
      active={startupActive}
      fading={startupFading}
      showStartup={showStartup}
    />
  )
})

const LiveDesignStage = memo(function LiveDesignStage({
  activeDesign,
  sweepProgress,
  topSlotOccupied,
}: {
  activeDesign: ClusterDesign
  sweepProgress: number | null
  topSlotOccupied: boolean
}) {
  // Subscribe only to fields relevant to the currently rendered view; HUD slices (WarningStrip, BottomBar,
  // BackgroundLayer, Notification, StartupOverlay) remain isolated in their own selectors above.
  const state = useClusterStore()
  switch (activeDesign) {
    case 'bars':
      return <BarsView state={state} />
    case 'map':
      return <MapView state={state} topSlotOccupied={topSlotOccupied} />
    case 'info':
      return <InfoView state={state} />
    case 'assist':
      return <AssistView state={state} sweepProgress={sweepProgress} topSlotOccupied={topSlotOccupied} />
    case 'dials':
    default:
      return <DialsView state={state} sweepProgress={sweepProgress} />
  }
})

/**
 * Store-connected live cluster renderer for `cluster.html`: slices root shell state, background, warning lamps,
 * bottom bar, notifications, and startup overlay into independent narrow selectors so 20–60 Hz telemetry updates
 * never trigger full-tree reconciliation of static HUD chrome.
 */
export function LiveClusterRenderer() {
  const shell = useClusterStore(
    useShallow((s) => {
      const { settings, profile, telemetry, truck, electricsTurnedOnAt } = s
      const activeDesign = migrateClusterDesign(settings.activeDesign) ?? 'dials'
      const effectiveAccent = resolveEffectiveAccent(settings, truck)
      const insetAdjust = Math.max(-0.02, Math.min(0.06, ((settings.safeInsetAdjust ?? 0) || 0) / 100))
      const nightActive = Boolean(settings.nightDimming && (s.nightMode ?? telemetry.lowBeam))
      const overspeedActive = Boolean(
        settings.showSpeedLimit &&
        telemetry.electricEnabled &&
        isOverspeed(telemetry.speed, telemetry.navigationSpeedLimit, s.mph),
      )
      const globalAlert = resolveGlobalClusterAlert(s)
      return {
        activeDesign,
        effectiveAccent,
        insetTop: Math.max(0, profile.insets.top + insetAdjust * 0.6),
        insetRight: Math.max(0, profile.insets.right + insetAdjust),
        insetBottom: Math.max(0, profile.insets.bottom + insetAdjust * 0.6),
        insetLeft: Math.max(0, profile.insets.left + insetAdjust),
        lite: Boolean(s.lite),
        nightActive,
        overspeedActive,
        topSlotOccupied: Boolean(globalAlert),
        edgeGlow: globalAlert?.edgeGlow ?? null,
        electricsTurnedOnAt,
        electricEnabled: telemetry.electricEnabled,
        showStartup: settings.showStartup,
      }
    }),
  )

  const sweepProgress = useClusterStartupSweep({
    electricsTurnedOnAt: shell.electricsTurnedOnAt,
    electricEnabled: shell.electricEnabled,
    showStartup: shell.showStartup,
    preview: false,
    lite: shell.lite,
  })

  const designMeta = CLUSTER_DESIGN_META[shell.activeDesign]
  const isFullBleed = designMeta.isFullBleed
  const styleVars = {
    '--cl-accent': shell.effectiveAccent,
    paddingTop: clampInsetPct(shell.insetTop),
    paddingRight: clampInsetPct(shell.insetRight),
    paddingBottom: clampInsetPct(shell.insetBottom),
    paddingLeft: clampInsetPct(shell.insetLeft),
  } as CSSProperties

  return (
    <div
      className={`cl-root ${shell.nightActive ? 'cl-night' : 'cl-day'} ${shell.overspeedActive ? 'cl-overspeed' : ''} ${shell.edgeGlow ? `cl-edge-glow-${shell.edgeGlow}` : ''}`}
      data-lite={shell.lite ? '' : undefined}
      style={styleVars}
    >
      {designMeta.supportsBackground && (
        <LiveBackgroundLayer activeDesign={shell.activeDesign} effectiveAccent={shell.effectiveAccent} />
      )}

      <div className={`cl-shell ${isFullBleed ? 'cl-shell-bleed' : ''}`}>
        <LiveWarningStrip />
        <div className={`cl-stage ${isFullBleed ? 'cl-stage-bleed' : ''}`}>
          <Suspense fallback={null}>
            <div key={shell.activeDesign} className="cl-stage-view">
              <LiveDesignStage
                activeDesign={shell.activeDesign}
                sweepProgress={sweepProgress}
                topSlotOccupied={shell.topSlotOccupied}
              />
            </div>
          </Suspense>
        </div>
        <LiveBottomBar />
      </div>

      <LiveClusterNotification />
      <LiveStartupOverlay effectiveAccent={shell.effectiveAccent} />
    </div>
  )
}
