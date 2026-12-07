import { describe, expect, it } from 'vitest'
import { RELEASED_APP_IDS } from './apps'
import {
  DEFAULT_HOME_LAYOUT,
  hiddenHomeApps,
  isDefaultHomeLayout,
  moveVisibleHomeApp,
  normalizeHomeLayout,
  stepVisibleHomeApp,
  toggleHomeAppHidden,
  visibleHomeApps,
} from './homeLayout'

describe('normalizeHomeLayout', () => {
  it('returns defaults when given empty or invalid input', () => {
    expect(normalizeHomeLayout(null)).toEqual(DEFAULT_HOME_LAYOUT)
    expect(normalizeHomeLayout('broken')).toEqual(DEFAULT_HOME_LAYOUT)
  })

  it('deduplicates, drops unreleased/unknown ids, appends missing released apps, and protects settings from hiding', () => {
    const normalized = normalizeHomeLayout({
      order: ['youtube', 'hongguo', 'maps', 'youtube', 'unknown-app'],
      hidden: ['settings', 'youtube', 'podcasts', 'youtube'],
      density: 'compact',
      showLabels: false,
    })

    expect(normalized.order.slice(0, 2)).toEqual(['youtube', 'maps'])
    expect(normalized.order).toHaveLength(RELEASED_APP_IDS.length)
    expect(new Set(normalized.order)).toEqual(new Set(RELEASED_APP_IDS))
    expect(normalized.hidden).toEqual(['youtube'])
    expect(normalized.density).toBe('compact')
    expect(normalized.showLabels).toBe(false)
  })
})

describe('reordering and hiding', () => {
  it('moves visible apps without disturbing hidden app positions', () => {
    let layout = toggleHomeAppHidden(DEFAULT_HOME_LAYOUT, 'netease')
    expect(hiddenHomeApps(layout)).toEqual(['netease'])

    const beforeVisible = visibleHomeApps(layout)
    const targetApp = beforeVisible[4]
    layout = moveVisibleHomeApp(layout, targetApp, 0)

    const afterVisible = visibleHomeApps(layout)
    expect(afterVisible[0]).toBe(targetApp)
    expect(afterVisible).toHaveLength(beforeVisible.length)
    expect(hiddenHomeApps(layout)).toEqual(['netease'])
  })

  it('steps an app up and down cleanly and clamps at ends', () => {
    const first = DEFAULT_HOME_LAYOUT.order[0]
    const second = DEFAULT_HOME_LAYOUT.order[1]
    expect(stepVisibleHomeApp(DEFAULT_HOME_LAYOUT, first, -1).order).toEqual(DEFAULT_HOME_LAYOUT.order)

    const moved = stepVisibleHomeApp(DEFAULT_HOME_LAYOUT, first, 1)
    expect(moved.order[0]).toBe(second)
    expect(moved.order[1]).toBe(first)
    expect(isDefaultHomeLayout(moved)).toBe(false)
  })

  it('never hides settings and restores hidden apps to the end of visible apps', () => {
    const unchanged = toggleHomeAppHidden(DEFAULT_HOME_LAYOUT, 'settings')
    expect(unchanged).toBe(DEFAULT_HOME_LAYOUT)

    const hidden = toggleHomeAppHidden(DEFAULT_HOME_LAYOUT, 'maps')
    expect(visibleHomeApps(hidden)).not.toContain('maps')
    expect(hiddenHomeApps(hidden)).toEqual(['maps'])

    const restored = toggleHomeAppHidden(hidden, 'maps')
    expect(visibleHomeApps(restored).at(-1)).toBe('maps')
    expect(hiddenHomeApps(restored)).toEqual([])
  })
})
