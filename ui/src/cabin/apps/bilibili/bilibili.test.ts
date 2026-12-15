import { createElement, useSyncExternalStore } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator, StoreApi } from 'zustand/vanilla'
import { createStore } from 'zustand/vanilla'
import bilibiliApi from '../../../../../crates/host/src/bilibili/api.js?raw'
import bilibiliController from '../../../../../crates/host/src/bilibili/controller.js?raw'
import bilibiliMse from '../../../../../crates/host/src/bilibili/mse_player.js?raw'
import bilibiliWbi from '../../../../../crates/host/src/bilibili/wbi.js?raw'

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
  getNextPlayableItem,
  openResults,
  play,
  positionOf,
  receivePlayback,
  receiveState,
  sendStart,
  setAutoPlayNext,
  setDanmaku,
  setQuality,
  skip,
  stopVideo,
  toggleDanmaku,
  toBilibiliMediaSource,
  useBilibili,
  useBilibiliSource,
} from './bilibili'
import { BilibiliApp } from './BilibiliApp'
import { ProgressBar } from './Player'
import { VideoCard } from './shared'
import { MineTab } from './tabs/MineTab'

describe('bilibili store & actions', () => {
  beforeEach(() => {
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
      danmaku: false,
      autoPlayNext: true,
      related: null,
      watched: [],
      hotSearches: [],
    })
  })

  it('asks and returns mock answers for movie, hotSearch, history, watchLater, favorites, and bangumiDetail', async () => {
    const movieAns = await ask({ ask: 'movie', seasonType: 1, order: 2, page: 1 })
    expect(movieAns.failed).toBeFalsy()
    expect(movieAns.movies?.length).toBeGreaterThan(0)

    const hotAns = await ask({ ask: 'hotSearch' })
    expect(hotAns.hotSearches?.length).toBeGreaterThan(0)

    const histAns = await ask({ ask: 'history' })
    expect(histAns.videos?.length).toBeGreaterThan(0)
    expect(histAns.videos?.[0].progress).toBeGreaterThan(0)

    const wlAns = await ask({ ask: 'watchLater' })
    expect(wlAns.videos?.length).toBeGreaterThan(0)

    const favAns = await ask({ ask: 'favorites' })
    expect(favAns.videos?.length).toBeGreaterThan(0)
    expect(favAns.mediaId).toBeGreaterThan(0)

    const bgmAns = await ask({ ask: 'bangumiDetail', seasonId: 28243 })
    expect(bgmAns.episodes?.length).toBeGreaterThan(1)
  })

  it('sendStart does not collide with ask id 1 and stores separate VOD/live qualities', () => {
    const posted: unknown[] = []
    vi.stubGlobal('window', { chrome: { webview: { postMessage: (msg: unknown) => posted.push(msg) } } })
    sendStart()
    expect(posted).not.toContainEqual(
      expect.objectContaining({ command: expect.objectContaining({ action: 'ask', id: 1 }) }),
    )

    setQuality(80, false)
    setQuality(400, true)
    expect(useBilibili.getState().quality).toBe(80)
    expect(useBilibili.getState().liveQuality).toBe(400)
    vi.unstubAllGlobals()
  })

  it('play() posts danmaku and quality preferences before play command', () => {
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
    const dmIdx = actions.indexOf('danmaku')
    const qIdx = actions.indexOf('quality')
    const playIdx = actions.indexOf('play')
    expect(dmIdx).toBeGreaterThanOrEqual(0)
    expect(qIdx).toBeGreaterThanOrEqual(0)
    expect(playIdx).toBeGreaterThan(dmIdx)
    expect(playIdx).toBeGreaterThan(qIdx)
    vi.unstubAllGlobals()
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

  it('receivePlayback ignores paused state without current video and stores real position + wallAt', () => {
    receivePlayback({
      bvid: 'BV1xx',
      title: 'Test',
      artist: 'UP',
      status: 'paused',
      position: 0,
      duration: 100,
    })
    expect(useBilibili.getState().playback).toBeNull()

    useBilibili.setState({ current: { bvid: 'BV1xx', title: 'Test', author: 'UP' }, playing: true, open: true })
    receivePlayback({
      bvid: 'BV1xx',
      title: 'Test',
      artist: 'UP',
      status: 'playing',
      position: 42,
      duration: 100,
      ready: true,
      buffering: false,
      engine: 'mse',
    })
    const state = useBilibili.getState()
    expect(state.confirmedBvid).toBe('BV1xx')
    expect(state.hostReady).toBe(true)
    expect(state.playback?.position).toBe(42)
    expect(state.playback?.wallAt).toBeGreaterThan(0)
    expect(state.playback?.engine).toBe('mse')

    receivePlayback(null)
    expect(useBilibili.getState().playback).toBeNull()
  })

  it('positionOf advances playback linearly when playing', () => {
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
    })

    const pos = positionOf(useBilibili.getState().playback, 3500)
    expect(pos).toBeCloseTo(12.5, 1)
    now.mockRestore()
  })

  it('setDanmaku, toggleDanmaku, and setAutoPlayNext update persisted preferences', () => {
    setDanmaku(true)
    expect(useBilibili.getState().danmaku).toBe(true)
    toggleDanmaku()
    expect(useBilibili.getState().danmaku).toBe(false)
    setAutoPlayNext(false)
    expect(useBilibili.getState().autoPlayNext).toBe(false)
  })

  it('resumes saved progress from watched/cloud history while restarting finished videos from 0', () => {
    play({ bvid: 'BV1prog', title: 'Resume test', author: 'UP', duration: 300, progress: 120 }, true)
    expect(useBilibili.getState().playback?.position).toBe(120)

    play({ bvid: 'BV1done', title: 'Finished test', author: 'UP', duration: 300, progress: 295 }, true)
    expect(useBilibili.getState().playback?.position).toBe(0)
  })

  it('openResults replaces top results view in-place when switching filter or sort order', () => {
    openResults('欧卡', 'videos', 'totalrank')
    expect(useBilibili.getState().views).toHaveLength(1)
    openResults('欧卡', 'videos', 'click')
    expect(useBilibili.getState().views).toHaveLength(1)
    expect(useBilibili.getState().views[0]).toMatchObject({ kind: 'results', order: 'click' })
    openResults('欧卡', 'users', 'click')
    expect(useBilibili.getState().views).toHaveLength(1)
    expect(useBilibili.getState().views[0]).toMatchObject({ kind: 'results', filter: 'users' })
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

  it('exposes real positionMs and wallAt in MediaSource for Dashboard/Cluster sync', () => {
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
      },
    })
    function Harness() {
      const data = useBilibiliSource()
      return createElement('div', {
        'data-position-ms': data?.source.positionMs,
        'data-position-at': data?.source.positionAt,
      })
    }
    const html = renderToStaticMarkup(createElement(Harness))
    expect(html).toContain('data-position-ms="55500"')
    expect(html).toContain('data-position-at="1700000000000"')
  })
})

