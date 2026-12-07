import { clampVolumeShare, type MusicPlayer, normalizePlayerKey, playerKeyOf } from './types'

/** How often volume is stepped during a fade, ms. */
export const FADE_STEP_MS = 30
/** How long audio fades out when leaving the game, ms. */
export const FADE_OUT_MS = 500
/** How long audio fades in when returning to the game, ms. */
export const FADE_IN_MS = 300
/** Maximum time to wait for a resumed player to report playback before restoring volume anyway, ms. */
export const FADE_PLAY_WAIT_MS = 2000
/** Grace window after a fade ends during which stale async WebView volume echoes are ignored, ms. */
export const FADE_SETTLE_MS = 400

type FadePhase =
  | { kind: 'fading'; direction: 'out' | 'in'; target: number; level: number; stop: () => void }
  | { kind: 'waiting'; target: number; level: 0; cancel: () => void }
  | { kind: 'settling'; until: number }

/**
 * Per-player volume fade state machine.
 *
 * Replaces loose parallel Maps with an explicit lifecycle per normalized player key:
 * `idle -> fading(out) -> settling -> idle`
 * `idle -> waiting -> fading(in) -> settling -> idle`
 *
 * Every active fade or wait can be atomically cancelled with `cancelAndRestore(player)` so preemption,
 * truck power-off, or manual user pause/play never leaves a player stuck at zero or mid-fade volume.
 */
export class FadeController {
  private readonly states = new Map<string, FadePhase>()

  /** Last volume level sent by an in-progress fade or wait, or `undefined` when idle/settling. */
  levelOf(key: string): number | undefined {
    const state = this.states.get(normalizePlayerKey(key))
    if (!state || state.kind === 'settling') return undefined
    return state.level
  }

  /** Original user-chosen target volume remembered when a fade began, if still active. */
  targetOf(key: string): number | undefined {
    const state = this.states.get(normalizePlayerKey(key))
    if (!state || state.kind === 'settling') return undefined
    return state.target
  }

  /** True while a fade or fade-in wait is active for `key`, or briefly after while async echoes settle. */
  isFading(key: string, now = performance.now()): boolean {
    const k = normalizePlayerKey(key)
    const state = this.states.get(k)
    if (!state) return false
    if (state.kind !== 'settling') return true
    if (now < state.until) return true
    this.states.delete(k)
    return false
  }

  /** True while `key` has an active timer/listener (`fading` or `waiting`, excluding `settling`). */
  isActive(key: string): boolean {
    const state = this.states.get(normalizePlayerKey(key))
    return state !== undefined && state.kind !== 'settling'
  }

  /**
   * Low-level volume ramp from `from` to `to` over `ms`, calling `done` when `to` is reached.
   * Any active fade or wait on the same `key` is cleanly replaced (its `done` is not invoked).
   */
  fade(
    key: string,
    send: (share: number) => void,
    from: number,
    to: number,
    ms: number,
    done?: () => void,
    options?: { target?: number; direction?: 'out' | 'in' },
  ): void {
    const k = normalizePlayerKey(key)
    const existing = this.states.get(k)
    const inheritedTarget = existing && existing.kind !== 'settling' ? existing.target : undefined
    this.clearRunning(k)

    const target = options?.target ?? inheritedTarget ?? (to >= from ? to : from)
    const direction = options?.direction ?? (to < from ? 'out' : 'in')
    const started = performance.now()
    let lastSent: number | undefined

    const sendAt = (share: number) => {
      if (stateRef.level !== share || lastSent === undefined) {
        stateRef.level = share
      }
      if (lastSent === share) return
      lastSent = share
      send(share)
    }

    const stop = () => {
      clearInterval(timer)
      if (this.states.get(k) === stateRef) this.states.delete(k)
    }

    const stateRef: Extract<FadePhase, { kind: 'fading' }> = { kind: 'fading', direction, target, level: from, stop }
    const step = () => {
      const t = ms <= 0 ? 1 : Math.min(1, (performance.now() - started) / ms)
      sendAt(from + (to - from) * t)
      if (t < 1) return
      stop()
      done?.()
    }

    const timer = setInterval(step, FADE_STEP_MS)
    this.states.set(k, stateRef)
    sendAt(from)
  }

