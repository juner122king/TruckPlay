import {
  automaticMediaCommand,
  type KeybindAction,
  notifyPlaybackStarted,
  type PlaybackApp,
  postToHost,
  subscribeMediaIntent,
} from '../../../shared/host'
import type { MediaApp } from '../../../shared/mediaGeneration'
import { type LiveState, useCabin, useLive } from '../../state/store'
import { poweredOff, withGame } from '../youtube/withGame'
import { defaultFadeController, type FadeController } from './fadeController'
import {
  clampVolumeShare,
  isPlayerActive,
  mediaAppOf,
  type MusicPlayer,
  normalizePlayerKey,
  playbackAppOf,
  playerKeyOf,
} from './types'

/** A volume step (owner 2026-10-21: 5%). */
export const VOLUME_STEP = 0.05

/** A brightness step: a sixteenth of the slider (16 presses end to end). */
export const BRIGHTNESS_STEP = 1 / 16

/** What a keybind did, to show in the top HUD. */
export type KeybindFeedback =
  { kind: 'volume'; volume: number; silent?: boolean } | { kind: 'track'; direction: 1 | -1; title: string | null }

const START_INTENTS = new Set(['play', 'resume', 'load', 'next', 'previous', 'selectEpisode', 'started'])
const STOP_INTENTS = new Set(['pause', 'stop', 'close', 'signOut'])
const PREEMPT_PENDING_INTENTS = new Set(['play', 'resume', 'load', 'next', 'previous', 'started'])

/**
 * Away from the game: window minimised/hidden, or paused with its menu up (`menuGone` means the menu just
 * closed and the game is about to unpause).
 */
export function isGameAway(live: LiveState): boolean {
  return ((live.telemetry?.paused ?? false) && !live.menuGone) || !live.gameShown
}

/** Truck electrics are off (only once telemetry has observed power state). */
function isTruckPoweredOff(): boolean {
  const { power } = useCabin.getState()
  return power.observed && power.phase === 'off'
}

function hasSession(player: MusicPlayer): boolean {
  return player.hasMedia ? player.hasMedia() : true
}

function isSkippable(player: MusicPlayer): boolean {
  return player.canSkip !== false
}

/** Steps `volume` up (`1`) or down (`-1`) onto the nearest `step` grid boundary. */
export function stepped(volume: number, direction: 1 | -1, step = VOLUME_STEP): number {
  const steps = Math.round(1 / step)
  const at = volume * steps
  const on = Math.abs(at - Math.round(at)) < 0.01 ? Math.round(at) : null
  const next = on !== null ? on + direction : direction > 0 ? Math.ceil(at) : Math.floor(at)
  return Math.min(steps, Math.max(0, next)) / steps
}

/** Active coordinator registry used by `isOtherPlayerActive` and `releaseCoordinatorMedia`. */
const activeCoordinators = new Set<MediaCoordinator>()

/** Whether any registered cabin player other than `exceptName` is currently playing or starting playback. */
export function isOtherCoordinatorPlayerActive(exceptName: string): boolean {
  const exceptKey = normalizePlayerKey(exceptName)
  for (const coordinator of activeCoordinators) {
    if (coordinator.isOtherPlayerActive(exceptKey)) return true
  }
  return false
}

/** Cleans up fades and auto-pause markers when the host releases a media WebView (`resident: false`). */
export function releaseCoordinatorMedia(app: MediaApp): void {
  defaultFadeController.stop(app)
  for (const coordinator of activeCoordinators) {
    coordinator.release(app)
  }
}

export interface MediaCoordinatorOptions {
  /** Fade controller to drive (defaults to `defaultFadeController`). */
  fades?: FadeController
  /** Enable one-at-a-time preemption across `players` (default `true`). */
  exclusive?: boolean
  /** Enable automatic pause/fade with game state & truck power (default `true`). */
  followGameAndPower?: boolean
}

export interface MediaCoordinator {
  /** Handles a game keybind (`playPause`, `volumeUp/Down`, `next/previousTrack`). */
  pressKeybind(action: KeybindAction): KeybindFeedback | null
  /** Whether any player managed by this coordinator other than `exceptKey` is playing or pending. */
  isOtherPlayerActive(exceptKey: string): boolean
  /** Cleans fade/auto-pause state for a host-released media app. */
  release(app: MediaApp): void
  /** Stops all subscriptions and clears pending fades/activity markers. */
  stop(): void
}

