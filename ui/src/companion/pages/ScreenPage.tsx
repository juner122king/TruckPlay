import { companionMapCacheNotice } from '../../cabin/maps/cacheNotice'
import { DEFAULT_CLUSTER_SETTINGS } from '../../shared/host'
import { GAME_KINDS, GAME_NAMES } from '../setup'
import { setWestplayOpen } from '../useHostStatus'
import { Button, Group, Note, Panel, Row, Status, Switch } from '../room/parts'
import { banner } from '../room/room'
import { GLOW, useScreenAt } from '../room/screen'
import { type PageProps, screenState } from './page'

/**
 * Overview: live connection status, TruckPlay & digital instrument cluster master switches, and a compact
 * Mobile WebUI status card (which opens the pairing QR & link modal).
 */
export function ScreenPage({ status, settings, setup, cw, openMobileWebUi, openDiagnostics }: PageProps) {
  const w = cw.screen
  const state = screenState(status)
  const open = status?.westplayOpen ?? null
  useScreenAt(
    state === 'original' ? 'dashboard' : 'home',
    GLOW.home,
    state === 'live'
      ? banner(w.banners.live)
      : state === 'original'
        ? banner(w.banners.original)
        : state === 'unsupported'
          ? banner(w.banners.unsupported)
          : state === 'notInCab'
            ? banner(w.banners.notInCab)
            : state === 'noGame'
              ? banner(w.banners.noGame, true)
              : null,
  )
  const fps = status?.framesPerSecond ?? 0
  const kinds = status?.game ? [status.game] : setup.games.length ? setup.games.map((game) => game.kind) : GAME_KINDS
  const gameName = kinds.map((kind) => GAME_NAMES[kind]).join(' · ')
  return (
    <Panel
      place="page"
      title={w.titles[state]}
      sub={w.subs[state]}
      action={
        state === 'stopped' && (
          <Button glass onClick={openDiagnostics}>
            {cw.support.openDiagnostics}
          </Button>
        )
      }
    >
      <Group title={w.connection} place={4}>
        <Row
          title={w.engine}
          value={status?.error ? cw.values.failed : status ? w.engineRunning : w.engineStarting}
          accessory={<Status tone={status?.error ? 'bad' : status ? 'good' : 'busy'} />}
        />
        <Row
          title={gameName}
          value={status?.gameConnected ? w.gameConnected : w.gameNotRunning}
          accessory={<Status tone={status?.gameConnected ? 'good' : 'idle'} />}
        />
        <Row
          title={w.truckScreen}
          value={
            state === 'unsupported'
              ? w.screenUnsupported
              : status?.screenDrawing
                ? w.screenLive.replace('{fps}', String(fps))
                : w.screenNotInView
          }
          accessory={
            <Status
              tone={
                state === 'unsupported'
                  ? 'idle'
                  : status?.screenDrawing
                    ? 'good'
                    : status?.gameConnected
                      ? 'busy'
                      : 'idle'
              }
            />
          }
        />
      </Group>
      {status && companionMapCacheNotice(status.map.state, Boolean(status.mapFolder), 'zh_cn') && (
        <Note tone="calm">{cw.map.olderMap}</Note>
      )}
      {status?.gameElevated && (
        <Note tone="bad">
          <b>{w.elevated.title}</b> {w.elevated.text}
        </Note>
      )}
      <Group place={5}>
        <Row
          title={w.show}
          detail={w.showDetail}
          accessory={
            <Switch
              on={open ?? false}
              disabled={open === null || !status?.screenDrawing}
              label={w.show}
              change={(on) => {
                setWestplayOpen(on).catch((error: unknown) => console.error('WestPlay could not be switched', error))
              }}
            />
          }
        />
      </Group>
      <ClusterChooser status={status} settings={settings} cw={cw} />
      <MobileWebUiCard status={status} settings={settings} cw={cw} open={openMobileWebUi} />
      {status?.error && <Note tone="bad">{status.error}</Note>}
    </Panel>
  )
}

function ClusterChooser({ status, settings: state, cw }: Pick<PageProps, 'status' | 'settings' | 'cw'>) {
  const w = cw.screen
  const { settings, update } = state
  if (!settings) return null
  const cluster = settings.cluster ?? DEFAULT_CLUSTER_SETTINGS
  const enabled = cluster.enabled
  const toggle = (next: boolean) => {
    void update({ ...settings, cluster: { ...cluster, enabled: next } })
  }
  const statusValue = !enabled
    ? w.clusterOff
    : status?.clusterDrawing
      ? w.clusterLive.replace('{fps}', String(status.clusterFps ?? 0))
      : status?.clusterSupported === false
        ? w.clusterAnalog
        : w.clusterStandby
  const tone = !enabled
    ? 'idle'
    : status?.clusterDrawing
      ? 'good'
      : status?.clusterSupported === false
        ? 'idle'
        : 'busy'
  return (
    <>
      <Group title={w.clusterTitle} place={6}>
        <Row
          title={w.clusterEnable}
          detail={w.clusterEnableDetail}
          accessory={<Switch on={enabled} label={w.clusterEnable} change={toggle} />}
        />
        <Row
          title={w.clusterStatus}
          detail={status?.clusterVehicle ?? undefined}
          value={statusValue}
          accessory={<Status tone={tone} />}
        />
      </Group>
      <Note tone="calm">{w.clusterNote}</Note>
    </>
  )
}

function MobileWebUiCard({
  status,
  settings: state,
  cw,
  open,
}: Pick<PageProps, 'status' | 'settings' | 'cw'> & { open(): void }) {
  const { settings, update, error } = state
  const w = cw.setup.mobileWebUi
  if (!settings) return null
  const enabled = settings.mobileWebUi
  const service = status?.mobileWebUi
  const running = enabled && service?.state === 'running'
  const hasUrl = Boolean(running && (service.pairingUrl || service.clusterPairingUrl))
  const busy = enabled && (!service || service.state === 'off')
  const detail = !enabled
    ? w.offDetail
    : busy
      ? w.starting
      : service?.state === 'error'
        ? `${w.unavailable} ${service.message}`
        : hasUrl
          ? w.runningDetail
          : w.noAddress
  return (
    <>
      <Group place={7}>
        <Row
          title={w.title}
          detail={detail}
          wrap
          accessory={
            <Switch on={enabled} label={w.title} change={(on) => void update({ ...settings, mobileWebUi: on })} />
          }
        />
        {enabled && <Row title={w.openQr} link onClick={open} />}
      </Group>
      {error && <Note tone="bad">{error}</Note>}
    </>
  )
}
