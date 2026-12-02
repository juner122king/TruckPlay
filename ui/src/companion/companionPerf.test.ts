import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { roundShown } from './mapRound'
import type { HostStatus, MapStatus, ProfileMap } from './useHostStatus'

let createHostStatusBuffer: typeof import('./useHostStatus').createHostStatusBuffer
let computeTilt: typeof import('./room/room').computeTilt
let getMediumDateFormat: typeof import('./room/room').getMediumDateFormat
let getNumberFormat: typeof import('./room/room').getNumberFormat
let getSegmenter: typeof import('./room/room').getSegmenter
let headline: typeof import('./room/room').headline
let shouldRunTour: typeof import('./room/screen').shouldRunTour
let BACKGROUND_HIBERNATE_AFTER_MS: number
let HIBERNATE_AFTER_MS: number
let nextHibernateAction: typeof import('./room/useDemo').nextHibernateAction

beforeAll(async () => {
  vi.stubGlobal('location', { search: '', origin: 'http://localhost' })
  const [hostStatusMod, roomMod, screenMod, demoMod] = await Promise.all([
    import('./useHostStatus'),
    import('./room/room'),
    import('./room/screen'),
    import('./room/useDemo'),
  ])
  createHostStatusBuffer = hostStatusMod.createHostStatusBuffer
  computeTilt = roomMod.computeTilt
  getMediumDateFormat = roomMod.getMediumDateFormat
  getNumberFormat = roomMod.getNumberFormat
  getSegmenter = roomMod.getSegmenter
  headline = roomMod.headline
  shouldRunTour = screenMod.shouldRunTour
  BACKGROUND_HIBERNATE_AFTER_MS = demoMod.BACKGROUND_HIBERNATE_AFTER_MS
  HIBERNATE_AFTER_MS = demoMod.HIBERNATE_AFTER_MS
  nextHibernateAction = demoMod.nextHibernateAction
})

afterAll(() => {
  vi.unstubAllGlobals()
})

function makeStatus(map: MapStatus, profileMaps: ProfileMap[] = []): HostStatus {
  return {
    webviewVersion: '130',
    adapter: null,
    cabAdapter: null,
    gameAdapter: null,
    adapters: [],
    framesPerSecond: 60,
    droppedTotal: 0,
    gameConnected: false,
    game: null,
    screenDrawing: false,
    truckSupported: null,
    coachSpeakers: null,
    gameElevated: false,
    westplayOpen: null,
    youtubeSignedIn: null,
    youtubeSigningIn: false,
    bilibiliSignedIn: null,
    bilibiliSigningIn: false,
    ximalayaSignedIn: null,
    ximalayaSigningIn: false,
    douyinSignedIn: null,
    douyinSigningIn: false,
    hongguoSignedIn: null,
    hongguoSigningIn: false,
    neteaseSignedIn: null,
    neteaseSigningIn: false,
    qqmusicSignedIn: null,
    qqmusicSigningIn: false,
    appleMusicSignedIn: null,
    appleMusicSigningIn: false,
    map,
    mapFolder: null,
    mapBuilt: null,
    profileMaps,
    error: null,
  }
}

describe('useHostStatus hidden buffering', () => {
  it('buffers updates while hidden, keeps followRound running, and flushes latest on return', () => {
    let hidden = false
    const delivered: HostStatus[] = []
    const buffer = createHostStatusBuffer(
      (next) => delivered.push(next),
      () => hidden,
    )

    const mapA: ProfileMap = {
      game: 'ets2',
      dir: 'a',
      folder: 'a',
      status: { state: 'building', done: 0.2, stage: 'drawing' },
    }
    const mapB: ProfileMap = { game: 'ets2', dir: 'b', folder: 'b', status: { state: 'queued' } }
    const s1 = makeStatus(mapA.status, [mapA, mapB])
    buffer.push(s1)
    expect(delivered).toHaveLength(1)

    // Hide companion window: 1Hz updates should NOT deliver to React, but followRound still tracks the round.
    hidden = true
    const s2 = makeStatus({ state: 'ready' }, [
      { ...mapA, status: { state: 'ready' } },
      { ...mapB, status: { state: 'building', done: 0.5, stage: 'drawing' } },
    ])
    const s3 = makeStatus({ state: 'ready' }, [
      { ...mapA, status: { state: 'ready' } },
      { ...mapB, status: { state: 'building', done: 0.8, stage: 'tiles' } },
    ])
    buffer.push(s2)
    buffer.push(s3)
    expect(delivered).toHaveLength(1)

    // followRound saw both maps in the round: mapA ready (1.0), mapB at 0.8 -> average 0.9.
    expect(roundShown(s3, 0.8)).toBeCloseTo(0.9, 5)

    // Flushing while still hidden is a no-op.
    buffer.flush()
    expect(delivered).toHaveLength(1)

    // Becoming visible flushes only the latest buffered status once.
    hidden = false
    buffer.flush()
    expect(delivered).toHaveLength(2)
    expect(delivered[1]).toBe(s3)

    // Subsequent flush with no new buffered status is a no-op.
    buffer.flush()
    expect(delivered).toHaveLength(2)

    // Clean up module-level mapRound state so other tests stay isolated.
    buffer.push(
      makeStatus({ state: 'ready' }, [
        { ...mapA, status: { state: 'ready' } },
        { ...mapB, status: { state: 'ready' } },
      ]),
    )
  })
})

