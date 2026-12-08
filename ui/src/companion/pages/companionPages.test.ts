import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ScreenContext, type Screen } from '../room/screen'
import { RoomText, WordsContext } from '../room/room'
import { wordsFor } from '../onboarding/words'
import type { HostStatus } from '../useHostStatus'
import type { Settings, SettingsState } from '../useSettings'
import { companionWords } from './words'
import type { PageProps } from './page'
import { ScreenPage } from './ScreenPage'
import { CabinPage } from './CabinPage'
import { MapPage } from './MapPage'
import { RELEASED_ACCOUNT_SERVICES } from '../accounts'
import { Accounts } from './Accounts'
import { Options } from './Options'
import { SupportPage } from './SupportPage'

vi.mock('../bridge', () => ({
  call: vi.fn(() => Promise.resolve(null)),
  on: vi.fn(() => () => {}),
  appVersion: vi.fn(() => Promise.resolve('2.4.0-domestic.1')),
  IN_APP: false,
  PREVIEW_TUTORIAL: null,
}))

const mockScreen: Screen = {
  send: vi.fn(),
  go: vi.fn(),
  locate: vi.fn(() => Promise.resolve(null)),
  ready: false,
  banner: vi.fn(),
  scan: vi.fn(),
  glow: vi.fn(),
  cursor: vi.fn(),
  reboot: vi.fn(),
  powered: true,
  leaving: false,
  settling: () => 0,
}

function makeProps(overrides: { status?: Partial<HostStatus>; settings?: Partial<Settings> } = {}): PageProps {
  const settings: Settings = {
    mobileWebUi: true,
    interaction: { key: 0xa4, mode: 'hold', sensitivity: 1.4 },
    keybinds: {
      volumeDown: { key: 0x31, withInteractionKey: true },
      playPause: { key: 0x32, withInteractionKey: true },
      volumeUp: { key: 0x33, withInteractionKey: true },
      brightnessDown: { key: 0x34, withInteractionKey: true },
      brightnessUp: { key: 0x35, withInteractionKey: true },
      previousTrack: { key: 0x36, withInteractionKey: true },
      nextTrack: { key: 0x37, withInteractionKey: true },
    },
    screen: { truckStrip: 'auto' },
    look: { wallpaper: null, iconSet: null, iconStyle: 'auto' },
    graphics: { gpu: null, performance: 'auto' },
    sound: { equalizer: { bass: 0, mid: 0, treble: 0 }, custom: false, coach: 'driver' },
    map: { buildings: true, roads: true, fast: false, maintenance: { games: {}, profiles: {} } },
    window: { startMinimized: false, keepInTray: false },
    language: null,
    ...overrides.settings,
  }

  const status: HostStatus = {
    mobileWebUi: {
      state: 'running',
      pairingUrl: 'http://192.168.1.2:8765/?token=abc',
      clusterPairingUrl: 'http://192.168.1.2:8765/cluster?token=abc',
    },
    webviewVersion: '141.0.0',
    adapter: 'RTX 4070',
    cabAdapter: 'RTX 4070',
    gameAdapter: 'RTX 4070',
    adapters: [
      { id: '1', name: 'RTX 4070' },
      { id: '2', name: 'Intel Iris' },
    ],
    framesPerSecond: 60,
    droppedTotal: 0,
    gameConnected: true,
    game: 'ets2',
    screenDrawing: true,
    truckSupported: true,
    coachSpeakers: null,
    gameElevated: false,
    westplayOpen: true,
    youtubeSignedIn: true,
    youtubeSigningIn: false,
    bilibiliSignedIn: false,
    bilibiliSigningIn: false,
    ximalayaSignedIn: false,
    ximalayaSigningIn: false,
    douyinSignedIn: true,
    douyinSigningIn: false,
    hongguoSignedIn: false,
    hongguoSigningIn: false,
    neteaseSignedIn: false,
    neteaseSigningIn: false,
    qqmusicSignedIn: false,
    qqmusicSigningIn: false,
    appleMusicSignedIn: false,
    appleMusicSigningIn: false,
    map: { state: 'ready' },
    mapFolder: 'europe-1',
    mapBuilt: 1700000000,
    profileMaps: [
      {
        game: 'ets2',
        dir: 'profiles/a',
        target: 'ets2:profiles/a',
        name: 'West',
        folder: 'europe-1',
        status: { state: 'ready' },
      },
    ],
    error: null,
    ...overrides.status,
  }

  const settingsState: SettingsState = {
    settings,
    update: vi.fn(() => Promise.resolve()),
    error: null,
  }

  return {
    status,
    settings: settingsState,
    setup: {
      finished: true,
      game: { kind: 'ets2', dir: 'C:\\ETS2', foundBy: 'steam', version: '1.61', tested: true, dlcs: 10 },
      games: [{ kind: 'ets2', dir: 'C:\\ETS2', foundBy: 'steam', version: '1.61', tested: true, dlcs: 10 }],
      found: [{ kind: 'ets2', dir: 'C:\\ETS2', foundBy: 'steam', version: '1.61', tested: true, dlcs: 10 }],
      updated: false,
      outdated: [],
      gameRunning: false,
      language: 'zh_cn',
    },
    refreshSetup: vi.fn(),
    cw: companionWords('zh_cn'),
    checks: {},
    mapProgress: {
      building: null,
      buildingWhich: null,
      pending: false,
      finished: false,
      making: 0,
      shown: 0,
    },
    checked: vi.fn(),
    signedIn: {
      youtube: true,
      bilibili: false,
      ximalaya: false,
      douyin: true,
      hongguo: false,
      netease: false,
      qqmusic: false,
      appleMusic: false,
    },
    uninstall: vi.fn(),
    chooseLanguage: vi.fn(),
    openMobileWebUi: vi.fn(),
    openDiagnostics: vi.fn(),
    custom: {
      wallpapers: [],
      iconSets: [{ name: 'Pack', icons: { maps: { light: 'a.svg', dark: 'a.svg' } } }],
    },
    refreshCustom: vi.fn(),
    update: null,
    showUpdate: vi.fn(),
    tutorial: vi.fn(),
  }
}

