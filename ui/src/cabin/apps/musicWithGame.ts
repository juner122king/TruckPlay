import { automaticMediaCommand, postToHost, subscribeMediaIntent } from '../../shared/host'
import { type MediaApp, MEDIA_APPS } from '../../shared/mediaGeneration'
import { type LiveState, useCabin, useLive } from '../state/store'
import { fadeOutAndPause, playAndFadeIn, stopFade } from './fade'
import { poweredOff, withGame } from './youtube/withGame'

/**
 * A music app with the game (YouTube, Spotify, Apple Music, YouTube Music, Player; the rule: youtube/withGame.ts):
 * the music playing here fades out and pauses while the player is away from the game (it's paused, or its
 * window minimised) and plays on fading in as they come back, only if it was WestPlay that paused it; it stops at once
 * as the truck's electrics go off, and nothing plays while they're off. Music playing elsewhere (Spotify on a
 * phone) is left as it is.
 */
export interface MusicPlayer {
  /** Its name: one fade at a time for each (fade.ts). */
  name: string
  /** Whether a local playback request is still connecting. */
  pendingHere?(): boolean
  /** Whether this app has an active or paused media session that keybinds can control. */
  hasMedia?(): boolean
  /** Whether this app supports previous/next track keybinds (default true; false for Safari). */
  canSkip?: boolean
  /** Current track/video/station title for the HUD. */
  trackTitle?(): string | null
  /** Whether music plays here now. */
  playingHere(): boolean
  pauseHere(): void
  resumeHere(): void
  /** The volume it plays at here (0 to 1), as the player chose it; `null` if there's none to set. */
  volume(): number | null
  /** Sets the volume it plays at (0 to 1) without making it the player's choice: for a fade. */
  sendVolume(share: number): void
  /** Sets the volume it plays at (0 to 1) as the player's choice, as its own slider does: a keybind. */
  setVolume(share: number): void
  /** True when the player's own on-screen volume slider is currently visible, so keybind volume changes don't
   * need to pop a redundant Volume HUD over it. */
  volumeShown?(): boolean
  /** Its own Next (1) or Back (-1), as its buttons do. Returns `false` when no skip could be performed. */
  skip(direction: 1 | -1): boolean | void
  /** Called whenever the app's music changes: `started` when it just began playing here. */
  subscribe(changed: (started: boolean) => void): () => void
}

/** Away: the game's window not showing (minimised; in front or not: owner 2026-10-28, as Lossless Scaling's
 * window is in front of the game it scales), or the game paused with its menu up (its menu gone, it's about to
 * run: back, owner 2026-10-21; the game itself says it runs some 1.5 s later). */
function isAway(live: LiveState): boolean {
  return ((live.telemetry?.paused ?? false) && !live.menuGone) || !live.gameShown
}

/** The truck's electrics are off (as seen: not before the first telemetry says so). */
function isOff(): boolean {
  const { power } = useCabin.getState()
  return power.observed && power.phase === 'off'
}

/** Pauses `player` with the game, and stops it as the truck's electrics go off, from now on. Returns the
 * function that stops it. */
export function pauseMusicWithGame(player: MusicPlayer): () => void {
  let paused = false
  const name = player.name === 'apple music' ? 'appleMusic' : player.name
  const app = MEDIA_APPS.includes(name as MediaApp) ? (name as MediaApp) : null
  const playbackApp = name === 'safari' ? 'safari' : app
  const rememberPause = (value: boolean) => {
    paused = value
    if (app) postToHost({ type: 'mediaActivity', app, resumePending: value })
  }
  const automatic = {
    ...player,
    pauseHere: () => automaticMediaCommand(() => player.pauseHere()),
    resumeHere: () => automaticMediaCommand(() => player.resumeHere()),
  }
  const intent = subscribeMediaIntent((target, action) => {
    // Its own acknowledgement may arrive synchronously inside resumeHere: keep that fade intact.
    if (action === 'started' && target === playbackApp) return
    if (
      target !== playbackApp &&
      ['play', 'resume', 'load', 'next', 'previous', 'started'].includes(action) &&
      player.pendingHere?.()
    )
      automatic.pauseHere()
    if (
      target === playbackApp ||
      ['play', 'resume', 'load', 'next', 'previous', 'selectEpisode', 'started'].includes(action)
    ) {
      if (paused) {
        stopFade(player.name)
        rememberPause(false)
      }
    }
  })
  const game = useLive.subscribe((live, before) => {
    const away = isAway(live)
    const wasAway = isAway(before)
    if (away === wasAway) return
    const action = withGame(away, wasAway, player.playingHere() || Boolean(player.pendingHere?.()), paused, !isOff())
    if (action === 'pause') {
      rememberPause(true)
      fadeOutAndPause(automatic)
    } else if (action === 'play') {
      playAndFadeIn(automatic)
    }
    if (!away) rememberPause(false)
  })
  const power = useCabin.subscribe((cabin, before) => {
    if (!poweredOff(before.power.phase === 'off', cabin.power.phase === 'off')) return
    // Whatever it's doing, at once (no fade: owner 2026-10-21), and not played on after.
    if (player.playingHere() || player.pendingHere?.()) player.pauseHere()
    rememberPause(false)
  })
  // Leaving the game pauses on the transition above. A manual play while already away is allowed,
  // as for every other player; the truck's power still blocks connecting and playing at all times.
  const dark = player.subscribe((started) => {
    if (!isOff()) return
    if (player.pendingHere?.()) automatic.pauseHere()
    else if (started) player.pauseHere()
  })
  return () => {
    game()
    power()
    dark()
    intent()
    rememberPause(false)
  }
}
