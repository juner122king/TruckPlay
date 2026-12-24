import { createElement, useSyncExternalStore } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator, StoreApi } from 'zustand/vanilla'
import { createStore } from 'zustand/vanilla'
import bilibiliApi from '../../../../../crates/host/src/bilibili/api.js?raw'
import bilibiliController from '../../../../../crates/host/src/bilibili/controller.js?raw'
import bilibiliMse from '../../../../../crates/host/src/bilibili/mse_player.js?raw'
import bilibiliWbi from '../../../../../crates/host/src/bilibili/wbi.js?raw'
import cardsCss from './styles/cards.css?raw'
import layoutCss from './styles/layout.css?raw'
import playerCss from './styles/player.css?raw'
import tokensCss from './styles/tokens.css?raw'
import viewsCss from './styles/views.css?raw'

vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>()
  const useStore = <T, U = T>(api: StoreApi<T>, selector: (state: T) => U = (s) => s as unknown as U): U =>
    useSyncExternalStore(
      api.subscribe,
      () => selector(api.getState()),
      () => selector(api.getState()),
    )
  const createImpl = <T>(createState: StateCreator<T, [], []>) => {
    const api = createStore(createState)
    const useBoundStore = <U = T>(selector?: (state: T) => U) => useStore(api, selector)
    return Object.assign(useBoundStore, api)
  }
  const create = (<T>(createState?: StateCreator<T, [], []>) =>
    createState ? createImpl(createState) : createImpl) as typeof actual.create
  return { ...actual, create, useStore }
})

import {
  ask,
  clearFeedCache,
  clearWatched,
  getNextPlayableItem,
  openResults,
  play,
  playMovieItem,
  positionOf,
  receivePlayback,
  receiveState,
  sendStart,
  setAudioOnly,
  setAutoPlayNext,
  setCrop,
  setQuality,
  setRate,
  skip,
  stopVideo,
  toBilibiliMediaSource,
  toggleAudioOnly,
  toggleCrop,
  useBilibili,
  useBilibiliSource,
} from './bilibili'
import { BilibiliApp } from './BilibiliApp'
import { NowPlayingBar } from './NowPlayingBar'
import { ProgressBar } from './Player'
import { SettingsMenu } from './player/SettingsMenu'
import { VideoCard } from './shared'
import { MineTab } from './tabs/MineTab'