function renderWithRoom(node: ReturnType<typeof createElement>) {
  const words = wordsFor('zh_cn')
  return renderToStaticMarkup(
    createElement(
      WordsContext.Provider,
      { value: { words, code: 'zh_cn' } },
      createElement(
        RoomText.Provider,
        { value: { locale: words.locale, back: words.back } },
        createElement(ScreenContext.Provider, { value: mockScreen }, node),
      ),
    ),
  )
}

describe('companion refactored 6-section architecture', () => {
  it('defines exactly 6 focused sections and matching tour copy without legacy Spotify references', () => {
    for (const code of ['zh_cn', 'en_us']) {
      const cw = companionWords(code)
      expect(Object.keys(cw.sections)).toEqual(['overview', 'cabin', 'map', 'accounts', 'preferences', 'support'])
      expect(Object.keys(cw.tutorial.tour)).toEqual(['overview', 'cabin', 'map', 'accounts', 'preferences', 'support'])
      expect(cw.tutorial.tour.accounts).not.toMatch(/spotify/i)
    }
  })

  it('renders Overview with connection, cluster, and compact Mobile WebUI trigger', () => {
    const html = renderWithRoom(createElement(ScreenPage, makeProps()))
    expect(html).toContain('显示 TruckPlay')
    expect(html).toContain('启用数字仪表盘')
    expect(html).toContain('手机远程连接（Mobile WebUI）')
    expect(html).toContain('扫码 / 连接')
    // Performance, GPU, and coach speakers are moved out to Preferences
    expect(html).not.toContain('性能模式')
    expect(html).not.toContain('大巴扬声器')
  })

  it('renders CabinPage with Appearance & Controls tabs, truckStrip layout option, and dynamic icon total', () => {
    const html = renderWithRoom(createElement(CabinPage, makeProps()))
    expect(html).toContain('外观显示')
    expect(html).toContain('控制与按键')
    expect(html).toContain('保留卡车原有的信息栏')
    expect(html).toContain('图标 1/17')
    expect(html).not.toContain('/10')
  })

  it('renders MapPage with Profiles/Options tabs and explicit batch button + visible auto label', () => {
    const html = renderWithRoom(createElement(MapPage, makeProps()))
    expect(html).toContain('档案维护')
    expect(html).toContain('地图选项')
    expect(html).toContain('批量准备 / 强制重建…')
    expect(html).toContain('自动维护')
  })

  it('renders all released account services including Douyin', () => {
    expect(RELEASED_ACCOUNT_SERVICES).toContain('douyin')
    const html = renderWithRoom(createElement(Accounts, makeProps()))
    expect(html).toContain('抖音')
    expect(html).toContain('网易云音乐')
    expect(html).toContain('YouTube')
  })

  it('renders Preferences with compact coach row when not in a coach, and full options inside a coach', () => {
    const truckHtml = renderWithRoom(createElement(Options, makeProps()))
    expect(truckHtml).toContain('应用偏好')
    expect(truckHtml).toContain('性能模式')
    expect(truckHtml).toContain('未驾驶大巴')
    expect(truckHtml).not.toContain('驾驶员扬声器')

    const coachHtml = renderWithRoom(createElement(Options, makeProps({ status: { coachSpeakers: 24 } })))
    expect(coachHtml).toContain('驾驶员扬声器')
    expect(coachHtml).toContain('乘客扬声器')
    expect(coachHtml).toContain('24')
  })

  it('renders SupportPage for both install and diagnostics tabs', () => {
    const props = makeProps()
    const installHtml = renderWithRoom(createElement(SupportPage, { ...props, tab: 'install', onTabChange: vi.fn() }))
    expect(installHtml).toContain('游戏安装')
    expect(installHtml).toContain('诊断与关于')
    expect(installHtml).toContain('卸载 TruckPlay…')
    expect(installHtml).not.toContain('Mobile WebUI')

    const aboutHtml = renderWithRoom(createElement(SupportPage, { ...props, tab: 'about', onTabChange: vi.fn() }))
    expect(aboutHtml).toContain('复制报告')
    expect(aboutHtml).toContain('再看一遍教程')
    expect(aboutHtml).toContain('WebView2')
  })
})
