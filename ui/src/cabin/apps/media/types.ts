import type { PlaybackApp } from '../../../shared/host'
import { type MediaApp, MEDIA_APPS } from '../../../shared/mediaGeneration'

/**
 * Unified adapter contract for every cabin media player (YouTube, Apple Music, NetEase, QQ Music, Bilibili,
 * Ximalaya/Radio, Douyin, Hongguo, local Player, Safari).
 *
 * Volume contract:
 * - `volume()` returns normalized `0..1` (`0` while muted, `null` when volume control is unsupported).
 * - `sendVolume(share)` sends a transient `0..1` volume for fades WITHOUT mutating persisted user volume.
 * - `setVolume(share)` updates the user's chosen `0..1` volume and forwards it to the host.
 *
 * Playback contract:
 * - `pauseHere()` and `resumeHere()` must be strictly idempotent (never toggle into the opposite state or replay).
 */
export interface MusicPlayer {
  /** Canonical playback app identifier when backed by a known cabin media app or Safari. */
  id?: PlaybackApp
  /** Display/legacy key name (e.g. `'apple music'` or `'spotify'` in tests). */
  name: string
  /** Whether a local playback request is still connecting/buffering. */
  pendingHere?(): boolean
  /** Whether this app has an active or paused media session that keybinds can control. */
  hasMedia?(): boolean
  /** Whether this app supports previous/next track keybinds (default true; false for Safari). */
  canSkip?: boolean
  /** Current track/video/station title for the HUD. */
  trackTitle?(): string | null
  /** Whether audio/video plays here now. */
  playingHere(): boolean
  /** Idempotently pauses playback (or cancels a connecting/pending start). */
  pauseHere(): void
  /** Idempotently resumes paused playback. */
  resumeHere(): void
  /** The volume it plays at here (`0..1`), as the user chose it; `null` if there's none to set. */
  volume(): number | null
  /** Sets transient playback volume (`0..1`) without mutating the user's chosen volume (for fades). */
  sendVolume(share: number): void
  /** Sets user-chosen playback volume (`0..1`), as its own slider does (for keybinds). */
  setVolume(share: number): void
  /** True when the player's own on-screen volume slider is currently visible, suppressing redundant Volume HUD. */
  volumeShown?(): boolean
  /** Next (`1`) or Previous (`-1`). Returns `false` when no skip could be performed. */
  skip(direction: 1 | -1): boolean | void
  /** Called whenever playback state changes; `started` is true on the transition into active playback. */
  subscribe(changed: (started: boolean) => void): () => void
}

/** Normalizes legacy display names (e.g. `'apple music'`) to canonical player keys (`'appleMusic'`). */
export function normalizePlayerKey(name: string): string {
  return name === 'apple music' ? 'appleMusic' : name
}

/** Canonical lookup key for a player (used by FadeController, arbitration, and keybinds). */
export function playerKeyOf(player: Pick<MusicPlayer, 'id' | 'name'>): string {
  return player.id ?? normalizePlayerKey(player.name)
}

/** Returns the host-managed `MediaApp` id for `player` (excludes Safari and non-host test doubles). */
export function mediaAppOf(player: Pick<MusicPlayer, 'id' | 'name'>): MediaApp | null {
  const key = playerKeyOf(player)
  return MEDIA_APPS.includes(key as MediaApp) ? (key as MediaApp) : null
}

/** Returns the `PlaybackApp` id (`MediaApp | 'safari'`) for `player`, or `null` for non-host test doubles. */
export function playbackAppOf(player: Pick<MusicPlayer, 'id' | 'name'>): PlaybackApp | null {
  const key = playerKeyOf(player)
  if (key === 'safari') return 'safari'
  return MEDIA_APPS.includes(key as MediaApp) ? (key as MediaApp) : null
}

/** Whether `player` is currently sounding or connecting/pending playback. */
export function isPlayerActive(player: Pick<MusicPlayer, 'playingHere' | 'pendingHere'>): boolean {
  return player.playingHere() || Boolean(player.pendingHere?.())
}

/** Clamps a normalized volume share into `[0, 1]`, returning `null` for non-finite inputs. */
export function clampVolumeShare(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return Math.max(0, Math.min(1, value))
}
