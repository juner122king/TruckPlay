import { describe, expect, it } from 'vitest'
import {
  homeButtonTarget,
  INITIAL_NAVIGATION,
  navigate,
  type NavigationState,
  RECENTS_LIMIT,
  routeKey,
  sanitizePinnedSidebarApps,
  sidebarApps,
} from './navigation'
import { APP_IDS } from './apps'

describe('navigate', () => {
  it('opens an app and moves it to the front of the recents', () => {
    const state = navigate(INITIAL_NAVIGATION, { type: 'openApp', app: 'youtube' })
    expect(state.route).toEqual({ kind: 'app', app: 'youtube' })
    expect(state.recents).toEqual(['youtube', 'maps', 'music', 'netease', 'bilibili', 'radio'])
  })

  it('adds a new app to the recents, keeping every app used', () => {
    const state = navigate(INITIAL_NAVIGATION, { type: 'openApp', app: 'settings' })
    expect(state.recents).toEqual(['settings', 'maps', 'music', 'netease', 'bilibili', 'radio', 'youtube'])
    expect(RECENTS_LIMIT).toBe(APP_IDS.length)
  })

  it('ignores unreleased apps when opening', () => {
    const state = navigate(INITIAL_NAVIGATION, { type: 'openApp', app: 'hongguo' })
    expect(state).toBe(INITIAL_NAVIGATION)
  })

  it('takes the Home button from an app back to where the app was opened from', () => {
    const fromHome = navigate(
      { ...INITIAL_NAVIGATION, route: { kind: 'home' }, base: 'home' },
      {
        type: 'openApp',
        app: 'music',
      },
    )
    expect(homeButtonTarget(fromHome)).toBe('home')
    expect(navigate(fromHome, { type: 'pressHome' }).route).toEqual({ kind: 'home' })

    const fromDashboard = navigate(INITIAL_NAVIGATION, { type: 'openApp', app: 'music' })
    expect(homeButtonTarget(fromDashboard)).toBe('dashboard')
    expect(navigate(fromDashboard, { type: 'pressHome' }).route).toEqual({ kind: 'dashboard' })
  })

  it('remembers the last of Home and Dashboard across apps', () => {
    const home = navigate(INITIAL_NAVIGATION, { type: 'pressHome' })
    const inApp = navigate(navigate(home, { type: 'openApp', app: 'maps' }), { type: 'openApp', app: 'music' })
    expect(homeButtonTarget(inApp)).toBe('home')
  })

  it('toggles the Home button between Home and Dashboard', () => {
    const home: NavigationState = { ...INITIAL_NAVIGATION, route: { kind: 'home' }, base: 'home' }
    expect(homeButtonTarget(home)).toBe('dashboard')
    const dashboard = navigate(home, { type: 'pressHome' })
    expect(dashboard.route).toEqual({ kind: 'dashboard' })
    expect(dashboard.base).toBe('dashboard')
    expect(homeButtonTarget(dashboard)).toBe('home')
    expect(navigate(dashboard, { type: 'pressHome' }).route).toEqual({ kind: 'home' })
  })

  it('does not touch the recents when navigating between Home and Dashboard', () => {
    const state = navigate(INITIAL_NAVIGATION, { type: 'pressHome' })
    expect(state.recents).toBe(INITIAL_NAVIGATION.recents)
  })

  it('shows the Dashboard', () => {
    const inApp: NavigationState = { ...INITIAL_NAVIGATION, route: { kind: 'app', app: 'maps' } }
    expect(navigate(inApp, { type: 'showDashboard' }).route).toEqual({ kind: 'dashboard' })
    // Home itself, whether from an app or from Home (where the Home button would go to the Dashboard).
    expect(navigate(inApp, { type: 'showHome' }).route).toEqual({ kind: 'home' })
    const home = navigate(inApp, { type: 'showHome' })
    expect(navigate(home, { type: 'showHome' })).toEqual(home)
  })
})

describe('sidebarApps', () => {
  it('pins maps first and shows the remaining most recently used released apps in real usage order', () => {
    expect(sidebarApps(['weather', 'bilibili', 'youtube', 'music', 'maps'], 3)).toEqual(['maps', 'weather', 'bilibili'])
    expect(sidebarApps(['freight', 'radio', 'settings', 'maps'], 3)).toEqual(['maps', 'freight', 'radio'])
  })

  it('shows only as many apps as the screen has room for', () => {
    const recents = ['netease', 'maps', 'youtube', 'freight', 'settings'] as const
    expect(sidebarApps(recents, 0)).toEqual([])
    expect(sidebarApps(recents, 1)).toEqual(['maps'])
    expect(sidebarApps(recents, 2)).toEqual(['maps', 'netease'])
    expect(sidebarApps(recents, 3)).toEqual(['maps', 'netease', 'youtube'])
    expect(sidebarApps(recents, 4)).toEqual(['maps', 'netease', 'youtube', 'freight'])
    expect(sidebarApps(['bilibili'], 3)).toEqual(['maps', 'bilibili'])
    expect(sidebarApps([], 3)).toEqual(['maps'])
  })

  it('deduplicates and skips unreleased apps and extra maps entries while keeping order', () => {
    expect(
      sidebarApps(['podcasts', 'youtube', 'maps', 'hongguo', 'youtube', 'podcasts', 'freight', 'douyin'], 3),
    ).toEqual(['maps', 'youtube', 'freight'])
  })

  it('keeps maps pinned at the top while updating the remaining slots by exact opening order', () => {
    let state = navigate(INITIAL_NAVIGATION, { type: 'openApp', app: 'netease' })
    for (const app of ['freight', 'weather', 'settings', 'youtube', 'maps'] as const) {
      state = navigate(state, { type: 'openApp', app })
    }
    // Opening maps does not push recent non-maps apps out of the remaining slots.
    expect(sidebarApps(state.recents, 3)).toEqual(['maps', 'youtube', 'settings'])
    expect(sidebarApps(state.recents, 4)).toEqual(['maps', 'youtube', 'settings', 'weather'])

    // Re-opening an older app moves it right below maps.
    state = navigate(state, { type: 'openApp', app: 'netease' })
    expect(sidebarApps(state.recents, 3)).toEqual(['maps', 'netease', 'youtube'])
  })

  it('supports custom pinned lists, empty pinned (pure MRU), and truncates to screen room', () => {
    const recents = ['weather', 'bilibili', 'youtube', 'music', 'maps'] as const
    expect(sidebarApps(recents, 3, ['netease', 'freight'])).toEqual(['netease', 'freight', 'weather'])
    expect(sidebarApps(recents, 3, [])).toEqual(['weather', 'bilibili', 'youtube'])
    expect(sidebarApps(recents, 2, ['netease', 'freight', 'maps'])).toEqual(['netease', 'freight'])
    expect(sidebarApps(['netease', 'maps'], 3, ['netease', 'podcasts', 'netease'])).toEqual(['netease', 'maps'])
  })

  it('sanitizes persisted pinned sidebar lists', () => {
    expect(sanitizePinnedSidebarApps('bad')).toBeUndefined()
    expect(sanitizePinnedSidebarApps(['maps', 'hongguo', 'netease', 'maps', 'freight', 'youtube', 'music'])).toEqual([
      'maps',
      'netease',
      'freight',
      'youtube',
    ])
  })
})

describe('routeKey', () => {
  it('is distinct per route', () => {
    expect(routeKey({ kind: 'home' })).toBe('home')
    expect(routeKey({ kind: 'dashboard' })).toBe('dashboard')
    expect(routeKey({ kind: 'app', app: 'maps' })).toBe('app:maps')
  })
})