  /**
   * Stops any fade/wait/settling state for `key` immediately without touching volume.
   * Used when tearing down a player WebView (`releaseMedia`) or setting a new user volume.
   */
  stop(key: string): void {
    const k = normalizePlayerKey(key)
    this.clearRunning(k)
    this.states.delete(k)
  }

  /** Stops all active fades and timers across every player. */
  stopAll(): void {
    for (const key of [...this.states.keys()]) {
      this.stop(key)
    }
  }

  /**
   * Atomically cancels any active fade or fade-in wait for `player`, enters a brief echo-settling window,
   * and restores `player`'s remembered user target volume if the fade had moved it.
   */
  cancelAndRestore(player: MusicPlayer): boolean {
    const k = playerKeyOf(player)
    const state = this.states.get(k)
    if (!state || state.kind === 'settling') return false
    const { target, level } = state
    this.clearRunning(k)
    this.markSettling(k)
    if (level !== target) {
      player.sendVolume(target)
    }
    return true
  }

  /**
   * Fades `player` out over `FADE_OUT_MS`, pauses it, and restores its user-chosen volume unheard.
   * If the player has no fadeable volume, pauses immediately.
   */
  fadeOutAndPause(player: MusicPlayer): void {
    const k = playerKeyOf(player)
    const target = this.targetOf(k) ?? clampVolumeShare(player.volume())
    if (target === null || target <= 0) {
      this.stop(k)
      player.pauseHere()
      return
    }
    const from = this.levelOf(k) ?? target
    if (from <= 0) {
      // Already silent (e.g. left game again while fade-in was waiting for sound): pause immediately.
      this.clearRunning(k)
      this.markSettling(k)
      player.pauseHere()
      player.sendVolume(target)
      return
    }
    this.fade(
      k,
      player.sendVolume,
      from,
      0,
      FADE_OUT_MS,
      () => {
        this.markSettling(k)
        player.pauseHere()
        player.sendVolume(target)
      },
      { target, direction: 'out' },
    )
  }

  /**
   * Resumes `player` and fades it in over `FADE_IN_MS` once it actually sounds.
   * If still playing (returned before fade-out finished), ramps smoothly back up from its current level.
   */
  playAndFadeIn(player: MusicPlayer): void {
    const k = playerKeyOf(player)
    const target = this.targetOf(k) ?? clampVolumeShare(player.volume())
    if (target === null || target <= 0) {
      this.stop(k)
      player.resumeHere()
      return
    }
    if (player.playingHere()) {
      const from = this.levelOf(k) ?? target
      this.fade(
        k,
        player.sendVolume,
        from,
        target,
        FADE_IN_MS,
        () => {
          this.markSettling(k)
        },
        { target, direction: 'in' },
      )
      return
    }

    this.clearRunning(k)
    let over = false
    let stopWaiting: (() => void) | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const cancel = () => {
      if (over) return
      over = true
      stopWaiting?.()
      stopWaiting = null
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (this.states.get(k) === waitingRef) this.states.delete(k)
    }

    const begin = () => {
      if (over) return
      cancel()
      this.fade(
        k,
        player.sendVolume,
        0,
        target,
        FADE_IN_MS,
        () => {
          this.markSettling(k)
        },
        { target, direction: 'in' },
      )
    }

    const waitingRef: FadePhase = { kind: 'waiting', target, level: 0, cancel }
    this.states.set(k, waitingRef)
    player.sendVolume(0)

    // Subscribe BEFORE asking the player to resume: players that emit started synchronously inside resumeHere
    // immediately begin fading in instead of waiting out FADE_PLAY_WAIT_MS in silence.
    stopWaiting = player.subscribe((started) => {
      if (started) begin()
    })
    timer = setTimeout(begin, FADE_PLAY_WAIT_MS)
    player.resumeHere()
  }

  private clearRunning(k: string): void {
    const state = this.states.get(k)
    if (!state || state.kind === 'settling') return
    if (state.kind === 'fading') state.stop()
    else state.cancel()
  }

  private markSettling(k: string): void {
    this.states.set(k, { kind: 'settling', until: performance.now() + FADE_SETTLE_MS })
  }
}

/** Shared default FadeController instance for cabin runtime and backward-compatible `fade.ts` facade. */
export const defaultFadeController = new FadeController()
