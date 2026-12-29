import { describe, expect, it } from 'vitest'
import {
  ALL_DASHBOARD_WIDGETS,
  DASHBOARD_WIDGETS,
  DEFAULT_DASHBOARD_LAYOUT,
  isDefaultDashboardConfig,
  moveDashboardWidget,
  normalizeDashboardLayout,
  normalizeDashboardWidgets,
  resolveVisibleDashboardWidgets,
  stepDashboardWidget,
} from './dashboardLayout'

describe('dashboardLayout normalization and reordering', () => {
  it('migrates legacy 3-widget preferences while enabling new widgets by default', () => {
    expect(normalizeDashboardWidgets({ nowPlaying: false, destination: true, weather: false })).toEqual({
      nowPlaying: false,
      destination: true,
      vehicle: true,
      weather: false,
      quickStops: true,
    })
  })

  it('deduplicates, filters invalid widget IDs, and appends missing widgets in default order', () => {
    const normalized = normalizeDashboardLayout({
      order: ['weather', 'unknown', 'weather', 'quickStops'],
      side: 'left',
      elevateAlerts: false,
    })
    expect(normalized).toEqual({
      order: ['weather', 'quickStops', 'nowPlaying', 'destination', 'vehicle'],
      side: 'left',
      elevateAlerts: false,
    })
  })

  it('falls back to defaults for invalid side and elevateAlerts values', () => {
    const normalized = normalizeDashboardLayout({ side: 'top', elevateAlerts: 'yes' })
    expect(normalized.side).toBe('right')
    expect(normalized.elevateAlerts).toBe(true)
    expect(normalized.order).toEqual([...DASHBOARD_WIDGETS])
  })

  it('moves and steps widgets cleanly within bounds', () => {
    const moved = moveDashboardWidget(DEFAULT_DASHBOARD_LAYOUT, 'quickStops', 0)
    expect(moved.order[0]).toBe('quickStops')
    expect(stepDashboardWidget(moved, 'quickStops', -1).order).toEqual(moved.order)
    expect(stepDashboardWidget(moved, 'quickStops', 1).order.slice(0, 2)).toEqual(['nowPlaying', 'quickStops'])
    expect(isDefaultDashboardConfig(ALL_DASHBOARD_WIDGETS, DEFAULT_DASHBOARD_LAYOUT)).toBe(true)
    expect(isDefaultDashboardConfig(ALL_DASHBOARD_WIDGETS, moved)).toBe(false)
  })
})

describe('resolveVisibleDashboardWidgets', () => {
  const allAvailable = { nowPlaying: true, destination: true, vehicle: true, weather: true, quickStops: true }

  it('selects up to maxSlots enabled and available widgets in priority order', () => {
    expect(
      resolveVisibleDashboardWidgets({
        order: DASHBOARD_WIDGETS,
        enabled: ALL_DASHBOARD_WIDGETS,
        available: allAvailable,
        maxSlots: 3,
      }),
    ).toEqual(['nowPlaying', 'destination', 'vehicle'])

    expect(
      resolveVisibleDashboardWidgets({
        order: DASHBOARD_WIDGETS,
        enabled: ALL_DASHBOARD_WIDGETS,
        available: allAvailable,
        maxSlots: 2,
      }),
    ).toEqual(['nowPlaying', 'destination'])
  })

  it('fills slots from lower-priority widgets when higher-priority ones are unavailable or disabled', () => {
    expect(
      resolveVisibleDashboardWidgets({
        order: DASHBOARD_WIDGETS,
        enabled: { ...ALL_DASHBOARD_WIDGETS, nowPlaying: false },
        available: { ...allAvailable, destination: false },
        maxSlots: 3,
      }),
    ).toEqual(['vehicle', 'weather', 'quickStops'])
  })

  it('temporarily elevates an enabled urgent widget when it falls past maxSlots', () => {
    const customOrder = ['nowPlaying', 'destination', 'weather', 'vehicle', 'quickStops'] as const
    expect(
      resolveVisibleDashboardWidgets({
        order: customOrder,
        enabled: ALL_DASHBOARD_WIDGETS,
        available: allAvailable,
        urgent: { vehicle: true },
        elevateAlerts: true,
        maxSlots: 3,
      }),
    ).toEqual(['nowPlaying', 'destination', 'vehicle'])
  })

  it('keeps an already visible urgent widget in its user-ordered slot without jumping', () => {
    expect(
      resolveVisibleDashboardWidgets({
        order: DASHBOARD_WIDGETS,
        enabled: ALL_DASHBOARD_WIDGETS,
        available: allAvailable,
        urgent: { vehicle: true },
        elevateAlerts: true,
        maxSlots: 3,
      }),
    ).toEqual(['nowPlaying', 'destination', 'vehicle'])
  })

  it('does not elevate urgent widgets when elevateAlerts is off or the widget is disabled', () => {
    const customOrder = ['nowPlaying', 'destination', 'weather', 'vehicle', 'quickStops'] as const
    expect(
      resolveVisibleDashboardWidgets({
        order: customOrder,
        enabled: ALL_DASHBOARD_WIDGETS,
        available: allAvailable,
        urgent: { vehicle: true },
        elevateAlerts: false,
        maxSlots: 3,
      }),
    ).toEqual(['nowPlaying', 'destination', 'weather'])

    expect(
      resolveVisibleDashboardWidgets({
        order: customOrder,
        enabled: { ...ALL_DASHBOARD_WIDGETS, vehicle: false },
        available: allAvailable,
        urgent: { vehicle: true },
        elevateAlerts: true,
        maxSlots: 3,
      }),
    ).toEqual(['nowPlaying', 'destination', 'weather'])
  })
})
