import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FADE_IN_MS, FADE_OUT_MS, FADE_PLAY_WAIT_MS, FADE_SETTLE_MS, FadeController } from './fadeController'
import type { MusicPlayer } from './types'

function makePlayer(name: string, initialVolume: number | null = 0.8, initialPlaying = true) {
  const listeners = new Set<(started: boolean) => void>()
  const state = {
    playing: initialPlaying,
    volume: initialVolume,
    sent: [] as number[],
    pauses: 0,
    resumes: 0,
  }
  const player: MusicPlayer = {
    name,
    playingHere: () => state.playing,
    pauseHere: () => {
      state.playing = false
      state.pauses += 1
    },
    resumeHere: () => {
      state.resumes += 1
    },
    volume: () => state.volume,
    sendVolume: (share) => state.sent.push(share),
    setVolume: (share) => {
      state.volume = share
    },
    skip: () => false,
    subscribe: (changed) => {
      listeners.add(changed)
      return () => listeners.delete(changed)
    },
  }
  const emitStart = () => {
    state.playing = true
    for (const listener of listeners) listener(true)
  }
  return { player, state, emitStart, listeners }
}

describe('FadeController state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('normalizes legacy "apple music" and canonical "appleMusic" to the same state key', () => {
    const controller = new FadeController()
    const { player } = makePlayer('apple music', 0.75, true)
    controller.fadeOutAndPause(player)

    expect(controller.isFading('appleMusic')).toBe(true)
    expect(controller.isFading('apple music')).toBe(true)
    expect(controller.targetOf('appleMusic')).toBe(0.75)

    controller.stop('appleMusic')
    expect(controller.isFading('apple music')).toBe(false)
    expect(controller.levelOf('apple music')).toBeUndefined()
  })

  it('cancelAndRestore aborts mid-fade-out, restores target volume, and enters echo settling window', () => {
    const controller = new FadeController()
    const { player, state } = makePlayer('netease', 0.8, true)

    controller.fadeOutAndPause(player)
    vi.advanceTimersByTime(FADE_OUT_MS / 2)
    expect(state.pauses).toBe(0)
    expect(state.sent.at(-1)).toBeLessThan(0.8)

    expect(controller.cancelAndRestore(player)).toBe(true)
    expect(state.sent.at(-1)).toBe(0.8)
    expect(controller.isActive('netease')).toBe(false)
    expect(controller.isFading('netease')).toBe(true)

    // No delayed pause or further fade steps fire after cancellation.
    const countAfterCancel = state.sent.length
    vi.advanceTimersByTime(FADE_OUT_MS + FADE_SETTLE_MS)
    expect(state.pauses).toBe(0)
    expect(state.sent.length).toBe(countAfterCancel)
    expect(controller.isFading('netease')).toBe(false)
  })

  it('cancelAndRestore aborts fade-in wait at zero volume, detaches listener, and restores target volume', () => {
    const controller = new FadeController()
    const { player, state, listeners, emitStart } = makePlayer('qqmusic', 0.7, false)

    controller.playAndFadeIn(player)
    expect(state.sent).toEqual([0])
    expect(listeners.size).toBe(1)

    expect(controller.cancelAndRestore(player)).toBe(true)
    expect(listeners.size).toBe(0)
    expect(state.sent.at(-1)).toBe(0.7)

    // Even if sound arrives later or PLAY_WAIT_MS elapses, no fade-in runs.
    const countAfterCancel = state.sent.length
    emitStart()
    vi.advanceTimersByTime(FADE_PLAY_WAIT_MS + FADE_IN_MS)
    expect(state.sent.length).toBe(countAfterCancel)
  })

  it('cancelAndRestore aborts an in-progress fade-in and restores full target volume immediately', () => {
    const controller = new FadeController()
    const { player, state, emitStart } = makePlayer('player', 0.9, false)

    controller.playAndFadeIn(player)
    emitStart()
    vi.advanceTimersByTime(FADE_IN_MS / 2)
    expect(state.sent.at(-1)).toBeGreaterThan(0)
    expect(state.sent.at(-1)).toBeLessThan(0.9)

    expect(controller.cancelAndRestore(player)).toBe(true)
    expect(state.sent.at(-1)).toBe(0.9)

    const countAfterCancel = state.sent.length
    vi.advanceTimersByTime(FADE_IN_MS)
    expect(state.sent.length).toBe(countAfterCancel)
  })

  it('stopAll cancels every active timer across multiple players cleanly', () => {
    const controller = new FadeController()
    const a = makePlayer('netease', 0.8, true)
    const b = makePlayer('youtube', 0.6, false)

    controller.fadeOutAndPause(a.player)
    controller.playAndFadeIn(b.player)
    controller.stopAll()

    expect(controller.isActive('netease')).toBe(false)
    expect(controller.isActive('youtube')).toBe(false)
    expect(b.listeners.size).toBe(0)

    const aSent = a.state.sent.length
    const bSent = b.state.sent.length
    vi.advanceTimersByTime(FADE_PLAY_WAIT_MS + FADE_OUT_MS)
    expect(a.state.pauses).toBe(0)
    expect(a.state.sent.length).toBe(aSent)
    expect(b.state.sent.length).toBe(bSent)
  })
})
