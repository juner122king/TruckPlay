import type { KeybindAction } from '../../shared/host'
import {
  BRIGHTNESS_STEP,
  createMediaCoordinator,
  type KeybindFeedback,
  stepped,
  VOLUME_STEP,
} from './media/coordinator'
import type { MusicPlayer } from './media/types'

export { BRIGHTNESS_STEP, stepped, VOLUME_STEP, type KeybindFeedback }

/**
 * Standalone keybind controller for `players`, backed by `createMediaCoordinator` without game/power or
 * preemption side effects (used by focused unit tests). Runtime `CabinApp` drives keybinds directly through
 * its single `MediaCoordinator` instance.
 */
export function keybinds(players: readonly MusicPlayer[]): {
  press(action: KeybindAction): KeybindFeedback | null
  stop(): void
} {
  const coordinator = createMediaCoordinator(players, {
    exclusive: false,
    followGameAndPower: false,
  })
  return {
    press: (action) => coordinator.pressKeybind(action),
    stop: () => coordinator.stop(),
  }
}
