import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PageMessage, PlaybackApp } from '../../../shared/host'
import type { MusicPlayer } from './types'

const stops: (() => void)[] = []

afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function setup() {
  vi.useFakeTimers()
  const posted: PageMessage[] = []
  vi.stubGlobal('window', { chrome: { webview: { postMessage: (message: PageMessage) => posted.push(message) } } })

  const host = await import('../../../shared/host')
  const { useCabin, useLive } = await import('../../state/store')
  const { createMediaCoordinator, isOtherCoordinatorPlayerActive, releaseCoordinatorMedia } =
    await import('./coordinator')
  const { FadeController } = await import('./fadeController')

  useLive.setState({ gameShown: true, telemetry: null, menuGone: false })
  useCabin.setState({ power: { ...useCabin.getState().power, observed: true, phase: 'on' } })

  const makeMockPlayer = (
    id: PlaybackApp,
    options?: { volume?: number | null; playing?: boolean; pending?: boolean; canSkip?: boolean },
  ) => {
    const listeners = new Set<(started: boolean) => void>()
    const state = {
      playing: options?.playing ?? false,
      pending: options?.pending ?? false,
      volume: options?.volume === undefined ? 0.8 : options.volume,
      sentVolumes: [] as number[],
      pauses: 0,
      resumes: 0,
    }
    const player: MusicPlayer = {
      id,
      name: id === 'appleMusic' ? 'apple music' : id,
      canSkip: options?.canSkip,
      hasMedia: () => true,
      pendingHere: () => state.pending,
      playingHere: () => state.playing,
      pauseHere: () => {
        state.playing = false
        state.pending = false
        state.pauses += 1
        host.postToHost({ type: id, command: { action: 'pause' } } as PageMessage)
      },
      resumeHere: () => {
        state.resumes += 1
        host.postToHost({ type: id, command: { action: 'play' } } as PageMessage)
      },
      volume: () => state.volume,
      sendVolume: (share) => {
        state.sentVolumes.push(share)
      },
      setVolume: (share) => {
        state.volume = share
      },
      skip: () => true,
      subscribe: (changed) => {
        listeners.add(changed)
        return () => listeners.delete(changed)
      },
    }
    const start = () => {
      state.playing = true
      state.pending = false
      for (const listener of listeners) listener(true)
    }
    return { player, state, start, listeners }
  }

  return {
    posted,
    host,
    useCabin,
    useLive,
    createMediaCoordinator,
    isOtherCoordinatorPlayerActive,
    releaseCoordinatorMedia,
    FadeController,
    makeMockPlayer,
  }
}

