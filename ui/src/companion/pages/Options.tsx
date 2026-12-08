import { ownName } from '../languages'
import { Group, Note, Panel, Row, Switch, Tick } from '../room/parts'
import type { CoachSpeakers, PerformanceMode } from '../useSettings'
import type { PageProps } from './page'

/**
 * Preferences (wide two-column): two clean sections combining App Preferences (language, startup minimized,
 * tray persistence) and Performance & Hardware (performance profile, GPU selector, and coach speakers).
 */
export function Options({ status, settings: state, cw, chooseLanguage }: PageProps) {
  const pw = cw.preferences
  const ow = cw.options
  const { settings, update, error } = state

  return (
    <Panel place="page" title={pw.title} sub={pw.sub}>
      {settings && (
        <>
          <Group title={pw.appGroup} place={4}>
            <Row
              title={cw.setup.language}
              value={settings.language ? ownName(settings.language) : cw.setup.languageAutomatic}
              link
              onClick={chooseLanguage}
            />
            <Row
              title={ow.startMinimized}
              detail={ow.startMinimizedDetail}
              wrap
              accessory={
                <Switch
                  on={settings.window.startMinimized}
                  label={ow.startMinimized}
                  change={(on) => void update({ ...settings, window: { ...settings.window, startMinimized: on } })}
                />
              }
            />
            <Row
              title={ow.keepInTray}
              detail={ow.keepInTrayDetail}
              wrap
              accessory={
                <Switch
                  on={settings.window.keepInTray}
                  label={ow.keepInTray}
                  change={(on) => void update({ ...settings, window: { ...settings.window, keepInTray: on } })}
                />
              }
            />
          </Group>
          <Note tone="calm">{ow.bothNote}</Note>

          <PerformanceChooser settings={state} cw={cw} />
          <GpuChooser status={status} settings={state} cw={cw} />
          <CoachChooser status={status} settings={state} cw={cw} />
        </>
      )}
      {error && <Note tone="bad">{error}</Note>}
    </Panel>
  )
}

function PerformanceChooser({ settings: state, cw }: Pick<PageProps, 'settings' | 'cw'>) {
  const w = cw.screen
  const { settings, update } = state
  if (!settings) return null
  const chosen: PerformanceMode = settings.graphics.performance ?? 'auto'
  const choose = (performance: PerformanceMode) => {
    if (performance !== chosen) {
      void update({ ...settings, graphics: { ...settings.graphics, performance } })
    }
  }
  return (
    <>
      <Group title={`${cw.preferences.perfGroup} · ${w.performance}`} place={5}>
        <Row
          title={w.performanceAuto}
          detail={w.performanceAutoDetail}
          accessory={chosen === 'auto' ? <Tick key="auto" /> : undefined}
          onClick={() => choose('auto')}
        />
        <Row
          title={w.performanceLite}
          detail={w.performanceLiteDetail}
          accessory={chosen === 'lite' ? <Tick key="lite" /> : undefined}
          onClick={() => choose('lite')}
        />
        <Row
          title={w.performanceQuality}
          detail={w.performanceQualityDetail}
          accessory={chosen === 'quality' ? <Tick key="quality" /> : undefined}
          onClick={() => choose('quality')}
        />
      </Group>
      <Note tone="calm">{w.performanceNote}</Note>
    </>
  )
}

function GpuChooser({ status, settings: state, cw }: Pick<PageProps, 'status' | 'settings' | 'cw'>) {
  const w = cw.screen
  const { settings, update } = state
  const adapters = status?.adapters ?? []
  if (!settings || adapters.length < 2) return null
  const chosen = adapters.some((adapter) => adapter.id === settings.graphics.gpu) ? settings.graphics.gpu : null
  const choose = (gpu: string | null) => {
    if (gpu !== settings.graphics.gpu) void update({ ...settings, graphics: { ...settings.graphics, gpu } })
  }
  return (
    <>
      <Group title={cw.about.gpu} place={6}>
        <Row
          title={w.gpuAuto}
          detail={w.gpuAutoDetail}
          accessory={chosen === null ? <Tick key="auto" /> : undefined}
          onClick={() => choose(null)}
        />
        {adapters.map((adapter) => (
          <Row
            key={adapter.id}
            title={adapter.name}
            detail={adapter.name === status?.cabAdapter ? w.gpuInUse : undefined}
            accessory={chosen === adapter.id ? <Tick key={adapter.id} /> : undefined}
            onClick={() => choose(adapter.id)}
          />
        ))}
      </Group>
      <Note tone="calm">{w.gpuNote}</Note>
    </>
  )
}

function CoachChooser({ status, settings: state, cw }: Pick<PageProps, 'status' | 'settings' | 'cw'>) {
  const w = cw.screen
  const pw = cw.preferences
  const { settings, update } = state
  if (!settings) return null
  const chosen = settings.sound.coach
  const count = status?.coachSpeakers ?? null
  const off = count === null
  const choose = (coach: CoachSpeakers) => {
    if (coach !== chosen) void update({ ...settings, sound: { ...settings.sound, coach } })
  }

  // Collapse to a single compact status row when not driving a coach so it doesn't occupy a large disabled card.
  if (off) {
    return (
      <Group title={w.coachSpeakers} place={7} disabled>
        <Row title={w.coachSpeakers} value={pw.coachOffValue} detail={pw.coachOffDetail} wrap />
      </Group>
    )
  }

  return (
    <>
      <Group title={w.coachSpeakers} place={7}>
        <Row
          title={w.coachDriver}
          detail={w.coachDriverDetail}
          accessory={chosen === 'driver' ? <Tick key="driver" /> : undefined}
          onClick={() => choose('driver')}
        />
        <Row
          title={w.coachPassengers}
          detail={w.coachPassengersDetail}
          accessory={chosen === 'passengers' ? <Tick key="passengers" /> : undefined}
          onClick={() => choose('passengers')}
        />
      </Group>
      <Note tone="calm">{w.coachNote.replace('{n}', String(count))}</Note>
    </>
  )
}
