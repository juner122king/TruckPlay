import { afterEach, describe, expect, it, vi } from 'vitest'

/** A browser's storage holding what an earlier WestPlay saved (and the page around it, outside WestPlay). */
function savedStorage(state: unknown, version = 1) {
  vi.stubGlobal('window', {})
  vi.stubGlobal('location', { search: '' })
  const items = new Map([['westplay.cabin', JSON.stringify({ state, version })]])
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('the saved Settings choices', () => {
  it('come back as they were', async () => {
    vi.stubGlobal(
      'localStorage',
      savedStorage({
        dashboardWidgets: { nowPlaying: false, destination: true, weather: false },
        albumArt: false,
        hours24: false,
      }),
    )
    const { useCabin } = await import('./store')
    expect(useCabin.getState().hours24).toBe(false)
    expect(useCabin.getState().dashboardWidgets).toEqual({
      nowPlaying: false,
      destination: true,
      vehicle: true,
      weather: false,
      quickStops: true,
    })
    expect(useCabin.getState().albumArt).toBe(false)
  })

  it('keep a widget shown unless it was turned off, and ignore what isn’t a choice', async () => {
    vi.stubGlobal(
      'localStorage',
      savedStorage({ dashboardWidgets: { weather: false, nowPlaying: 'no' }, albumArt: 'off' }),
    )
    const { useCabin } = await import('./store')
    expect(useCabin.getState().dashboardWidgets).toEqual({
      nowPlaying: true,
      destination: true,
      vehicle: true,
      weather: false,
      quickStops: true,
    })
    expect(useCabin.getState().albumArt).toBe(true)
  })

  it('are all on when nothing was saved (an earlier WestPlay)', async () => {
    vi.stubGlobal('localStorage', savedStorage({ appearanceMode: 'dark' }))
    const { useCabin } = await import('./store')
    expect(useCabin.getState().dashboardWidgets).toEqual({
      nowPlaying: true,
      destination: true,
      vehicle: true,
      weather: true,
      quickStops: true,
    })
    expect(useCabin.getState().albumArt).toBe(true)
    expect(useCabin.getState().hours24).toBe(true)
    expect(useCabin.getState().appearanceMode).toBe('dark')
    expect(useCabin.getState().mapAutoZoom).toBe(true)
    expect(useCabin.getState().mapZoomIntensity).toBe('standard')
    expect(useCabin.getState().mapJunctionZoom).toBe(true)
    expect(useCabin.getState().mapUiSize).toBe('standard')
  })

  it('restores valid map camera preferences and rejects invalid values', async () => {
    vi.stubGlobal(
      'localStorage',
      savedStorage(
        {
          mapAutoZoom: false,
          mapZoomIntensity: 'dynamic',
          mapJunctionZoom: false,
          mapUiSize: 'large',
        },
        3,
      ),
    )
    const { useCabin } = await import('./store')
    expect(useCabin.getState().mapAutoZoom).toBe(false)
    expect(useCabin.getState().mapZoomIntensity).toBe('dynamic')
    expect(useCabin.getState().mapJunctionZoom).toBe(false)
    expect(useCabin.getState().mapUiSize).toBe('large')

    vi.resetModules()
    vi.stubGlobal(
      'localStorage',
      savedStorage(
        {
          mapAutoZoom: 'yes',
          mapZoomIntensity: 'ultra',
          mapJunctionZoom: 1,
          mapUiSize: 'giant',
        },
        3,
      ),
    )
    const { useCabin: reloaded } = await import('./store')
    expect(reloaded.getState().mapAutoZoom).toBe(true)
    expect(reloaded.getState().mapZoomIntensity).toBe('standard')
    expect(reloaded.getState().mapJunctionZoom).toBe(true)
    expect(reloaded.getState().mapUiSize).toBe('standard')
  })

  it('restores and sanitizes custom homeLayout and sidebarPinnedApps', async () => {
    vi.stubGlobal(
      'localStorage',
      savedStorage(
        {
          homeLayout: {
            order: ['settings', 'netease', 'hongguo'],
            hidden: ['settings', 'youtube'],
            density: 'compact',
            showLabels: false,
          },
          sidebarPinnedApps: ['netease', 'podcasts', 'freight', 'netease'],
        },
        3,
      ),
    )
    const { useCabin } = await import('./store')
    const { homeLayout, sidebarPinnedApps } = useCabin.getState()
    expect(homeLayout.order.slice(0, 2)).toEqual(['settings', 'netease'])
    expect(homeLayout.hidden).toEqual(['youtube'])
    expect(homeLayout.density).toBe('compact')
    expect(homeLayout.showLabels).toBe(false)
    expect(sidebarPinnedApps).toEqual(['netease', 'freight'])
  })

  it('restores and sanitizes custom dashboardLayout preferences', async () => {
    vi.stubGlobal(
      'localStorage',
      savedStorage(
        {
          dashboardLayout: {
            order: ['quickStops', 'bogus', 'vehicle', 'quickStops'],
            side: 'left',
            elevateAlerts: false,
          },
        },
        3,
      ),
    )
    const { useCabin } = await import('./store')
    expect(useCabin.getState().dashboardLayout).toEqual({
      order: ['quickStops', 'vehicle', 'nowPlaying', 'destination', 'weather'],
      side: 'left',
      elevateAlerts: false,
    })
  })
})

describe('the saved Text Size', () => {
  it('stays the size it was when smaller steps are added below it', async () => {
    // 1.7, the sixth step of seven before 0.8 and 0.9 were added.
    vi.stubGlobal('localStorage', savedStorage({ textSize: 5 }, 2))
    const { useCabin } = await import('./store')
    const { textScale } = await import('./textSize')
    expect(textScale(useCabin.getState().textSize)).toBe(1.7)
  })

  it('starts on the default when it was kept from before the steps moved larger', async () => {
    vi.stubGlobal('localStorage', savedStorage({ textSize: 5 }, 1))
    const { useCabin } = await import('./store')
    const { DEFAULT_TEXT_SIZE } = await import('./textSize')
    expect(useCabin.getState().textSize).toBe(DEFAULT_TEXT_SIZE)
  })
})

describe('the saved navigation recents', () => {
  it('preserves real MRU order, deduplicates, and filters unreleased apps', async () => {
    vi.stubGlobal(
      'localStorage',
      savedStorage(
        {
          navigation: {
            route: { kind: 'dashboard' },
            recents: ['freight', 'hongguo', 'youtube', 'freight', 'settings', 'podcasts', 'maps'],
            base: 'dashboard',
          },
        },
        3,
      ),
    )
    const { useCabin } = await import('./store')
    expect(useCabin.getState().navigation.recents).toEqual(['freight', 'youtube', 'settings', 'maps'])
  })

  it('falls back to initial recents if saved recents contain no released apps', async () => {
    vi.stubGlobal(
      'localStorage',
      savedStorage(
        {
          navigation: {
            route: { kind: 'dashboard' },
            recents: ['hongguo', 'podcasts'],
            base: 'dashboard',
          },
        },
        3,
      ),
    )
    const { useCabin } = await import('./store')
    const { INITIAL_NAVIGATION } = await import('./navigation')
    expect(useCabin.getState().navigation.recents).toEqual(INITIAL_NAVIGATION.recents)
  })
})
