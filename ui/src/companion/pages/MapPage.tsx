import { useContext, useState } from 'react'
import { hvtMapMessage } from '../../cabin/maps/blockedMap'
import { companionMapCacheNotice } from '../../cabin/maps/cacheNotice'
import { Button, Group, MapProgress, Note, PageTabs, Panel, Row, Status, Switch, Tick } from '../room/parts'
import { GAME_NAMES, prepareMaps } from '../setup'
import { getMediumDateFormat, WordsContext } from '../room/room'
import { memoryNote, type PageProps } from './page'
import { type MapChoice, PrepareMapsSheet } from './PrepareMapsSheet'
import { MapMaintenance } from './MapMaintenance'

export type MapTab = 'maintenance' | 'options'

/**
 * Map management (wide two-column): split into Profiles (status, progress, per-game/profile automatic
 * maintenance, and batch prepare / force rebuild sheet) and Options (3D buildings/roads & build performance).
 */
export function MapPage(props: PageProps) {
  const { status, cw, mapProgress } = props
  const { settings, update } = props.settings
  const { words, code } = useContext(WordsContext)
  const w = words.map
  const map = status?.map ?? { state: 'unknown' as const }
  const { building, finished, shown } = mapProgress
  const [watched, setWatched] = useState(false)
  if (building && !watched) setWatched(true)

  const [tab, setTab] = useState<MapTab>('maintenance')

  const title = building
    ? cw.map.titles.building
    : map.state === 'waitingForGame'
      ? cw.map.titles.waiting
      : map.state === 'waitingForMemory'
        ? cw.map.memory.title
        : map.state === 'failed' || map.state === 'notAllowed'
          ? cw.map.titles.failed
          : map.state === 'noGame'
            ? cw.map.titles.noGame
            : cw.map.titles.ready

  const built = status?.mapBuilt
  const builtText = built
    ? cw.map.built.replace('{date}', getMediumDateFormat(words.locale).format(new Date(built * 1000)))
    : cw.map.notBuilt
  const olderMapNotice = companionMapCacheNotice(map.state, Boolean(status?.mapFolder), code)

  const [asked, setAsked] = useState(false)
  const [preparationError, setPreparationError] = useState<string | null>(null)
  if (asked && building) setAsked(false)
  const ask = (targets: string[], force = false) => {
    setAsked(true)
    setPreparationError(null)
    prepareMaps(targets, force).then(
      () => setTimeout(() => setAsked(false), 2500),
      (error) => {
        setAsked(false)
        setPreparationError(String(error))
      },
    )
  }

  const choices: MapChoice[] = (status?.profileMaps ?? [])
    .filter((item) => item.target && item.status.state !== 'notAllowed')
    .map((item) => ({
      target: item.target!,
      title: item.name || (item.truckersmp ? 'TruckersMP' : item.dir),
      detail: `${GAME_NAMES[item.game]} · ${item.map ?? words.check.baseMap}`,
    }))
  const [picking, setPicking] = useState(false)

  return (
    <Panel
      place="page"
      title={title}
      sub={cw.map.sub}
      contentKey={tab}
      tabs={
        <PageTabs<MapTab>
          label={title}
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'maintenance', label: cw.map.tabs.maintenance },
            { id: 'options', label: cw.map.tabs.options },
          ]}
        />
      }
      action={
        tab === 'maintenance' &&
        map.state !== 'noGame' &&
        map.state !== 'unknown' && (
          <Button glass onClick={() => setPicking(true)} busy={asked} disabled={building !== null || !choices.length}>
            {cw.map.batchPrepare}
          </Button>
        )
      }
    >
      {tab === 'maintenance' ? (
        <>
          {(building || (watched && finished)) && (
            <MapProgress shown={shown} stage={building?.stage ?? null} finished={!building && finished} />
          )}
          {(map.state === 'ready' || olderMapNotice) && !watched && !building && (
            <Group place={4}>
              <Row
                title={cw.map.inCab}
                detail={olderMapNotice ? (built ? `${builtText} · ${olderMapNotice}` : olderMapNotice) : builtText}
                wrap={Boolean(olderMapNotice)}
                accessory={olderMapNotice ? <Status tone="busy" /> : <Tick done />}
              />
            </Group>
          )}
          {map.state === 'waitingForGame' && (
            <Note>
              <b>{w.waiting.title}</b> {w.waiting.text}
            </Note>
          )}
          {map.state === 'waitingForMemory' && (
            <Note>
              <b>{cw.map.memory.note.title}</b> {memoryNote(cw, words.locale, map.needed, map.free)}
            </Note>
          )}
          {map.state === 'failed' && <Note tone="bad">{map.error}</Note>}
          {map.state === 'notAllowed' && <Note tone="bad">{hvtMapMessage(code)}</Note>}
          {preparationError && <Note tone="bad">{preparationError}</Note>}
          <MapMaintenance status={status} settings={props.settings} cw={cw} />
        </>
      ) : (
        settings && (
          <>
            <Group title={cw.map.displayTitle} place={4}>
              <Row
                title={cw.map.buildings}
                detail={cw.map.buildingsDetail}
                accessory={
                  <Switch
                    on={settings.map.buildings}
                    label={cw.map.buildings}
                    change={(buildings) => update({ ...settings, map: { ...settings.map, buildings } })}
                  />
                }
              />
              <Row
                title={cw.map.roads}
                detail={cw.map.roadsDetail}
                accessory={
                  <Switch
                    on={settings.map.roads}
                    label={cw.map.roads}
                    change={(roads) => update({ ...settings, map: { ...settings.map, roads } })}
                  />
                }
              />
            </Group>
            <Group title={cw.map.performanceTitle} place={5}>
              <Row
                title={cw.map.fast}
                detail={cw.map.fastDetail}
                wrap
                accessory={
                  <Switch
                    on={settings.map.fast}
                    label={cw.map.fast}
                    change={(fast) => update({ ...settings, map: { ...settings.map, fast } })}
                  />
                }
              />
            </Group>
          </>
        )
      )}
      {picking && (
        <PrepareMapsSheet
          cw={cw}
          maps={choices}
          close={() => setPicking(false)}
          prepare={(targets, force) => {
            setPicking(false)
            ask(targets, force)
          }}
        />
      )}
    </Panel>
  )
}
