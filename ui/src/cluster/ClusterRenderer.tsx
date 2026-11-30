import type { CSSProperties } from 'react'
import type { ClusterSettings } from '../shared/host'
import { BackgroundLayer } from './components/BackgroundLayer'
import { BottomBar } from './components/BottomBar'
import { ClusterNotification } from './components/ClusterNotification'
import { StartupOverlay } from './components/StartupOverlay'
import { WarningStrip } from './components/WarningStrip'
import type { ClusterState } from './state/clusterStore'
import { AssistView } from './views/AssistView'
import { BarsView } from './views/BarsView'
import { DialsView } from './views/DialsView'
import { JobView } from './views/JobView'
import { MapDialsView } from './views/MapDialsView'
import { MapView } from './views/MapView'
import { MusicView } from './views/MusicView'
import { ServiceView } from './views/ServiceView'
import { TripView } from './views/TripView'

interface Props {
  state: ClusterState
  settingsOverride?: ClusterSettings
  preview?: boolean
}

function hexToSoftRgba(hex: string): string {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return 'rgba(56, 189, 248, 0.28)'
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, 0.30)`
}

export function ClusterRenderer({ state, settingsOverride, preview = false }: Props) {
  const settings = settingsOverride ?? state.settings
  const effectiveState: ClusterState = settingsOverride ? { ...state, settings } : state
  const { profile, telemetry, electricsTurnedOnAt, nowMs } = effectiveState

  const insets = preview ? { top: 0, right: 0, bottom: 0, left: 0 } : profile.insets
  const styleVars = {
    '--accent': settings.accentColor,
    '--accent-soft': hexToSoftRgba(settings.accentColor),
    paddingTop: insets.top,
    paddingRight: insets.right,
    paddingBottom: insets.bottom,
    paddingLeft: insets.left,
  } as CSSProperties

  const startupElapsed = electricsTurnedOnAt > 0 ? nowMs - electricsTurnedOnAt : -1
  const isFullBleed = settings.activeDesign === 'map' || settings.activeDesign === 'assist'

  const renderDesign = () => {
    switch (settings.activeDesign) {
      case 'bars':
        return <BarsView state={effectiveState} />
      case 'music':
        return <MusicView state={effectiveState} />
      case 'map':
        return <MapView state={effectiveState} preview={preview} />
      case 'mapDials':
        return <MapDialsView state={effectiveState} preview={preview} />
      case 'service':
        return <ServiceView state={effectiveState} />
      case 'trip':
        return <TripView state={effectiveState} />
      case 'job':
        return <JobView state={effectiveState} />
      case 'assist':
        return <AssistView state={effectiveState} preview={preview} />
      case 'dials':
      default:
        return <DialsView state={effectiveState} preview={preview} />
    }
  }

  return (
    <div
      className={`cl-root ${preview ? 'cl-preview' : ''} ${telemetry.lowBeam ? 'cl-night' : ''}`}
      style={styleVars}
    >
      <BackgroundLayer
        background={settings.background}
        accent={settings.accentColor}
        artwork={effectiveState.media?.artwork}
        ambientFromArtwork={settings.activeDesign === 'music'}
      />

      <div className="cl-shell">
        <WarningStrip state={effectiveState} />
        <div className={`cl-stage ${isFullBleed ? 'cl-stage-bleed' : ''}`}>{renderDesign()}</div>
        {!isFullBleed && <BottomBar state={effectiveState} />}
      </div>

      {!preview && (
        <>
          <ClusterNotification items={effectiveState.notifications} enabled={settings.showNotifications} />
          <StartupOverlay
            truck={effectiveState.truck}
            accent={settings.accentColor}
            elapsedMs={startupElapsed}
            showStartup={settings.showStartup && telemetry.electricEnabled}
          />
        </>
      )}
    </div>
  )
}