describe('MediaCoordinator unified arbitration & fade lifecycle', () => {
  it('cancels active fade, restores volume, and pauses automatically (no spurious user pause intent) on preemption', async () => {
    const env = await setup()
    const fades = new env.FadeController()
    const netease = env.makeMockPlayer('netease', { volume: 0.8, playing: true })
    const qq = env.makeMockPlayer('qqmusic', { volume: 0.6, playing: false })
    const coordinator = env.createMediaCoordinator([netease.player, qq.player], { fades })
    stops.push(() => coordinator.stop())

    const intents: [string, string][] = []
    stops.push(env.host.subscribeMediaIntent((app, action) => intents.push([app, action])))

    // Start fading NetEase out as the game leaves, then preempt with QQ Music mid-fade.
    env.useLive.setState({ gameShown: false })
    vi.advanceTimersByTime(200)
    expect(netease.state.sentVolumes.at(-1)).toBeLessThan(0.8)
    expect(netease.state.pauses).toBe(0)

    qq.start()

    // NetEase fade was cancelled, its user target volume restored, and it was paused via automaticMediaCommand.
    expect(fades.isActive('netease')).toBe(false)
    expect(netease.state.sentVolumes.at(-1)).toBe(0.8)
    expect(netease.state.pauses).toBe(1)
    expect(intents).not.toContainEqual(['netease', 'pause'])
    expect(env.posted).toContainEqual({ type: 'mediaActivity', app: 'netease', resumePending: false })

    // Advancing past the original fade window does not double-pause NetEase.
    vi.advanceTimersByTime(600)
    expect(netease.state.pauses).toBe(1)
  })

  it('cancels a waiting fade-in at zero volume when another player starts', async () => {
    const env = await setup()
    const fades = new env.FadeController()
    const netease = env.makeMockPlayer('netease', { volume: 0.75, playing: true })
    const youtube = env.makeMockPlayer('youtube', { volume: 0.9, playing: false })
    const coordinator = env.createMediaCoordinator([netease.player, youtube.player], { fades })
    stops.push(() => coordinator.stop())

    // Leave game -> NetEase fades out and pauses.
    env.useLive.setState({ gameShown: false })
    vi.advanceTimersByTime(600)
    expect(netease.state.playing).toBe(false)

    // Return to game -> NetEase enters fade-in waiting at volume 0.
    env.useLive.setState({ gameShown: true })
    expect(netease.state.sentVolumes.at(-1)).toBe(0)
    expect(fades.isActive('netease')).toBe(true)

    // Before NetEase sounds, YouTube starts playing.
    youtube.start()

    expect(fades.isActive('netease')).toBe(false)
    expect(netease.state.sentVolumes.at(-1)).toBe(0.75)
    expect(netease.listeners.size).toBe(1) // only coordinator's own subscription remains

    const sentBeforeWait = netease.state.sentVolumes.length
    vi.advanceTimersByTime(2500)
    expect(netease.state.sentVolumes.length).toBe(sentBeforeWait)
  })

  it('aborts all active fades and restores volumes immediately on truck power-off', async () => {
    const env = await setup()
    const fades = new env.FadeController()
    const apple = env.makeMockPlayer('appleMusic', { volume: 0.85, playing: true })
    const coordinator = env.createMediaCoordinator([apple.player], { fades })
    stops.push(() => coordinator.stop())

    // Game leaves -> fade-out starts.
    env.useLive.setState({ gameShown: false })
    vi.advanceTimersByTime(200)
    expect(fades.isActive('appleMusic')).toBe(true)

    // Electrics cut mid-fade -> immediate pause, fade aborted, volume restored, no auto-resume on return.
    env.useCabin.setState({ power: { ...env.useCabin.getState().power, phase: 'off' } })
    expect(fades.isActive('appleMusic')).toBe(false)
    expect(apple.state.playing).toBe(false)
    expect(apple.state.pauses).toBe(1)
    expect(apple.state.sentVolumes.at(-1)).toBe(0.85)
    expect(env.posted).toContainEqual({ type: 'mediaActivity', app: 'appleMusic', resumePending: false })

    const sentAfterOff = apple.state.sentVolumes.length
    vi.advanceTimersByTime(1000)
    expect(apple.state.sentVolumes.length).toBe(sentAfterOff)
    expect(apple.state.pauses).toBe(1)
  })

  it('cancels an active fade-in wait when the user manually pauses right after returning to the game', async () => {
    const env = await setup()
    const fades = new env.FadeController()
    const player = env.makeMockPlayer('player', { volume: 0.8, playing: true })
    const coordinator = env.createMediaCoordinator([player.player], { fades })
    stops.push(() => coordinator.stop())

    // Leave game and let fade-out complete.
    env.useLive.setState({ gameShown: false })
    vi.advanceTimersByTime(600)
    expect(player.state.playing).toBe(false)

    // Return to game -> playAndFadeIn holds at 0 waiting for sound.
    env.useLive.setState({ gameShown: true })
    expect(fades.isActive('player')).toBe(true)
    expect(player.state.sentVolumes.at(-1)).toBe(0)

    // User clicks manual pause in the UI while fade-in is still waiting.
    env.host.postToHost({ type: 'player', command: { action: 'pause' } })
    expect(fades.isActive('player')).toBe(false)
    expect(player.state.sentVolumes.at(-1)).toBe(0.8)

    // Even after PLAY_WAIT_MS, volume is never faded back up from 0.
    const sentCount = player.state.sentVolumes.length
    vi.advanceTimersByTime(2500)
    expect(player.state.sentVolumes.length).toBe(sentCount)
  })

  it('fixes Bilibili keybind volume stepping and non-polluting fade volume', async () => {
    const env = await setup()
    const { bilibiliPlayer } = await import('../bilibili/pauseWithGame')
    const { useBilibili } = await import('../bilibili/bilibili')

    useBilibili.setState({ playing: true, volume: 80, muted: false })
    const coordinator = env.createMediaCoordinator([bilibiliPlayer])
    stops.push(() => coordinator.stop())

    // Keybind volumeDown steps 0.80 -> 0.75 -> 75% (not 1%).
    const feedback = coordinator.pressKeybind('volumeDown')
    expect(feedback).toEqual({ kind: 'volume', volume: 0.75 })
    expect(useBilibili.getState().volume).toBe(75)
    expect(env.posted).toContainEqual({ type: 'bilibili', command: { action: 'volume', percent: 75 } })

    // Leaving the game fades out transient volume without mutating persisted useBilibili.volume.
    env.useLive.setState({ gameShown: false })
    vi.advanceTimersByTime(250)
    expect(useBilibili.getState().volume).toBe(75)
    vi.advanceTimersByTime(350)
    expect(useBilibili.getState().playing).toBe(false)
    expect(useBilibili.getState().volume).toBe(75)
  })

  it('tracks active players for isOtherCoordinatorPlayerActive and cleans up on release', async () => {
    const env = await setup()
    const fades = new env.FadeController()
    const netease = env.makeMockPlayer('netease', { volume: 0.8, playing: true })
    const douyin = env.makeMockPlayer('douyin', { volume: 0.8, playing: false })
    const coordinator = env.createMediaCoordinator([netease.player, douyin.player], { fades })
    stops.push(() => coordinator.stop())

    expect(env.isOtherCoordinatorPlayerActive('douyin')).toBe(true)
    expect(env.isOtherCoordinatorPlayerActive('netease')).toBe(false)

    // Start fading NetEase, then simulate host releasing NetEase WebView.
    env.useLive.setState({ gameShown: false })
    vi.advanceTimersByTime(150)
    coordinator.release('netease')
    expect(fades.isActive('netease')).toBe(false)
    expect(env.posted).toContainEqual({ type: 'mediaActivity', app: 'netease', resumePending: false })

    // Global helper also stops defaultFadeController without throwing.
    env.releaseCoordinatorMedia('netease')
  })
})
