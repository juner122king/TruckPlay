import { createMediaCoordinator } from './media/coordinator'
import type { MusicPlayer } from './media/types'

export type { MusicPlayer }

/**
 * Pauses `player` with the game, and stops it as the truck's electrics go off, from now on.
 * Delegates to the unified `MediaCoordinator` (`media/coordinator.ts`) in single-player mode so legacy
 * callers and focused tests share the exact same fade/power/intent state machine.
 */
export function pauseMusicWithGame(player: MusicPlayer): () => void {
  const coordinator = createMediaCoordinator([player], {
    exclusive: false,
    followGameAndPower: true,
  })
  return () => coordinator.stop()
}