/**
 * Single centralized arbiter for all cabin multimedia players.
 *
 * Unifies:
 * - One-at-a-time preemption (with fade cancellation + volume restoration + `automaticMediaCommand` wrapping)
 * - Game away/return fade-out & fade-in lifecycle (single `useLive` subscription + host `resumePending` sync)
 * - Truck power-off hard stop & dark-screen playback block (single `useCabin` subscription + fade cleanup)
 * - Global keybind targeting (`playPause`, `volumeUp/Down`, `next/previousTrack`)
 */
export function createMediaCoordinator(
  players: readonly MusicPlayer[],
  options: MediaCoordinatorOptions = {},
): MediaCoordinator {
  const fades = options.fades ?? defaultFadeController
  const exclusive = options.exclusive ?? true
  const followGameAndPower = options.followGameAndPower ?? true

  const byKey = new Map<string, MusicPlayer>()
  const byPlaybackApp = new Map<PlaybackApp, MusicPlayer>()
  for (const player of players) {
    const key = playerKeyOf(player)
    byKey.set(key, player)
    const app = playbackAppOf(player)
    if (app) byPlaybackApp.set(app, player)
  }

  /** Players paused by WestPlay because the game went away (ordered by recency). */
  const autoPaused = new Set<string>()
  let last: MusicPlayer | null = null
  let lastSkippable: MusicPlayer | null = null

  const rememberActive = (player: MusicPlayer) => {
    last = player
    if (isSkippable(player)) lastSkippable = player
  }

  const wrapAutomatic = (player: MusicPlayer): MusicPlayer => ({
    ...player,
    pauseHere: () => automaticMediaCommand(() => player.pauseHere()),
    resumeHere: () => automaticMediaCommand(() => player.resumeHere()),
  })

  const setAutoPaused = (player: MusicPlayer, value: boolean) => {
    const key = playerKeyOf(player)
    const had = autoPaused.has(key)
    if (value) autoPaused.add(key)
    else autoPaused.delete(key)
    if (had !== value) {
      const app = mediaAppOf(player)
      if (app) postToHost({ type: 'mediaActivity', app, resumePending: value })
    }
  }

  const pauseSilently = (player: MusicPlayer) => {
    fades.cancelAndRestore(player)
    if (isPlayerActive(player)) {
      automaticMediaCommand(() => player.pauseHere())
    }
  }

  const clearOtherAutoPauses = (winner: MusicPlayer | null, winnerApp: PlaybackApp | null, preemptPending: boolean) => {
    for (const other of players) {
      if (winner ? other === winner : Boolean(winnerApp && playbackAppOf(other) === winnerApp)) continue
      const otherKey = playerKeyOf(other)
      if (autoPaused.has(otherKey)) {
        fades.cancelAndRestore(other)
        setAutoPaused(other, false)
      }
      if (preemptPending && other.pendingHere?.()) {
        pauseSilently(other)
      }
    }
  }

  const preemptOthers = (winner: MusicPlayer | null, winnerApp: PlaybackApp | null) => {
    for (const other of players) {
      if (winner ? other === winner : Boolean(winnerApp && playbackAppOf(other) === winnerApp)) continue
      const otherKey = playerKeyOf(other)
      if (autoPaused.has(otherKey)) {
        fades.cancelAndRestore(other)
        setAutoPaused(other, false)
      }
      if (isPlayerActive(other) || fades.isActive(otherKey)) {
        pauseSilently(other)
      }
    }
  }

  // 1. Per-player playback start & dark-screen protection (1 subscription per player).
  const playerStops = players.map((player) =>
    player.subscribe((started) => {
      if (followGameAndPower && isTruckPoweredOff()) {
        if (player.pendingHere?.() || started) {
          pauseSilently(player)
        }
        return
      }
      if (!started) return
      rememberActive(player)
      if (exclusive) {
        const key = playerKeyOf(player)
        notifyPlaybackStarted(key)
        preemptOthers(player, playbackAppOf(player))
      }
    }),
  )

  // 2. Single manual media-intent listener (manual play/pause/skip from UI or host web controls).
  const stopIntent = subscribeMediaIntent((targetApp, action) => {
    const targetPlayer = byPlaybackApp.get(targetApp) ?? null

    if (START_INTENTS.has(action)) {
      if (targetPlayer) rememberActive(targetPlayer)
      // A player's own `started` acknowledgement may arrive synchronously inside `resumeHere` during fade-in:
      // keep that fade-in intact for the player itself while still clearing other players' pending resumes.
      const isSelfStarted = action === 'started'
      if (targetPlayer && !isSelfStarted) {
        const key = playerKeyOf(targetPlayer)
        if (autoPaused.has(key) || fades.isActive(key)) {
          fades.cancelAndRestore(targetPlayer)
          setAutoPaused(targetPlayer, false)
        }
      }
      clearOtherAutoPauses(targetPlayer, targetApp, PREEMPT_PENDING_INTENTS.has(action))
      return
    }

    if (STOP_INTENTS.has(action) && targetPlayer) {
      // Manual pause/stop always cancels any active fade-out, fade-in, or 2s fade-in wait and restores volume.
      fades.cancelAndRestore(targetPlayer)
      setAutoPaused(targetPlayer, false)
    }
  })

  // 3. Single game away/return subscription (pause & fade out / resume & fade in).
  const stopGame = followGameAndPower
    ? useLive.subscribe((live, before) => {
        const away = isGameAway(live)
        const wasAway = isGameAway(before)
        if (away === wasAway) return

        const powered = !isTruckPoweredOff()
        if (away) {
          for (const player of players) {
            const action = withGame(away, wasAway, isPlayerActive(player), autoPaused.has(playerKeyOf(player)), powered)
            if (action === 'pause') {
              setAutoPaused(player, true)
              fades.fadeOutAndPause(wrapAutomatic(player))
            }
          }
          return
        }

        // Returned to game: snapshot auto-paused players, clear flags, and resume the most recently active one.
        const candidates = players.filter((player) => autoPaused.has(playerKeyOf(player)))
        for (const player of candidates) {
          setAutoPaused(player, false)
        }
        if (!powered || candidates.length === 0) return
        const toResume = last && candidates.includes(last) ? last : candidates[candidates.length - 1]
        if (toResume) {
          fades.playAndFadeIn(wrapAutomatic(toResume))
        }
      })
    : () => {}

  // 4. Single truck power-off subscription (immediate stop, cancel all fades, clear auto-resume).
  const stopPower = followGameAndPower
    ? useCabin.subscribe((cabin, before) => {
        if (!poweredOff(before.power.phase === 'off', cabin.power.phase === 'off')) return
        for (const player of players) {
          pauseSilently(player)
          setAutoPaused(player, false)
        }
      })
    : () => {}

  const activeOrPending = () =>
    (last?.playingHere() ? last : null) ??
    players.find((player) => player.playingHere()) ??
    (last?.pendingHere?.() ? last : null) ??
    players.find((player) => player.pendingHere?.()) ??
    null

  const currentForControl = () =>
    activeOrPending() ??
    (last && hasSession(last) ? last : null) ??
    players.find((player) => player.hasMedia?.()) ??
    null

  const currentForSkip = () => {
    const live = activeOrPending()
    if (live) return isSkippable(live) ? live : null
    if (lastSkippable && hasSession(lastSkippable)) return lastSkippable
    return players.find((player) => isSkippable(player) && player.hasMedia?.()) ?? null
  }

  const coordinator: MediaCoordinator = {
    pressKeybind(action) {
      if (action === 'brightnessDown' || action === 'brightnessUp') return null
      if (action === 'nextTrack' || action === 'previousTrack') {
        const player = currentForSkip()
        if (!player) return null
        const direction: 1 | -1 = action === 'nextTrack' ? 1 : -1
        const beforeTitle = player.trackTitle?.() ?? null
        if (player.skip(direction) === false) return null
        rememberActive(player)
        const afterTitle = player.trackTitle?.() ?? null
        const title = afterTitle && afterTitle !== beforeTitle ? afterTitle : null
        return { kind: 'track', direction, title }
      }

      const player = currentForControl()
      if (!player) return null

      if (action === 'playPause') {
        fades.cancelAndRestore(player)
        setAutoPaused(player, false)
        if (isPlayerActive(player)) player.pauseHere()
        else player.resumeHere()
        return null
      }

      const volume = clampVolumeShare(player.volume())
      if (volume === null) return null
      fades.stop(playerKeyOf(player))
      const next = stepped(volume, action === 'volumeUp' ? 1 : -1)
      player.setVolume(next)
      return player.volumeShown?.() ? { kind: 'volume', volume: next, silent: true } : { kind: 'volume', volume: next }
    },

    isOtherPlayerActive(exceptKey) {
      const normalized = normalizePlayerKey(exceptKey)
      return players.some((player) => playerKeyOf(player) !== normalized && isPlayerActive(player))
    },

    release(app) {
      fades.stop(app)
      const player = byKey.get(app)
      if (player) {
        setAutoPaused(player, false)
        if (last === player) last = null
        if (lastSkippable === player) lastSkippable = null
      }
    },

    stop() {
      activeCoordinators.delete(coordinator)
      stopGame()
      stopPower()
      stopIntent()
      for (const stop of playerStops) stop()
      for (const player of players) {
        fades.stop(playerKeyOf(player))
        setAutoPaused(player, false)
      }
    },
  }

  activeCoordinators.add(coordinator)
  return coordinator
}
