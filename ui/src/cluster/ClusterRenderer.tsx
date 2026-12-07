import { type CSSProperties, Suspense, lazy } from 'react'
import type { ClusterSettings } from '../shared/host'
import { CLUSTER_DESIGN_META } from './clusterMeta'
import { BackgroundLayer } from './components/BackgroundLayer'
import { BottomBar } from './components/BottomBar'
import { ClusterNotification } from './components/ClusterNotification'
import { StartupOverlay } from './components/StartupOverlay'
import { WarningStrip } from './components/WarningStrip'
import { useClusterStartupSweep } from './hooks/useClusterStartupSweep'
import { type ClusterState, isOverspeed, resolveGlobalClusterAlert } from './state/clusterStore'
import { BarsView } from './views/BarsView'
import { DialsView } from './views/DialsView'
import { JobView } from './views/JobView'
import { MusicView } from './views/MusicView'
import { ServiceView } from './views/ServiceView'
import { TripView } from './views/TripView'

const AssistView = lazy(() => import('./views/AssistView').then((m) => ({ default: m.AssistView })))
const MapView = lazy(() => import('./views/MapView').then((m) => ({ default: m.MapView })))
const MapDialsView = lazy(() => import('./views/MapDialsView').then((m) => ({ default: m.MapDialsView })))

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
  const { profile, telemetry, electricsTurnedOnAt, nowMs } = effectiveState

  const insets = preview ? { top: 0, right: 0, bottom: 0, left: 0 } : profile.insets
  const styleVars = {
    '--cl-accent': settings.accentColor,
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

  const designMeta = CLUSTER_DESIGN_META[settings.activeDesign]
  const isFullBleed = designMeta.isFullBleed
  const nightActive = Boolean(settings.nightDimming && telemetry.lowBeam)
  const overspeedActive = Boolean(
    settings.showSpeedLimit &&
    telemetry.electricEnabled &&
    isOverspeed(telemetry.speed, telemetry.navigationSpeedLimit, effectiveState.mph),
  )
  const globalAlert = preview ? null : resolveGlobalClusterAlert(effectiveState)
  const topSlotOccupied = Boolean(globalAlert)

  const renderDesign = () => {
    switch (settings.activeDesign) {
      case 'bars':
        return <BarsView state={effectiveState} />
      case 'music':
        return <MusicView state={effectiveState} />
      case 'map':
        return <MapView state={effectiveState} preview={preview} topSlotOccupied={topSlotOccupied} />
      case 'mapDials':
        return <MapDialsView state={effectiveState} preview={preview} sweepProgress={sweepProgress} />
      case 'service':
        return <ServiceView state={effectiveState} />
      case 'trip':
        return <TripView state={effectiveState} />
      case 'job':
        return <JobView state={effectiveState} />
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
      className={`cl-root ${preview ? 'cl-preview' : ''} ${nightActive ? 'cl-night' : ''} ${overspeedActive ? 'cl-overspeed' : ''}`}
      data-lite={effectiveState.lite ? '' : undefined}
      style={styleVars}
    >
      {designMeta.supportsBackground && (
        <BackgroundLayer
          background={settings.background}
          accent={settings.accentColor}
          artwork={effectiveState.media?.artwork}
          ambientFromArtwork={settings.activeDesign === 'music'}
        />
      )}

      <div className={`cl-shell ${isFullBleed ? 'cl-shell-bleed' : ''}`}>
        <WarningStrip state={effectiveState} />
        <div className={`cl-stage ${isFullBleed ? 'cl-stage-bleed' : ''}`}>
          <Suspense fallback={null}>
            <div key={settings.activeDesign} className="cl-stage-view">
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
            accent={settings.accentColor}
            active={startupActive}
            fading={startupFading}
            showStartup={settings.showStartup && telemetry.electricEnabled}
          />
        </>
      )}
    </div>
  )
}