describe('bilibili UI structure', () => {
  it('renders 4 driving-first navigation tabs (首页, 影视, 直播, 我的)', () => {
    const html = renderToStaticMarkup(createElement(BilibiliApp))
    expect(html).toContain('role="tablist"')
    expect(html).toContain('首页')
    expect(html).toContain('影视')
    expect(html).toContain('直播')
    expect(html).toContain('我的')
    expect(html).toContain('个性推荐')
    expect(html).toContain('热门榜')
    expect(html).toContain('关注更新')
  })

  it('renders MineTab properly in both signed-out and signed-in states', () => {
    const signedOutHtml = renderToStaticMarkup(createElement(MineTab, { signedIn: false, refreshKey: 0 }))
    expect(signedOutHtml).toContain('本机观看记录')
    expect(signedOutHtml).toContain('扫码登录')

    useBilibili.setState({ profile: { mid: '100', name: '测试司机', avatar: null } })
    const signedInHtml = renderToStaticMarkup(createElement(MineTab, { signedIn: true, refreshKey: 0 }))
    expect(signedInHtml).toContain('测试司机')
    expect(signedInHtml).toContain('观看历史')
    expect(signedInHtml).toContain('稍后再看')
    expect(signedInHtml).toContain('默认收藏夹')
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

    // Next timeupdate omits qualities & engine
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
  const headerAndFixed = 8 + 4 + 4 + 4 + 4 + 4 + 4 // box(8)+ver/flags(4)+refId(4)+timescale(4)+ept(4)+firstOff(4)+res/count(4)
  const totalSize = headerAndFixed + segments.length * 12
  const buf = new ArrayBuffer(totalSize)
  const view = new DataView(buf)
  view.setUint32(0, totalSize)
  view.setUint8(4, 's'.charCodeAt(0))
  view.setUint8(5, 'i'.charCodeAt(0))
  view.setUint8(6, 'd'.charCodeAt(0))
  view.setUint8(7, 'x'.charCodeAt(0))
  view.setUint32(8, 0) // version 0, flags 0
  view.setUint32(12, 1) // reference_ID
  view.setUint32(16, timescale)
  view.setUint32(20, 0) // earliest_presentation_time
  view.setUint32(24, 0) // first_offset
  view.setUint16(28, 0) // reserved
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

describe('bilibili MSE & Live quality switching runtime', () => {
  it('hot-swaps same-codec VOD quality, keeps feeding on timer, restarts on cross-codec, and switches Live HLS quality', async () => {
    vi.useFakeTimers()
    try {
      const posted: Array<{
        type: string
        playback?: { quality?: number; qualities?: Array<{ quality: number }>; engine?: string }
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
        private listeners = new Map<string, Set<() => void>>()
        buffered = {
          length: 1,
          start: () => 0,
          end: () => 25,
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
        sourceBuffers: FakeSourceBuffer[] = []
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
        addSourceBuffer() {
          const sb = new FakeSourceBuffer()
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
        destroy() {
          hlsDestroyed++
        }
      }

      const videoListeners = new Map<string, Set<() => void>>()
      const fakeVideo = {
        id: 'wp-bilibili-video',
        src: '',
        currentTime: 0,
        duration: 50,
        paused: false,
        ended: false,
        readyState: 4,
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
        play: () => Promise.resolve(),
        pause() {
          this.paused = true
        },
        load() {},
        remove() {},
      }

      const elementsById = new Map<string, unknown>()
      const fakeDocument = {
        cookie: '',
        head: { appendChild: (el: { id?: string }) => el.id && elementsById.set(el.id, el) },
        body: { appendChild: (el: { id?: string }) => el.id && elementsById.set(el.id, el) },
        documentElement: { classList: { toggle() {} } },
        getElementById: (id: string) => elementsById.get(id) ?? null,
        createElement: (tag: string) => (tag === 'video' ? fakeVideo : { id: '', textContent: '' }),
        addEventListener() {},
      }

      const fakeWindow: Record<string, unknown> = {
        chrome: {
          webview: {
            postMessage: (msg: {
              type: string
              playback?: { quality?: number; qualities?: Array<{ quality: number }>; engine?: string }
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
          return { ok: true, json: async () => ({ code: 0, data: { isLogin: false } }) }
        }
        if (url.includes('/x/web-interface/view')) {
          return {
            ok: true,
            json: async () => ({
              code: 0,
              data: {
                bvid: 'BV1testQ',
                cid: 123,
                title: 'Test Q',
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
          return {
            ok: true,
            json: async () => ({
              code: 0,
              data: {
                room_info: { title: 'Live Room', live_status: 1 },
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
      const firstPlayback = posted.filter((m) => m.type === 'playback' && m.playback?.qualities).at(-1)
      expect(firstPlayback?.playback?.quality).toBe(64)
      expect(firstPlayback?.playback?.qualities?.map((q) => q.quality)).toEqual([116, 80, 64])
      expect(createdMediaSources).toHaveLength(1)

      // 2. Same-codec hot-swap: 64 (avc1) -> 80 (avc1)
      fakeVideo.currentTime = 5
      sendCmd({ action: 'quality', quality: 80, isLive: false })
      await flushAsync()

      // Still same MediaSource (hot-swap, no teardown), removed future buffer, fetched v80.m4s
      expect(createdMediaSources).toHaveLength(1)
      expect(createdMediaSources[0].sourceBuffers[0].removed).toBeGreaterThan(0)
      expect(fetchedUrls.some((u) => u.includes('v80.m4s'))).toBe(true)
      const afterHotSwap = posted.filter((m) => m.type === 'playback').at(-1)
      expect(afterHotSwap?.playback?.quality).toBe(80)

      // Advance playback past initial 28s window and tick feedTimer: must still fetch v80.m4s with live signal!
      const v80CountBeforeTimer = fetchedUrls.filter((u) => u.includes('v80.m4s')).length
      fakeVideo.currentTime = 25
      vi.advanceTimersByTime(600)
      await flushAsync()
      expect(fetchedUrls.filter((u) => u.includes('v80.m4s')).length).toBeGreaterThan(v80CountBeforeTimer)

      // 3. Cross-codec switch: 80 (avc1) -> 116 (hev1)
      fakeVideo.currentTime = 25
      sendCmd({ action: 'quality', quality: 116, isLive: false })
      await flushAsync()

      expect(createdMediaSources).toHaveLength(2)
      expect(fetchedUrls.some((u) => u.includes('v116.m4s'))).toBe(true)
      const afterCrossCodec = posted.filter((m) => m.type === 'playback').at(-1)
      expect(afterCrossCodec?.playback?.quality).toBe(116)
      expect(afterCrossCodec?.playback?.qualities?.map((q) => q.quality)).toEqual([116, 80, 64])

      // 4. Live HLS quality switch: 150 -> 400
      sendCmd({ action: 'quality', quality: 150, isLive: true })
      sendCmd({ action: 'play', video: { bvid: 'live:777', roomId: 777, isLive: true, title: 'Live', author: 'Host' } })
      await flushAsync()
      expect(hlsLoads.at(-1)).toContain('live_150.m3u8')

      sendCmd({ action: 'quality', quality: 400, isLive: true })
      await flushAsync()
      expect(hlsDestroyed).toBeGreaterThanOrEqual(1)
      expect(hlsLoads.at(-1)).toContain('live_400.m3u8')
      const afterLiveSwitch = posted.filter((m) => m.type === 'playback').at(-1)
      expect(afterLiveSwitch?.playback?.quality).toBe(400)
    } finally {
      vi.useRealTimers()
    }
  })
})
