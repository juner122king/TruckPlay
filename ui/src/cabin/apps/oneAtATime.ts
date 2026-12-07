import { createMediaCoordinator, isOtherCoordinatorPlayerActive } from './media/coordinator'
import type { MusicPlayer } from './media/types'

/**
 * Whether any registered cabin player other than `exceptName` is currently playing or starting playback.
 */
export function isOtherPlayerActive(exceptName: string): boolean {
  return isOtherCoordinatorPlayerActive(exceptName)
}

/**
 * One player at a time, as on a phone: when one of the cab's players starts playing here, the others playing or
 * connecting here cancel any active fade (restoring their volume) and pause automatically.
 */
export function oneAtATime(players: readonly MusicPlayer[]): () => void {
  const coordinator = createMediaCoordinator(players, {
    exclusive: true,
    followGameAndPower: false,
  })
  return () => coordinator.stop()
}
