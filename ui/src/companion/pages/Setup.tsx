import { type ReactNode, useState } from 'react'
import { Button, Checking, Group, Note, Panel, Row, Status, Tick } from '../room/parts'
import { explain, gameSummary, useGameRunning, useWords } from '../room/room'
import { useScreen } from '../room/screen'
import { checkGame, GAME_KINDS, GAME_NAMES, type GameInfo, type InstallReport, installIntoGame } from '../setup'
import { allChecked, type PageProps, useGameCheck } from './page'

/**
 * Game Setup tab inside Games & Support: installed games, plugin status checks, one-click reinstall,
 * newly detected games, and uninstall entry.
 */
export function SetupPanel(props: PageProps & { tabs?: ReactNode }) {
  const { setup, refreshSetup, cw, checked, uninstall, tabs } = props
  const screen = useScreen()
  const words = useWords()
  const w = cw.setup
  const error = useGameCheck(props)
  const running = useGameRunning()
  const [installing, setInstalling] = useState(false)
  const [reports, setReports] = useState<Record<string, InstallReport>>({})
  const [installError, setInstallError] = useState<string | null>(null)
  const games = setup.games
  const checkedAll = allChecked(props)

  // The games found but not set up: the first install found of each.
  const notSetUp = GAME_KINDS.filter((kind) => !games.some((game) => game.kind === kind))
    .map((kind) => setup.found.find((game) => game.kind === kind))
    .filter((game): game is GameInfo => !!game)

  // Into each game (`into`: those set up), one after the other; one that can't go on stops there.
  const reinstall = async (administrator: boolean, into: GameInfo[] = games) => {
    setInstalling(true)
    setInstallError(null)
    try {
      let all = true
      for (const game of into) {
        const result = await installIntoGame(game.dir, administrator)
        setReports((known) => ({ ...known, [game.dir]: result }))
        if (!result.done) {
          all = false
          break
        }
        checkGame(game.dir).then(
          (check) => checked(game.dir, check),
          () => {},
        )
      }
      if (into.some((game) => !games.includes(game))) refreshSetup()
      if (all) screen.reboot()
    } catch (e) {
      setInstallError(explain(words, e))
    } finally {
      setInstalling(false)
    }
  }

  const waiting =
    [...games, ...notSetUp].map((game) => reports[game.dir]).find((report) => report && !report.done) ?? null
  const plugin = waiting?.plugin
  const asAdministrator = plugin?.state === 'needsAdministrator' || plugin?.state === 'declined'

  return (
    <Panel
      place="page"
      title={cw.support.title}
      sub={cw.support.sub}
      tabs={tabs}
      contentKey="install"
      action={
        games.length > 0 && (
          <Button glass onClick={() => reinstall(asAdministrator)} busy={installing} disabled={running !== false}>
            {asAdministrator ? words.install.asAdministrator : w.reinstall}
          </Button>
        )
      }
    >
      {!checkedAll && !error && (
        <Note tone="calm">
          <b>{w.checking.title}</b> {w.checking.text}
        </Note>
      )}
      {games.map((game, at) => (
        <GameSetUp
          key={game.dir}
          game={game}
          titled={games.length + notSetUp.length > 1}
          place={4 + at}
          {...props}
          error={error}
        />
      ))}
      {notSetUp.map((game, at) => (
        <Group key={game.dir} title={GAME_NAMES[game.kind]} place={4 + games.length + at}>
          <Row title={w.folder} detail={game.dir} />
          <Row
            title={words.install.install}
            link
            onClick={installing || running !== false ? undefined : () => reinstall(asAdministrator, [game])}
          />
        </Group>
      ))}
      {running && (
        <Note>
          <b>{w.closeGame.title}</b> {w.closeGame.text}
        </Note>
      )}
      {plugin?.state === 'needsAdministrator' && (
        <Note tone="calm">
          <b>{words.install.needsAdministrator.title}</b> {words.install.needsAdministrator.text}
        </Note>
      )}
      {plugin?.state === 'declined' && (
        <Note>
          <b>{words.install.declined.title}</b> {words.install.declined.text}
        </Note>
      )}
      {plugin?.state === 'inUse' && (
        <Note>
          <b>{words.install.inUse.title}</b> {words.install.inUse.text}
        </Note>
      )}
      {plugin?.state === 'failed' && (
        <Note tone="bad">
          <b>{words.install.pluginFailed}</b> {explain(words, plugin.error)}
        </Note>
      )}
      {waiting?.modError && (
        <Note tone="bad">
          <b>{words.install.modFailed}</b> {explain(words, waiting.modError)}
        </Note>
      )}
      {(installError ?? error) && <Note tone="bad">{installError ?? error}</Note>}
      <Group place={4 + games.length + notSetUp.length}>
        <Row title={cw.uninstall.row} danger onClick={uninstall} />
      </Group>
    </Panel>
  )
}

/** One game set up: its folder and version, WestPlay's plugin in it, and what its check found wrong. */
function GameSetUp({
  game,
  titled,
  place,
  checks,
  cw,
  error,
}: PageProps & { game: GameInfo; titled: boolean; place: number; error: string | null }) {
  const words = useWords()
  const w = cw.setup
  const check = checks[game.dir]
  const pluginState = check?.plugin
  return (
    <>
      <Group title={titled ? GAME_NAMES[game.kind] : w.game} place={place}>
        <Row title={w.folder} detail={game.dir} />
        <Row
          title={words.check.version}
          detail={gameSummary(words, game)}
          accessory={game.tested ? <Tick done /> : undefined}
        />
        <Row
          title={w.plugin}
          detail={words.install.pluginDetail}
          value={pluginState ? w.pluginStates[pluginState] : undefined}
          accessory={
            !check && !error ? (
              <Checking />
            ) : pluginState === 'current' ? (
              <Tick done />
            ) : (
              <Status tone={pluginState === 'missing' ? 'bad' : 'idle'} />
            )
          }
        />
      </Group>
      {check?.modProblem && (
        <Note tone="bad">
          <b>{words.check.cantInstall}</b> {check.modProblem}
        </Note>
      )}
      {check?.otherApps.includes('ymnOne') && (
        <Note tone="bad">
          <b>{words.check.otherCarPlay.title}</b> {words.check.otherCarPlay.text}
        </Note>
      )}
    </>
  )
}
