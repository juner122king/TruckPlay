import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { appVersion } from '../bridge'
import { Button, Group, Panel, Row } from '../room/parts'
import { lookForUpdate, useOnlineUpdatesEnabled } from '../update'
import { GAME_NAMES, type GameInfo } from '../setup'
import { appLogPlace, type HostStatus } from '../useHostStatus'
import { type PageProps, screenState } from './page'

/** How long the Copy Report button shows confirmation. */
const COPIED_MS = 3200

/**
 * Diagnostics & About tab inside Games & Support: version, update status, live diagnostics,
 * log file paths, replay tutorial entry, and Copy Report button.
 */
export function AboutPanel({
  status,
  setup,
  cw,
  update,
  showUpdate,
  tutorial,
  tabs,
}: PageProps & { tabs?: ReactNode }) {
  const w = cw.about
  const updatesEnabled = useOnlineUpdatesEnabled()
  const [version, setVersion] = useState('')
  const [copied, setCopied] = useState(false)
  const [checkState, setCheckState] = useState<'idle' | 'checking' | 'done' | 'error'>('idle')
  const [appLog, setAppLog] = useState<string | null>(null)
  const checkNow = useCallback(() => {
    setCheckState('checking')
    lookForUpdate().then(
      () => setCheckState('done'),
      () => setCheckState('error'),
    )
  }, [])
  useEffect(() => {
    appVersion().then(setVersion, () => setVersion(''))
    appLogPlace().then(setAppLog, () => setAppLog(null))
  }, [])
  useEffect(() => {
    if (!updatesEnabled) return
    let active = true
    lookForUpdate().then(
      () => active && setCheckState('done'),
      () => active && setCheckState('error'),
    )
    return () => {
      active = false
    }
  }, [updatesEnabled])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = () => {
    const text = report(version, status, setup.games, appLog)
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      (error: unknown) => console.error('The report could not be copied', error),
    )
  }

  return (
    <Panel
      place="page"
      title={cw.support.title}
      sub={cw.support.sub}
      tabs={tabs}
      contentKey="about"
      action={
        <Button glass onClick={copy}>
          {copied ? w.copied.title : w.copy}
        </Button>
      }
    >
      <Group place={4}>
        <Row title={w.version} value={version} />
        {!updatesEnabled ? (
          <Row title={cw.update.row} detail={cw.update.manualOnly} />
        ) : update ? (
          <Row
            title={cw.update.row}
            value={cw.update.available.replace('{version}', update.version)}
            link
            onClick={showUpdate}
          />
        ) : (
          <Row
            title={cw.update.row}
            value={
              checkState === 'checking'
                ? cw.update.checking
                : checkState === 'error'
                  ? cw.update.checkFailed
                  : checkState === 'done'
                    ? cw.update.upToDate
                    : undefined
            }
            onClick={checkState === 'checking' ? undefined : checkNow}
          />
        )}
      </Group>
      <Group title={w.diagnostics} place={5}>
        <Row
          title={w.frames}
          value={status?.screenDrawing ? w.perSecond.replace('{n}', String(status.framesPerSecond)) : '—'}
        />
        <Row title={w.dropped} value={status ? String(status.droppedTotal) : '—'} />
        <Row title={w.cabGpu} detail={status?.cabAdapter ?? '—'} />
        <Row title={w.gameGpu} detail={status?.gameAdapter ?? w.waitingForGame} />
        <Row title={w.webview} value={status?.webviewVersion || '—'} />
        <Row title={w.log} detail="Documents\WestPlay\logs\plugin.log" />
        <Row title={w.appLog} detail={appLog ?? '—'} />
      </Group>
      <Group title={cw.support.helpGroup} place={6}>
        <Row title={cw.setup.tutorial} link onClick={tutorial} />
      </Group>
    </Panel>
  )
}

/** The report to copy: plain facts, in English (for whoever helps), nothing of the player's accounts. */
function report(version: string, status: HostStatus | null, games: GameInfo[], appLog: string | null): string {
  return [
    `WestPlay ${version} (Domestic Edition)`,
    ...(games.length
      ? games.map((game) => `Game: ${GAME_NAMES[game.kind]} ${game.version ?? 'unknown'} (${game.dir})`)
      : ['Game: none set up']),
    `State: ${screenState(status)}`,
    `Engine: ${status?.error ? `stopped: ${status.error}` : status ? 'running' : 'starting'}`,
    `Game connected: ${status?.gameConnected ? (status.game ? GAME_NAMES[status.game] : 'yes') : 'no'}`,
    `Screen drawing: ${status?.screenDrawing ? `yes, ${status.framesPerSecond} fps` : 'no'}`,
    `Dropped frames: ${status?.droppedTotal ?? '—'}`,
    `GPU: ${status?.cabAdapter ?? '—'} (game: ${status?.gameAdapter ?? '—'}; all: ${
      status?.adapters.map((adapter) => adapter.name).join(', ') || '—'
    })`,
    `WebView2: ${status?.webviewVersion || '—'}`,
    `Map: ${status?.map.state ?? 'unknown'}`,
    `App log: ${appLog ?? 'not written'}`,
    `Windows: ${navigator.userAgent}`,
  ].join('\n')
}
