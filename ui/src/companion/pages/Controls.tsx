import { useCallback, useState } from 'react'
import { useKeyName } from '../keys'
import { Group, Note, Row, Slider, Switch } from '../room/parts'
import { useWords } from '../room/room'
import { GLOW, openAndClose, useScreenAt, useTour } from '../room/screen'
import {
  type Binding,
  DEFAULT_KEY,
  KEY_PRESETS,
  KEYBIND_IDS,
  type KeybindId,
  type KeyPreset,
  SENSITIVITY,
} from '../useSettings'
import { KeyButton } from './KeyButton'
import type { PageProps } from './page'

const PRESETS: KeyPreset[] = ['leftAlt', 'rightCtrl', 'mouseBack', 'mouseForward']

/**
 * Controls & Keys tab inside Look & Controls: unified Screen Interaction (any key + compact quick presets
 * + hold/toggle mode), pointer speed, and media & brightness keybinds.
 */
export function ControlsTab({ settings: state, cw }: PageProps) {
  const w = cw.controls
  const words = useWords()
  const { settings, update, error } = state
  const [listening, setListening] = useState<KeybindId | 'screen' | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const screenKey = settings?.interaction.key ?? DEFAULT_KEY
  const keyName = useKeyName(screenKey, words)
  useScreenAt('home', GLOW.home, null)
  useTour([...openAndClose('music', GLOW.music), ...openAndClose('maps', GLOW.maps)])

  const listen = useCallback(
    (which: KeybindId | 'screen') => (on: boolean) => {
      setListening(on ? which : null)
      if (on) setRefused(null)
    },
    [],
  )

  if (!settings) return null
  const names: Record<KeybindId, string> = {
    volumeUp: w.volumeUp,
    volumeDown: w.volumeDown,
    playPause: w.playPause,
    brightnessDown: w.brightnessDown,
    brightnessUp: w.brightnessUp,
    previousTrack: w.previousTrack,
    nextTrack: w.nextTrack,
  }

  // What `binding` would clash with, if anything: the screen's key, or another keybind pressed the same way.
  const clash = (binding: Binding, except: KeybindId | 'screen'): string | null => {
    if (except !== 'screen' && binding.key === screenKey) return w.useScreen
    for (const id of KEYBIND_IDS) {
      if (id === except) continue
      const other = settings.keybinds[id]
      if (except === 'screen' ? other.key === binding.key : sameKeys(other, binding)) return names[id]
    }
    return null
  }

  const choose = (which: KeybindId | 'screen') => (binding: Binding) => {
    const taken = clash(binding, which)
    if (taken) {
      setRefused(w.inUse.replaceAll('{action}', taken))
      return
    }
    setRefused(null)
    if (which === 'screen') void update({ ...settings, interaction: { ...settings.interaction, key: binding.key } })
    else void update({ ...settings, keybinds: { ...settings.keybinds, [which]: binding } })
  }

  return (
    <>
      <Group title={w.screenInteraction} place={4}>
        <Row
          title={w.useScreen}
          detail={settings.interaction.mode === 'toggle' ? w.keyToggle : w.key}
          accessory={
            <KeyButton
              binding={{ key: screenKey, withInteractionKey: false }}
              label={w.useScreen}
              listening={listening === 'screen'}
              listen={listen('screen')}
              choose={choose('screen')}
              words={words}
              pressKey={w.pressKey}
            />
          }
        />
        <div className="ob-row cp-presets-row">
          <span className="ob-row-text">
            <span>{w.quickPresets}</span>
          </span>
          <div className="cp-presets" role="group" aria-label={w.quickPresets}>
            {PRESETS.map((preset) => {
              const code = KEY_PRESETS[preset]
              return (
                <button
                  key={preset}
                  type="button"
                  className="cp-preset-chip"
                  data-chosen={code === screenKey || undefined}
                  onClick={() => choose('screen')({ key: code, withInteractionKey: false })}
                >
                  {words.controls.keys[preset]}
                </button>
              )
            })}
          </div>
        </div>
        <Row
          title={w.toggle}
          detail={w.toggleDetail.replaceAll('{key}', keyName)}
          wrap
          accessory={
            <Switch
              on={settings.interaction.mode === 'toggle'}
              label={w.toggle}
              change={(on) =>
                void update({ ...settings, interaction: { ...settings.interaction, mode: on ? 'toggle' : 'hold' } })
              }
            />
          }
        />
      </Group>

      <Group title={w.pointer} place={5}>
        <SpeedRow
          saved={settings.interaction.sensitivity}
          label={w.speed}
          detail={w.speedDetail}
          save={(sensitivity) => void update({ ...settings, interaction: { ...settings.interaction, sensitivity } })}
        />
      </Group>

      <Group title={w.keybinds} place={6}>
        {KEYBIND_IDS.map((id) => (
          <Row
            key={id}
            title={names[id]}
            accessory={
              <KeyButton
                binding={settings.keybinds[id]}
                with={screenKey}
                label={names[id]}
                listening={listening === id}
                listen={listen(id)}
                choose={choose(id)}
                words={words}
                pressKey={w.pressKey}
              />
            }
          />
        ))}
      </Group>
      <Note tone={refused ? 'bad' : 'calm'}>{refused ?? w.keybindsNote.replaceAll('{key}', keyName)}</Note>
      {error && <Note tone="bad">{error}</Note>}
    </>
  )
}

/** Two bindings pressed the same way: the same key, alone or with the screen's key both. */
function sameKeys(a: Binding, b: Binding): boolean {
  return a.key === b.key && a.withInteractionKey === b.withInteractionKey
}

/** The pointer's speed: its slider follows the thumb, and it's saved once it's let go. A value saved
 * elsewhere (another window) resets it. */
function SpeedRow({
  saved,
  label,
  detail,
  save,
}: {
  saved: number
  label: string
  detail: string
  save(value: number): void
}) {
  const [dragging, setDragging] = useState(saved)
  const [lastSaved, setLastSaved] = useState(saved)
  if (saved !== lastSaved) {
    setLastSaved(saved)
    setDragging(saved)
  }
  return (
    <div className="ob-row cp-slider-row">
      <span className="ob-row-text">
        <b>{label}</b>
        <span>{detail}</span>
      </span>
      <span className="ob-row-value">{`${dragging.toFixed(1)}×`}</span>
      <Slider
        value={dragging}
        min={SENSITIVITY.min}
        max={SENSITIVITY.max}
        step={SENSITIVITY.step}
        label={label}
        change={setDragging}
        commit={save}
      />
    </div>
  )
}
