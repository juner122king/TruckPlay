import { defaultFadeController } from './media/fadeController'
import type { MusicPlayer } from './media/types'

/**
 * Facade over `defaultFadeController` (`media/fadeController.ts`), keeping backward-compatible helpers
 * for callers and unit tests.
 */

/** The level `key`'s player was last faded to, if a fade left it somewhere (one stopped half way). */
export function levelOf(key: string): number | undefined {
  return defaultFadeController.levelOf(key)
}

/** The user-chosen target volume remembered when a fade started for `key`, if any. */
export function targetOf(key: string): number | undefined {
  return defaultFadeController.targetOf(key)
}

/** True while a fade or fade-in wait is active for `key`, or briefly after while async volume echoes settle. */
export function isFading(key: string, now = performance.now()): boolean {
  return defaultFadeController.isFading(key, now)
}

/**
 * Fades `key`'s player from `from` to `to` (0 to 1) over `ms`, by `send`, then calls `done`. A fade still
 * running for it stops where it is (its `done` not called).
 */
export function fade(
  key: string,
  send: (share: number) => void,
  from: number,
  to: number,
  ms: number,
  done?: () => void,
): void {
  defaultFadeController.fade(key, send, from, to, ms, done)
}

/** Stops `key`'s fade, or its fade in waiting for it to play, without restoring volume. */
export function stopFade(key: string): void {
  defaultFadeController.stop(key)
}

/** Atomically cancels any active fade/wait for `player` and restores its user-chosen target volume. */
export function cancelAndRestoreFade(player: MusicPlayer): boolean {
  return defaultFadeController.cancelAndRestore(player)
}

/** Fades `player` out, pauses it, and sets its volume back (unheard): the player leaving the game. */
export function fadeOutAndPause(player: MusicPlayer): void {
  defaultFadeController.fadeOutAndPause(player)
}

/** Plays `player` on and fades it in once it plays: the player back in the game. */
export function playAndFadeIn(player: MusicPlayer): void {
  defaultFadeController.playAndFadeIn(player)
}
