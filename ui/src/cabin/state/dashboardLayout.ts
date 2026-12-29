/** All configurable widgets on the Dashboard's side column (in default priority order). */
export const DASHBOARD_WIDGETS = ['nowPlaying', 'destination', 'vehicle', 'weather', 'quickStops'] as const

export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number]

export type DashboardWidgetSide = 'right' | 'left'

export interface DashboardLayout {
  /** Priority order of all widgets (topmost enabled + available widgets fill the visible slots). */
  order: DashboardWidget[]
  /** Side of the Dashboard where the widget column sits ('right' default, 'left' near LHD driver). */
  side: DashboardWidgetSide
  /** Temporarily promote an enabled widget with an urgent alert (e.g. low fuel / brake air / HOS) into a visible slot. */
  elevateAlerts: boolean
}

export const ALL_DASHBOARD_WIDGETS: Record<DashboardWidget, boolean> = {
  nowPlaying: true,
  destination: true,
  vehicle: true,
  weather: true,
  quickStops: true,
}

export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayout = {
  order: [...DASHBOARD_WIDGETS],
  side: 'right',
  elevateAlerts: true,
}

export function isDashboardWidget(value: unknown): value is DashboardWidget {
  return typeof value === 'string' && (DASHBOARD_WIDGETS as readonly string[]).includes(value)
}

export function isDashboardWidgetSide(value: unknown): value is DashboardWidgetSide {
  return value === 'right' || value === 'left'
}

export function normalizeDashboardWidgets(raw: unknown): Record<DashboardWidget, boolean> {
  const input = typeof raw === 'object' && raw !== null ? (raw as Partial<Record<DashboardWidget, unknown>>) : {}
  return Object.fromEntries(DASHBOARD_WIDGETS.map((widget) => [widget, input[widget] !== false])) as Record<
    DashboardWidget,
    boolean
  >
}

export function normalizeDashboardLayout(raw: unknown): DashboardLayout {
  const input = typeof raw === 'object' && raw !== null ? (raw as Partial<DashboardLayout>) : {}
  const order: DashboardWidget[] = []
  const seen = new Set<DashboardWidget>()
  if (Array.isArray(input.order)) {
    for (const item of input.order) {
      if (isDashboardWidget(item) && !seen.has(item)) {
        seen.add(item)
        order.push(item)
      }
    }
  }
  for (const widget of DASHBOARD_WIDGETS) {
    if (!seen.has(widget)) {
      seen.add(widget)
      order.push(widget)
    }
  }
  return {
    order,
    side: isDashboardWidgetSide(input.side) ? input.side : DEFAULT_DASHBOARD_LAYOUT.side,
    elevateAlerts:
      typeof input.elevateAlerts === 'boolean' ? input.elevateAlerts : DEFAULT_DASHBOARD_LAYOUT.elevateAlerts,
  }
}

export function moveDashboardWidget(
  layout: DashboardLayout,
  widget: DashboardWidget,
  toIndex: number,
): DashboardLayout {
  const fromIndex = layout.order.indexOf(widget)
  if (fromIndex === -1) return layout
  const clamped = Math.max(0, Math.min(layout.order.length - 1, Math.round(toIndex)))
  if (fromIndex === clamped) return layout
  const nextOrder = [...layout.order]
  nextOrder.splice(fromIndex, 1)
  nextOrder.splice(clamped, 0, widget)
  return { ...layout, order: nextOrder }
}

export function stepDashboardWidget(layout: DashboardLayout, widget: DashboardWidget, delta: -1 | 1): DashboardLayout {
  const index = layout.order.indexOf(widget)
  if (index === -1) return layout
  return moveDashboardWidget(layout, widget, index + delta)
}

export function isDefaultDashboardConfig(
  widgets: Readonly<Record<DashboardWidget, boolean>>,
  layout: DashboardLayout,
): boolean {
  if (layout.side !== DEFAULT_DASHBOARD_LAYOUT.side) return false
  if (layout.elevateAlerts !== DEFAULT_DASHBOARD_LAYOUT.elevateAlerts) return false
  for (let i = 0; i < DASHBOARD_WIDGETS.length; i++) {
    const expected = DASHBOARD_WIDGETS[i]
    if (layout.order[i] !== expected) return false
    if (!widgets[expected]) return false
  }
  return true
}

/**
 * Resolves the ordered list of widgets currently shown in the Dashboard column:
 * 1. Keeps only widgets that are both enabled in Settings and currently have data to show.
 * 2. Takes up to `maxSlots` in the user's configured priority order.
 * 3. When `elevateAlerts` is enabled, any eligible widget with an active urgent alert that fell past
 *    `maxSlots` temporarily replaces the lowest-priority non-urgent visible slot (without disturbing
 *    urgent widgets already visible).
 */
export function resolveVisibleDashboardWidgets({
  order,
  enabled,
  available,
  urgent = {},
  elevateAlerts = true,
  maxSlots,
}: {
  order: readonly DashboardWidget[]
  enabled: Readonly<Record<DashboardWidget, boolean>>
  available: Readonly<Record<DashboardWidget, boolean>>
  urgent?: Readonly<Partial<Record<DashboardWidget, boolean>>>
  elevateAlerts?: boolean
  maxSlots: number
}): DashboardWidget[] {
  if (maxSlots <= 0) return []
  const eligible = order.filter((widget) => enabled[widget] && available[widget])
  if (eligible.length <= maxSlots) return eligible

  const visible = eligible.slice(0, maxSlots)
  if (!elevateAlerts) return visible

  const hiddenUrgent = eligible.slice(maxSlots).filter((widget) => Boolean(urgent[widget]))
  for (const urgentWidget of hiddenUrgent) {
    let replaceIndex = -1
    for (let i = visible.length - 1; i >= 0; i--) {
      if (!urgent[visible[i]]) {
        replaceIndex = i
        break
      }
    }
    if (replaceIndex === -1) break
    visible[replaceIndex] = urgentWidget
  }
  return visible
}