describe('useDemo hibernation policy', () => {
  it('hibernates after 5s when hidden/minimized', () => {
    expect(
      nextHibernateAction({
        canHibernate: true,
        hibernating: false,
        hidden: true,
        away: true,
        gameRunning: false,
      }),
    ).toBe(HIBERNATE_AFTER_MS)
  })

  it('hibernates after 30s when backgrounded/occluded while game is running', () => {
    expect(
      nextHibernateAction({
        canHibernate: true,
        hibernating: false,
        hidden: false,
        away: true,
        gameRunning: true,
      }),
    ).toBe(BACKGROUND_HIBERNATE_AFTER_MS)
  })

  it('does not hibernate when backgrounded without a running game', () => {
    expect(
      nextHibernateAction({
        canHibernate: true,
        hibernating: false,
        hidden: false,
        away: true,
        gameRunning: false,
      }),
    ).toBe('keep')
  })

  it('wakes immediately when returning to foreground or when game stops while visible', () => {
    expect(
      nextHibernateAction({
        canHibernate: true,
        hibernating: true,
        hidden: false,
        away: false,
        gameRunning: true,
      }),
    ).toBe('wake')
    expect(
      nextHibernateAction({
        canHibernate: true,
        hibernating: true,
        hidden: false,
        away: true,
        gameRunning: false,
      }),
    ).toBe('wake')
  })

  it('stays hibernating while hidden or occluded behind a running game', () => {
    expect(
      nextHibernateAction({
        canHibernate: true,
        hibernating: true,
        hidden: true,
        away: true,
        gameRunning: false,
      }),
    ).toBe('keep')
    expect(
      nextHibernateAction({
        canHibernate: true,
        hibernating: true,
        hidden: false,
        away: true,
        gameRunning: true,
      }),
    ).toBe('keep')
  })

  it('respects canHibernate = false', () => {
    expect(
      nextHibernateAction({
        canHibernate: false,
        hibernating: false,
        hidden: true,
        away: true,
        gameRunning: true,
      }),
    ).toBe('keep')
    expect(
      nextHibernateAction({
        canHibernate: false,
        hibernating: true,
        hidden: true,
        away: true,
        gameRunning: true,
      }),
    ).toBe('wake')
  })
})

describe('useTour pause gating', () => {
  it('only runs when demo is ready, presses exist, and room is not away', () => {
    expect(shouldRunTour(true, true, false)).toBe(true)
    expect(shouldRunTour(false, true, false)).toBe(false)
    expect(shouldRunTour(true, false, false)).toBe(false)
    expect(shouldRunTour(true, true, true)).toBe(false)
  })
})

describe('room Intl caching and tilt math', () => {
  it('caches Intl.Segmenter, DateTimeFormat, and NumberFormat instances per locale', () => {
    expect(getSegmenter('en-US', 'word')).toBe(getSegmenter('en-US', 'word'))
    expect(getSegmenter('en-US', 'grapheme')).not.toBe(getSegmenter('en-US', 'word'))
    expect(getSegmenter('zh-CN', 'sentence')).toBe(getSegmenter('zh-CN', 'sentence'))
    expect(getMediumDateFormat('en-US')).toBe(getMediumDateFormat('en-US'))
    expect(getMediumDateFormat('en-US')).not.toBe(getMediumDateFormat('zh-CN'))
    expect(getNumberFormat('en-US')).toBe(getNumberFormat('en-US'))
    expect(getNumberFormat('en-US', 'percent', { style: 'percent' })).toBe(
      getNumberFormat('en-US', 'percent', { style: 'percent' }),
    )
  })

  it('segments headlines consistently with cached segmenters', () => {
    const words = headline('Hello, world!', 'en-US')
    expect(words).toEqual([
      { letters: ['H', 'e', 'l', 'l', 'o', ',', ' '], start: 0 },
      { letters: ['w', 'o', 'r', 'l', 'd', '!'], start: 7 },
    ])
  })

  it('computes normalized tilt coordinates without layout reads', () => {
    expect(computeTilt(500, 250, { left: 0, top: 0, width: 1000, height: 500 })).toEqual({ x: '0.000', y: '0.000' })
    expect(computeTilt(1000, 0, { left: 0, top: 0, width: 1000, height: 500 })).toEqual({ x: '1.000', y: '-1.000' })
    expect(computeTilt(100, 100, { left: 0, top: 0, width: 0, height: 500 })).toBeNull()
  })
})