describe('bilibili store & actions', () => {
  beforeEach(() => {
    clearFeedCache()
    useBilibili.setState({
      playback: null,
      current: null,
      queue: null,
      playing: false,
      open: false,
      returnToPlayer: false,
      tab: 'home',
      homeMode: 'recommend',
      mineSection: 'history',
      views: [],
      signedIn: false,
      signingIn: false,
      profile: null,
      confirmedBvid: null,
      hostReady: false,
      buffering: false,
      quality: 64,
      liveQuality: 150,
      rate: 1.0,
      audioOnly: false,
      crop: false,
      autoPlayNext: true,
      related: null,
      watched: [],
      hotSearches: [],
    })
  })

  it('asks and returns mock answers for movie, myBangumi, favorites folders, extended search, and channel sort', async () => {
    const movieAns = await ask({ ask: 'movie', seasonType: 1, order: 2, page: 1 })
    expect(movieAns.failed).toBeFalsy()
    expect(movieAns.movies?.length).toBeGreaterThan(0)

    const myBgmAns = await ask({ ask: 'myBangumi', followType: 0, page: 1 })
    expect(myBgmAns.movies?.length).toBeGreaterThan(0)
    expect(myBgmAns.movies?.[0].progressText).toBeTruthy()
    expect(myBgmAns.movies?.[0].lastEpId).toBeGreaterThan(0)

    const favAns = await ask({ ask: 'favorites', page: 1 })
    expect(favAns.folders?.length).toBeGreaterThan(1)
    expect(favAns.videos?.length).toBeGreaterThan(0)
    expect(favAns.mediaId).toBeGreaterThan(0)

    const bgmSearch = await ask({ ask: 'search', query: '鬼灭', filter: 'bangumi', page: 1 })
    expect(bgmSearch.movies?.length).toBeGreaterThan(0)

    const liveSearch = await ask({ ask: 'search', query: '欧卡', filter: 'live', page: 1 })
    expect(liveSearch.liveRooms?.length).toBeGreaterThan(0)

    const chPub = await ask({ ask: 'channel', mid: '2', order: 'pubdate', page: 1 })
    const chClick = await ask({ ask: 'channel', mid: '2', order: 'click', page: 1 })
    expect(chPub.videos?.length).toBeGreaterThan(0)
    expect(chClick.videos?.length).toBeGreaterThan(0)
  })

  it('sendStart does not collide with ask id 1 and stores separate VOD/live qualities', () => {
    const posted: unknown[] = []
    vi.stubGlobal('window', { chrome: { webview: { postMessage: (msg: unknown) => posted.push(msg) } } })
    sendStart()
    expect(posted).not.toContainEqual(
      expect.objectContaining({ command: expect.objectContaining({ action: 'ask', id: 1 }) }),
    )
    expect(posted).toContainEqual(
      expect.objectContaining({ command: expect.objectContaining({ action: 'audioOnly' }) }),
    )
    expect(posted).toContainEqual(expect.objectContaining({ command: expect.objectContaining({ action: 'crop' }) }))

    setQuality(80, false)
    setQuality(400, true)
    expect(useBilibili.getState().quality).toBe(80)
    expect(useBilibili.getState().liveQuality).toBe(400)
    vi.unstubAllGlobals()
  })

  it('play() posts audioOnly, crop, and quality preferences before play command', () => {
    const actions: string[] = []
    vi.stubGlobal('window', {
      chrome: {
        webview: {
          postMessage: (msg: { command?: { action?: string } }) => {
            if (msg?.command?.action) actions.push(msg.command.action)
          },
        },
      },
    })
    play({ bvid: 'BV1order', title: 'Order Test', author: 'UP', duration: 120 }, true)
    const audioIdx = actions.indexOf('audioOnly')
    const cropIdx = actions.indexOf('crop')
    const qIdx = actions.indexOf('quality')
    const playIdx = actions.indexOf('play')
    expect(audioIdx).toBeGreaterThanOrEqual(0)
    expect(cropIdx).toBeGreaterThanOrEqual(0)
    expect(qIdx).toBeGreaterThanOrEqual(0)
    expect(playIdx).toBeGreaterThan(audioIdx)
    expect(playIdx).toBeGreaterThan(cropIdx)
    expect(playIdx).toBeGreaterThan(qIdx)
    vi.unstubAllGlobals()
  })

  it('playMovieItem resumes from lastEpId and lastTime when present', () => {
    playMovieItem(
      {
        seasonId: 28243,
        title: '非自然死亡',
        epId: 284241,
        lastEpId: 284242,
        lastTime: 845,
        progressText: '看到第2集 14:05',
      },
      true,
    )
    const state = useBilibili.getState()
    expect(state.current?.epId).toBe(284242)
    expect(state.playback?.position).toBe(845)
  })

  it('stores user profile metadata including mid when receiveState updates login status', () => {
    receiveState(true, false, false, '卡车老司机', 'https://i0.hdslb.com/bfs/face/test.jpg', '8848')
    const state = useBilibili.getState()
    expect(state.signedIn).toBe(true)
    expect(state.signingIn).toBe(false)
    expect(state.profile?.mid).toBe('8848')
    expect(state.profile?.name).toBe('卡车老司机')
    expect(state.profile?.avatar).toContain('test.jpg')

    receiveState(false, false, false)
    expect(useBilibili.getState().profile).toBeNull()
  })

  it('stopVideo resets playback and playing state', () => {
    useBilibili.setState({
      playback: {
        bvid: 'BV1xx',
        title: 'Test',
        artist: 'UP',
        status: 'playing',
        position: 10,
        duration: 100,
        at: 0,
        wallAt: 0,
      },
      current: { bvid: 'BV1xx', title: 'Test', author: 'UP' },
      playing: true,
      open: true,
      hostReady: true,
      buffering: true,
    })
    stopVideo()
    const state = useBilibili.getState()
    expect(state.playback).toBeNull()
    expect(state.playing).toBe(false)
    expect(state.open).toBe(false)
    expect(state.current).toBeNull()
    expect(state.hostReady).toBe(false)
    expect(state.buffering).toBe(false)
  })

  it('clearWatched prevents active playback heartbeats from resurrecting the cleared video until a new play starts', () => {
    const videoA = { bvid: 'BV1dance', title: '一口气跳完2026年热门舞蹈！', author: '伢伢gagako', duration: 197 }
    const videoB = { bvid: 'BV1next', title: '下一个视频', author: 'UP', duration: 120 }
    play(videoA, false)
    receivePlayback({
      bvid: videoA.bvid,
      title: videoA.title,
      artist: videoA.author,
      status: 'playing',
      position: 36,
      duration: 197,
    })
    expect(useBilibili.getState().watched).toHaveLength(1)

    // User clicks 清除 while videoA continues playing in the mini bar.
    clearWatched()
    expect(useBilibili.getState().watched).toEqual([])

    // Subsequent playback heartbeats for the same video must NOT bring it back into 继续观看.
    receivePlayback({
      bvid: videoA.bvid,
      title: videoA.title,
      artist: videoA.author,
      status: 'playing',
      position: 38,
      duration: 197,
    })
    expect(useBilibili.getState().watched).toEqual([])

    // Playing a different video (or explicitly re-playing) resumes Continue Watching tracking normally.
    play(videoB, false)
    receivePlayback({
      bvid: videoB.bvid,
      title: videoB.title,
      artist: videoB.author,
      status: 'playing',
      position: 10,
      duration: 120,
    })
    expect(useBilibili.getState().watched.map((w) => w.video.bvid)).toEqual([videoB.bvid])
  })

  it('receivePlayback handles structured error payloads and stops playing state', () => {
    useBilibili.setState({ current: { bvid: 'live:1001', roomId: 1001, isLive: true, title: 'Room', author: 'Host' } })
    receivePlayback({
      bvid: 'live:1001',
      title: 'Room',
      artist: 'Host',
      status: 'error',
      errorCode: 'offline',
      error: '主播当前未开播',
      position: 0,
      duration: 0,
      isLive: true,
    })
    const state = useBilibili.getState()
    expect(state.playing).toBe(false)
    expect(state.buffering).toBe(false)
    expect(state.playback?.status).toBe('error')
    expect(state.playback?.errorCode).toBe('offline')
  })

  it('positionOf advances playback proportionally to playback rate', () => {
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(1000)
    useBilibili.setState({
      current: { bvid: 'BV1xx', title: 'Test', author: 'UP' },
      playing: true,
    })
    receivePlayback({
      bvid: 'BV1xx',
      title: 'Test',
      artist: 'UP',
      status: 'playing',
      position: 10,
      duration: 100,
      rate: 2.0,
    })

    const pos = positionOf(useBilibili.getState().playback, 3500)
    expect(pos).toBeCloseTo(15.0, 1)

    setRate(1.5)
    expect(useBilibili.getState().rate).toBe(1.5)
    now.mockRestore()
  })

  it('setAudioOnly, toggleAudioOnly, setCrop, toggleCrop, and setAutoPlayNext update persisted preferences', () => {
    setAudioOnly(true)
    expect(useBilibili.getState().audioOnly).toBe(true)
    toggleAudioOnly()
    expect(useBilibili.getState().audioOnly).toBe(false)

    setCrop(true)
    expect(useBilibili.getState().crop).toBe(true)
    toggleCrop()
    expect(useBilibili.getState().crop).toBe(false)

    setAutoPlayNext(false)
    expect(useBilibili.getState().autoPlayNext).toBe(false)
  })

  it('switching from audio-only back to video resets hostReady and ignores stale audio-only ready reports', () => {
    const postMessage = vi.fn()
    vi.stubGlobal('window', { chrome: { webview: { postMessage } } })
    try {
      useBilibili.setState({
        current: { bvid: 'BV1audio', title: 'Audio to Video', author: 'UP', duration: 200 },
        confirmedBvid: 'BV1audio',
        audioOnly: true,
        hostReady: true,
        buffering: false,
        playback: {
          bvid: 'BV1audio',
          title: 'Audio to Video',
          artist: 'UP',
          duration: 200,
          position: 95,
          status: 'playing',
          audioOnly: true,
          ready: true,
          at: performance.now(),
          wallAt: Date.now(),
        },
        playing: true,
      })

      setAudioOnly(false)
      expect(useBilibili.getState().audioOnly).toBe(false)
      expect(useBilibili.getState().hostReady).toBe(false)
      expect(useBilibili.getState().buffering).toBe(true)

      // Stale in-flight playback report from the old audio-only stream must not prematurely reveal video
      receivePlayback({
        bvid: 'BV1audio',
        title: 'Audio to Video',
        artist: 'UP',
        duration: 200,
        position: 96,
        status: 'playing',
        audioOnly: true,
        ready: true,
        buffering: false,
      })
      expect(useBilibili.getState().hostReady).toBe(false)
      expect(useBilibili.getState().playback?.audioOnly).toBe(false)

      // Once the rebuilt video stream reports ready with audioOnly=false, hostReady flips true
      receivePlayback({
        bvid: 'BV1audio',
        title: 'Audio to Video',
        artist: 'UP',
        duration: 200,
        position: 96,
        status: 'playing',
        audioOnly: false,
        ready: true,
        buffering: false,
      })
      expect(useBilibili.getState().hostReady).toBe(true)
      expect(useBilibili.getState().buffering).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('resumes saved progress from watched/cloud history while restarting finished videos from 0', () => {
    play({ bvid: 'BV1prog', title: 'Resume test', author: 'UP', duration: 300, progress: 120 }, true)
    expect(useBilibili.getState().playback?.position).toBe(120)

    play({ bvid: 'BV1done', title: 'Finished test', author: 'UP', duration: 300, progress: 295 }, true)
    expect(useBilibili.getState().playback?.position).toBe(0)
  })

  it('openResults replaces top results view in-place across all 4 search filters', () => {
    openResults('欧卡', 'videos', 'totalrank')
    expect(useBilibili.getState().views).toHaveLength(1)
    openResults('欧卡', 'bangumi', 'totalrank')
    expect(useBilibili.getState().views).toHaveLength(1)
    expect(useBilibili.getState().views[0]).toMatchObject({ kind: 'results', filter: 'bangumi' })
    openResults('欧卡', 'live', 'totalrank')
    expect(useBilibili.getState().views).toHaveLength(1)
    expect(useBilibili.getState().views[0]).toMatchObject({ kind: 'results', filter: 'live' })
  })

  it('resolves next playable item across pages, bangumi episodes, and related videos', () => {
    const v = { bvid: 'BV1p', title: 'Multi-P', author: 'UP', duration: 200 }
    useBilibili.setState({
      current: v,
      queue: {
        kind: 'pages',
        video: v,
        page: 1,
        pages: [
          { cid: 1, page: 1, part: 'Part 1', duration: 100 },
          { cid: 2, page: 2, part: 'Part 2', duration: 100 },
        ],
      },
    })
    expect(getNextPlayableItem()).toEqual({ kind: 'page', label: 'P2 Part 2', page: 2 })

    useBilibili.setState({
      queue: {
        kind: 'episodes',
        video: v,
        epId: 10,
        seasonId: 1,
        episodes: [
          { epId: 10, cid: 100, title: '第1集', duration: 1200 },
          { epId: 11, cid: 101, title: '第2集', longTitle: '旅程', duration: 1200 },
        ],
      },
    })
    expect(getNextPlayableItem()).toEqual({ kind: 'episode', label: '第2集 旅程', epId: 11 })
  })

  it('skips related/watched videos while preserving background open state and ignoring live streams', () => {
    const first = { bvid: 'BV1first', title: 'First video', author: 'UP1', duration: 200 }
    const second = { bvid: 'BV1second', title: 'Second video', author: 'UP2', duration: 180 }

    play(first, false)
    useBilibili.setState({ related: [second] })
    expect(skip(1)).toBe(true)
    expect(useBilibili.getState().current?.bvid).toBe('BV1second')
    expect(useBilibili.getState().open).toBe(false)

    expect(skip(-1)).toBe(true)
    expect(useBilibili.getState().current?.bvid).toBe('BV1first')
    expect(useBilibili.getState().open).toBe(false)

    play({ bvid: 'live:999', roomId: 999, isLive: true, title: 'Live room', author: 'Host' }, false)
    expect(skip(1)).toBe(false)
    expect(skip(-1)).toBe(false)
    expect(useBilibili.getState().current?.bvid).toBe('live:999')
  })

  it('exposes real positionMs, wallAt, and audioOnly in MediaSource for Dashboard/Cluster sync', () => {
    const mapped = toBilibiliMediaSource({
      title: 'Sync Title',
      artist: 'Sync UP',
      status: 'playing',
      position: 55.5,
      duration: 180,
      wallAt: 1700000000000,
      isLive: false,
    })
    expect(mapped.source.positionMs).toBe(55500)
    expect(mapped.source.positionAt).toBe(1700000000000)
    expect(mapped.source.durationMs).toBe(180000)
    expect(mapped.source.live).toBe(false)

    useBilibili.setState({
      audioOnly: true,
      playback: {
        bvid: 'BV1sync',
        title: 'Sync Title',
        artist: 'Sync UP',
        status: 'playing',
        position: 55.5,
        duration: 180,
        at: 1000,
        wallAt: 1700000000000,
        isLive: false,
        audioOnly: true,
      },
    })
    function Harness() {
      const data = useBilibiliSource()
      return createElement('div', {
        'data-position-ms': data?.source.positionMs,
        'data-position-at': data?.source.positionAt,
        'data-audio-only': String(data?.audioOnly),
      })
    }
    const html = renderToStaticMarkup(createElement(Harness))
    expect(html).toContain('data-position-ms="55500"')
    expect(html).toContain('data-position-at="1700000000000"')
    expect(html).toContain('data-audio-only="true"')
  })
})

describe('bilibili UI structure', () => {
  it('renders single-row CarPlay top bar with 4 tabs and search/refresh icon controls', () => {
    const html = renderToStaticMarkup(createElement(BilibiliApp))
    expect(html).toContain('role="tablist"')
    expect(html).toContain('首页')
    expect(html).toContain('影视')
    expect(html).toContain('直播')
    expect(html).toContain('我的')
    expect(html).toContain('aria-label="搜索哔哩哔哩"')
    expect(html).toContain('aria-label="刷新当前频道"')
    expect(html).toContain('个性推荐')
    expect(html).toContain('热门榜')
    expect(html).toContain('关注更新')
  })

  it('renders MineTab with 4 sections (观看历史, 稍后再看, 收藏夹, 追番追剧) without duplicate profile header', () => {
    const signedOutHtml = renderToStaticMarkup(createElement(MineTab, { signedIn: false, refreshKey: 0 }))
    expect(signedOutHtml).toContain('本机观看记录')
    expect(signedOutHtml).toContain('扫码登录')

    useBilibili.setState({ profile: { mid: '100', name: '测试司机', avatar: null } })
    const signedInHtml = renderToStaticMarkup(createElement(MineTab, { signedIn: true, refreshKey: 0 }))
    expect(signedInHtml).toContain('观看历史')
    expect(signedInHtml).toContain('稍后再看')
    expect(signedInHtml).toContain('收藏夹')
    expect(signedInHtml).toContain('追番追剧')
    expect(signedInHtml).not.toContain('bili-mine-header')
  })

  it('renders static-cover NowPlayingBar without VideoHole and shows audio-only indicator when enabled', () => {
    useBilibili.setState({
      open: false,
      playing: true,
      audioOnly: true,
      playback: {
        bvid: 'BV1mini',
        title: '长途车载电台',
        artist: '音乐车道',
        status: 'playing',
        position: 10,
        duration: 300,
        at: 0,
      },
    })
    const html = renderToStaticMarkup(createElement(NowPlayingBar))
    expect(html).toContain('长途车载电台')
    expect(html).toContain('听视频 · 音乐车道')
  })

  it('renders SettingsMenu with crop fill toggle and no danmaku controls', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsMenu, { currentQuality: 80, currentRate: 1.0, isLive: false, onClose: () => {} }),
    )
    expect(html).toContain('画面铺满裁剪')
    expect(html).toContain('自动连播下一集')
    expect(html).not.toContain('弹幕')
  })

  it('renders semantic article cards with stretched trigger, sibling author link, and no-referrer images', () => {
    const html = renderToStaticMarkup(
      createElement(VideoCard, {
        video: {
          bvid: 'BV1mock001',
          title: '美国西部卡车模拟器沉浸式夜驾体验',
          author: '卡车老司机',
          mid: '1001',
          duration: 320,
          progress: 90,
          artwork: 'https://i0.hdslb.com/bfs/archive/mock.jpg',
        },
      }),
    )
    expect(html.startsWith('<article')).toBe(true)
    expect(html).toContain('class="bili-card-trigger"')
    expect(html).toContain('class="bili-author-link"')
    expect(html).toContain('referrerPolicy="no-referrer"')
    expect(html).toContain('续播 1:30')
  })

  it('never declares visibility: visible in stylesheets so .carplay.watching hides the app cleanly during fullscreen playback', () => {
    const allCss = [tokensCss, layoutCss, cardsCss, viewsCss, playerCss].join('\n')
    expect(allCss).not.toMatch(/visibility\s*:\s*visible/i)
  })

  it('renders ProgressBar with accessible slider semantics and drag isolation', () => {
    const html = renderToStaticMarkup(createElement(ProgressBar, { onTouch: () => {} }))
    expect(html).toContain('role="slider"')
    expect(html).toContain('data-own-drag=""')
  })

  it('preserves playback.qualities across subsequent timeupdate reports that omit qualities', () => {
    useBilibili.setState({ current: { bvid: 'BV1q', title: 'Quality Test', author: 'UP' }, playing: true })
    const list = [
      { quality: 116, label: '1080P 60帧' },
      { quality: 80, label: '1080P 高清' },
      { quality: 64, label: '720P 高清' },
    ]
    receivePlayback({
      bvid: 'BV1q',
      title: 'Quality Test',
      artist: 'UP',
      status: 'playing',
      position: 5,
      duration: 120,
      quality: 64,
      qualities: list,
      engine: 'mse',
    })
    expect(useBilibili.getState().playback?.qualities).toEqual(list)

    receivePlayback({
      bvid: 'BV1q',
      title: 'Quality Test',
      artist: 'UP',
      status: 'playing',
      position: 10,
      duration: 120,
      quality: 80,
    })
    expect(useBilibili.getState().playback?.qualities).toEqual(list)
    expect(useBilibili.getState().playback?.quality).toBe(80)
    expect(useBilibili.getState().playback?.engine).toBe('mse')
  })
})

function buildMockSidxBox(segments: Array<{ size: number; durationSec: number }>, timescale = 1000): ArrayBuffer {
  const headerAndFixed = 8 + 4 + 4 + 4 + 4 + 4 + 4
  const totalSize = headerAndFixed + segments.length * 12
  const buf = new ArrayBuffer(totalSize)
  const view = new DataView(buf)
  view.setUint32(0, totalSize)
  view.setUint8(4, 's'.charCodeAt(0))
  view.setUint8(5, 'i'.charCodeAt(0))
  view.setUint8(6, 'd'.charCodeAt(0))
  view.setUint8(7, 'x'.charCodeAt(0))
  view.setUint32(8, 0)
  view.setUint32(12, 1)
  view.setUint32(16, timescale)
  view.setUint32(20, 0)
  view.setUint32(24, 0)
  view.setUint16(28, 0)
  view.setUint16(30, segments.length)
  let off = 32
  for (const seg of segments) {
    view.setUint32(off, seg.size & 0x7fffffff)
    view.setUint32(off + 4, Math.round(seg.durationSec * timescale))
    view.setUint32(off + 8, 0)
    off += 12
  }
  return buf
}

describe('bilibili pure MSE/HLS runtime, audio-only mode, error reporting, and heartbeat', () => {
  it('supports quality hot-swap, true audio-only DASH mode, offline live error, WebP thumbnails, and cloud heartbeat', async () => {
    vi.useFakeTimers()
    try {
      const posted: Array<{
        type: string
        playback?: {
          quality?: number
          qualities?: Array<{ quality: number }>
          engine?: string
          status?: string
          errorCode?: string | null
          audioOnly?: boolean
          ready?: boolean
          position?: number
        }
      }> = []
      const fetchedUrls: string[] = []
      const sidxBuf = buildMockSidxBox([
        { size: 1000, durationSec: 10 },
        { size: 1000, durationSec: 10 },
        { size: 1000, durationSec: 10 },
        { size: 1000, durationSec: 10 },
        { size: 1000, durationSec: 10 },
      ])

      class FakeSourceBuffer {
        updating = false
        appended = 0
        removed = 0
        private readonly owner: FakeMediaSource
        private listeners = new Map<string, Set<() => void>>()
        buffered = {
          length: 1,
          start: () => 0,
          end: () => 25,
        }
        constructor(owner: FakeMediaSource) {
          this.owner = owner
        }
        addEventListener(evt: string, fn: () => void) {
          if (!this.listeners.has(evt)) this.listeners.set(evt, new Set())
          this.listeners.get(evt)!.add(fn)
        }
        removeEventListener(evt: string, fn: () => void) {
          this.listeners.get(evt)?.delete(fn)
        }
        private emitEnd() {
          queueMicrotask(() => {
            this.updating = false
            for (const fn of [...(this.listeners.get('updateend') ?? [])]) fn()
          })
        }
        appendBuffer() {
          this.owner.hasAppendedInit = true
          this.updating = true
          this.appended++
          this.emitEnd()
        }
        remove() {
          this.updating = true
          this.removed++
          this.emitEnd()
        }
      }

      const createdMediaSources: FakeMediaSource[] = []
      class FakeMediaSource {
        static isTypeSupported = () => true
        readyState = 'open'
        duration = 0
        hasAppendedInit = false
        sourceBuffers: FakeSourceBuffer[] = []
        addedMimes: string[] = []
        private listeners = new Map<string, Set<() => void>>()
        constructor() {
          createdMediaSources.push(this)
          queueMicrotask(() => {
            for (const fn of [...(this.listeners.get('sourceopen') ?? [])]) fn()
          })
        }
        addEventListener(evt: string, fn: () => void) {
          if (!this.listeners.has(evt)) this.listeners.set(evt, new Set())
          this.listeners.get(evt)!.add(fn)
        }
        removeEventListener(evt: string, fn: () => void) {
          this.listeners.get(evt)?.delete(fn)
        }
        addSourceBuffer(mime: string) {
          // Enforce Chromium ChunkDemuxer rule: no addSourceBuffer after init segment appended
          if (this.hasAppendedInit) {
            throw new Error(
              "Failed to execute 'addSourceBuffer' on 'MediaSource': This MediaSource has reached the limit of SourceBuffer objects it can handle.",
            )
          }
          this.addedMimes.push(mime)
          const sb = new FakeSourceBuffer(this)
          this.sourceBuffers.push(sb)
          return sb
        }
        endOfStream() {
          this.readyState = 'ended'
        }
      }

      const hlsLoads: string[] = []
      let hlsDestroyed = 0
      class FakeHls {
        static isSupported = () => true
        static Events = { ERROR: 'hlsError' }
        static ErrorTypes = { NETWORK_ERROR: 'net', MEDIA_ERROR: 'media' }
        on() {}
        loadSource(url: string) {
          hlsLoads.push(url)
        }
        attachMedia() {}
        startLoad() {}
        destroy() {
          hlsDestroyed++
        }
      }

      const videoListeners = new Map<string, Set<() => void>>()
      let videoCreateCount = 0
      let videoFrameCallbacks: Array<() => void> = []
      const fakeVideo = {
        id: 'wp-bilibili-video',
        src: '',
        currentTime: 0,
        duration: 50,
        paused: false,
        ended: false,
        readyState: 4,
        videoWidth: 854,
        videoHeight: 480,
        width: 0,
        height: 0,
        offsetWidth: 1280,
        volume: 1,
        playbackRate: 1,
        playsInline: true,
        attrs: new Map<string, string>(),
        getAttribute(k: string) {
          return this.attrs.get(k) ?? null
        },
        setAttribute(k: string, v: string) {
          this.attrs.set(k, v)
        },
        removeAttribute(k: string) {
          if (k === 'src') this.src = ''
          this.attrs.delete(k)
        },
        addEventListener(evt: string, fn: () => void) {
          if (!videoListeners.has(evt)) videoListeners.set(evt, new Set())
          videoListeners.get(evt)!.add(fn)
        },
        requestVideoFrameCallback(cb: () => void) {
          videoFrameCallbacks.push(cb)
        },
        play: () => Promise.resolve(),
        pause() {
          this.paused = true
        },
        load() {},
        remove() {
          if (this.id) elementsById.delete(this.id)
        },
      }

      const elementsById = new Map<string, unknown>()
      const fakeDocument = {
        cookie: 'DedeUserID=42; bili_jct=mockcsrf',
        head: { appendChild: (el: { id?: string }) => el.id && elementsById.set(el.id, el) },
        body: { appendChild: (el: { id?: string }) => el.id && elementsById.set(el.id, el) },
        documentElement: { classList: { toggle() {} } },
        getElementById: (id: string) => elementsById.get(id) ?? null,
        createElement: (tag: string) => {
          if (tag === 'video') {
            videoCreateCount++
            return fakeVideo
          }
          return { id: '', textContent: '' }
        },
        addEventListener() {},
      }

      const fakeWindow: Record<string, unknown> = {
        innerWidth: 1280,
        innerHeight: 720,
        requestAnimationFrame: (cb: () => void) => cb(),
        chrome: {
          webview: {
            postMessage: (msg: {
              type: string
              playback?: {
                quality?: number
                qualities?: Array<{ quality: number }>
                engine?: string
                status?: string
                errorCode?: string | null
                audioOnly?: boolean
                ready?: boolean
                position?: number
              }
            }) => {
              posted.push(msg)
            },
            addEventListener() {},
          },
        },
        Hls: FakeHls,
      }
      fakeWindow.top = fakeWindow

      const fakeFetch = vi.fn(async (url: string, init?: { signal?: AbortSignal }) => {
        if (init?.signal?.aborted) {
          const err = new Error('Aborted')
          err.name = 'AbortError'
          throw err
        }
        fetchedUrls.push(url)
        if (url.includes('/x/web-interface/nav')) {
          return { ok: true, json: async () => ({ code: 0, data: { isLogin: true, mid: 42, uname: 'Driver' } }) }
        }
        if (url.includes('/x/click-interface/web/heartbeat')) {
          return { ok: true, json: async () => ({ code: 0 }) }
        }
        if (url.includes('/x/web-interface/view')) {
          return {
            ok: true,
            json: async () => ({
              code: 0,
              data: {
                aid: 98765,
                bvid: 'BV1testQ',
                cid: 123,
                title: 'Test Q',
                pic: 'https://i0.hdslb.com/bfs/archive/cover.jpg',
                duration: 50,
                owner: { name: 'UP', mid: 1 },
                pages: [{ cid: 123, page: 1, part: 'P1', duration: 50 }],
              },
            }),
          }
        }
        if (url.includes('/x/player/wbi/playurl') || url.includes('/x/player/playurl')) {
          return {
            ok: true,
            json: async () => ({
              code: 0,
              data: {
                accept_quality: [116, 80, 64],
                accept_description: ['1080P 60帧', '1080P 高清', '720P 高清'],
                dash: {
                  duration: 50,
                  video: [
                    {
                      id: 116,
                      codecid: 12,
                      codecs: 'hev1.1.6.L120.90',
                      mimeType: 'video/mp4',
                      baseUrl: 'https://cdn.example/v116.m4s',
                      SegmentBase: { Initialization: '0-99', indexRange: '100-199' },
                    },
                    {
                      id: 80,
                      codecid: 7,
                      codecs: 'avc1.640028',
                      mimeType: 'video/mp4',
                      baseUrl: 'https://cdn.example/v80.m4s',
                      SegmentBase: { Initialization: '0-99', indexRange: '100-199' },
                    },
                    {
                      id: 64,
                      codecid: 7,
                      codecs: 'avc1.64001f',
                      mimeType: 'video/mp4',
                      baseUrl: 'https://cdn.example/v64.m4s',
                      SegmentBase: { Initialization: '0-99', indexRange: '100-199' },
                    },
                  ],
                  audio: [
                    {
                      id: 30280,
                      codecs: 'mp4a.40.2',
                      mimeType: 'audio/mp4',
                      baseUrl: 'https://cdn.example/a30280.m4s',
                      SegmentBase: { Initialization: '0-99', indexRange: '100-199' },
                    },
                  ],
                },
              },
            }),
          }
        }
        if (url.includes('getInfoByRoom')) {
          const isOffline = url.includes('room_id=888')
          return {
            ok: true,
            json: async () => ({
              code: 0,
              data: {
                room_info: { title: isOffline ? 'Offline Room' : 'Live Room', live_status: isOffline ? 0 : 1 },
                anchor_info: { base_info: { uname: 'Host', uid: 9 } },
              },
            }),
          }
        }
        if (url.includes('getRoomPlayInfo')) {
          const qnMatch = url.match(/qn=(\d+)/)
          const qn = qnMatch ? qnMatch[1] : '150'
          return {
            ok: true,
            json: async () => ({
              code: 0,
              data: {
                playurl_info: {
                  playurl: {
                    g_qn_desc: [
                      { qn: 400, desc: '蓝光' },
                      { qn: 150, desc: '高清' },
                    ],
                    stream: [
                      {
                        protocol_name: 'http_hls',
                        format: [
                          {
                            format_name: 'fmp4',
                            codec: [
                              {
                                codec_name: 'avc',
                                base_url: `/live_${qn}.m3u8`,
                                url_info: [{ host: 'https://live-cdn.example', extra: '' }],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            }),
          }
        }
        if (url.endsWith('.m4s')) {
          return { ok: true, status: 206, arrayBuffer: async () => sidxBuf }
        }
        return { ok: true, json: async () => ({}) }
      })

      const fakeLocation = { hostname: 'www.bilibili.com', pathname: '/', search: '' }
      const runner = new Function(
        'window',
        'document',
        'location',
        'fetch',
        'MediaSource',
        'URL',
        [bilibiliWbi, bilibiliApi, bilibiliMse, bilibiliController].join('\n'),
      )
      runner(fakeWindow, fakeDocument, fakeLocation, fakeFetch, FakeMediaSource, {
        createObjectURL: () => 'blob:https://www.bilibili.com/mock',
        revokeObjectURL() {},
      })

      const ns = fakeWindow.__wpBili as { formatPic: (url: string, variant?: string) => string }
      expect(ns.formatPic('https://i0.hdslb.com/bfs/archive/a.jpg', 'thumb')).toBe(
        'https://i0.hdslb.com/bfs/archive/a.jpg@480w_270h_1c.webp',
      )
      expect(ns.formatPic('https://i0.hdslb.com/bfs/bangumi/b.png', 'poster')).toBe(
        'https://i0.hdslb.com/bfs/bangumi/b.png@300w_400h_1c.webp',
      )

      const sendCmd = fakeWindow.westplayBilibiliCommand as (cmd: Record<string, unknown>) => void
      expect(typeof sendCmd).toBe('function')

      const flushAsync = async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve()
      }

      // 1. Start VOD at 64 (720P avc1)
      sendCmd({ action: 'quality', quality: 64, isLive: false })
      sendCmd({ action: 'play', video: { bvid: 'BV1testQ', title: 'Test Q', author: 'UP', duration: 50 }, page: 1 })
      await flushAsync()

      expect(fetchedUrls.some((u) => u.includes('v64.m4s'))).toBe(true)
      expect(createdMediaSources).toHaveLength(1)
      expect(createdMediaSources[0].addedMimes).toHaveLength(2)

      // 2. Same-codec hot-swap: 64 (avc1) -> 80 (avc1)
      fakeVideo.currentTime = 5
      sendCmd({ action: 'quality', quality: 80, isLive: false })
      await flushAsync()

      expect(createdMediaSources).toHaveLength(1)
      expect(createdMediaSources[0].sourceBuffers[0].removed).toBeGreaterThan(0)
      expect(fetchedUrls.some((u) => u.includes('v80.m4s'))).toBe(true)

      const v80CountBeforeTimer = fetchedUrls.filter((u) => u.includes('v80.m4s')).length
      fakeVideo.currentTime = 25
      vi.advanceTimersByTime(600)
      await flushAsync()
      expect(fetchedUrls.filter((u) => u.includes('v80.m4s')).length).toBeGreaterThan(v80CountBeforeTimer)

      // 3. Switch to True Audio-Only DASH mode: rebuilds MediaSource with ONLY audio track (no video SourceBuffer!)
      const videoFetchesBeforeAudioOnly = fetchedUrls.filter((u) => u.includes('/v')).length
      fakeVideo.videoWidth = 0
      fakeVideo.videoHeight = 0
      sendCmd({ action: 'audioOnly', on: true })
      await flushAsync()
      expect(createdMediaSources).toHaveLength(2)
      expect(createdMediaSources[1].addedMimes).toHaveLength(1)
      expect(createdMediaSources[1].addedMimes[0]).toContain('audio/mp4')
      expect(fetchedUrls.filter((u) => u.includes('/v')).length).toBe(videoFetchesBeforeAudioOnly)
      const audioOnlyReport = posted.filter((m) => m.type === 'playback').at(-1)?.playback
      expect(audioOnlyReport?.audioOnly).toBe(true)
      expect(audioOnlyReport?.ready).toBe(true)

      // 4. Pause triggers cloud heartbeat when signed in
      sendCmd({ action: 'pause' })
      await flushAsync()
      expect(fetchedUrls.some((u) => u.includes('/x/click-interface/web/heartbeat'))).toBe(true)

      // 5. Switch back to video mode: recreates <video>, preserves position, and withholds ready until first video frame paints
      const createsBeforeVideoSwitch = videoCreateCount
      videoFrameCallbacks = []
      fakeVideo.currentTime = 25
      fakeVideo.paused = false
      fakeVideo.videoWidth = 854
      fakeVideo.videoHeight = 480
      sendCmd({ action: 'audioOnly', on: false })
      await flushAsync()
      expect(createdMediaSources).toHaveLength(3)
      expect(createdMediaSources[2].addedMimes).toHaveLength(2)
      expect(videoCreateCount).toBeGreaterThan(createsBeforeVideoSwitch)
      const beforeFirstFrame = posted.filter((m) => m.type === 'playback').at(-1)?.playback
      expect(beforeFirstFrame?.audioOnly).toBe(false)
      expect(beforeFirstFrame?.ready).toBe(false)
      expect(beforeFirstFrame?.position).toBe(25)
      expect(videoFrameCallbacks.length).toBeGreaterThan(0)
      videoFrameCallbacks.shift()?.()
      const afterFirstFrame = posted.filter((m) => m.type === 'playback').at(-1)?.playback
      expect(afterFirstFrame?.ready).toBe(true)

      // Cross-codec quality switch: 80 -> 116 (hev1)
      sendCmd({ action: 'quality', quality: 116, isLive: false })
      await flushAsync()
      expect(createdMediaSources).toHaveLength(4)
      expect(fetchedUrls.some((u) => u.includes('v116.m4s'))).toBe(true)

      // 6. Live HLS quality switch: 150 -> 400
      sendCmd({ action: 'quality', quality: 150, isLive: true })
      sendCmd({ action: 'play', video: { bvid: 'live:777', roomId: 777, isLive: true, title: 'Live', author: 'Host' } })
      await flushAsync()
      expect(hlsLoads.at(-1)).toContain('live_150.m3u8')

      sendCmd({ action: 'quality', quality: 400, isLive: true })
      await flushAsync()
      expect(hlsDestroyed).toBeGreaterThanOrEqual(1)
      expect(hlsLoads.at(-1)).toContain('live_400.m3u8')

      // 7. Offline live room emits structured offline error without calling hls.js
      const hlsLoadsBeforeOffline = hlsLoads.length
      sendCmd({
        action: 'play',
        video: { bvid: 'live:888', roomId: 888, isLive: true, title: 'Offline', author: 'Host' },
      })
      await flushAsync()
      expect(hlsLoads.length).toBe(hlsLoadsBeforeOffline)
      const offlineMsg = posted.filter((m) => m.type === 'playback').at(-1)?.playback
      expect(offlineMsg?.status).toBe('error')
      expect(offlineMsg?.errorCode).toBe('offline')
    } finally {
      vi.useRealTimers()
    }
  })
})
