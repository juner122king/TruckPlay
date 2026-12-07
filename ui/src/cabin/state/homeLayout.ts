import { type AppId, isReleasedApp, RELEASED_APP_IDS } from './apps'

export type HomeDensity = 'standard' | 'compact'

export const HOME_DENSITIES: readonly HomeDensity[] = ['standard', 'compact']

/** Apps that cannot be hidden from Home so the player never locks themselves out of Settings. */
export const LOCKED_VISIBLE_APPS: ReadonlySet<AppId> = new Set<AppId>(['settings'])

export interface HomeLayout {
  order: AppId[]
  hidden: AppId[]
  density: HomeDensity
  showLabels: boolean
}

export const DEFAULT_HOME_LAYOUT: HomeLayout = {
  order: [...RELEASED_APP_IDS],
  hidden: [],
  density: 'standard',
  showLabels: true,
}

export function isHomeDensity(value: unknown): value is HomeDensity {
  return value === 'standard' || value === 'compact'
}

export function isLockedVisibleApp(app: AppId): boolean {
  return LOCKED_VISIBLE_APPS.has(app)
}

/** Normalizes persisted or partial layout data against currently released apps and invariants. */
export function normalizeHomeLayout(raw: unknown): HomeLayout {
  const input = typeof raw === 'object' && raw !== null ? (raw as Partial<HomeLayout>) : {}
  const order: AppId[] = []
  const seen = new Set<AppId>()

  if (Array.isArray(input.order)) {
    for (const item of input.order) {
      if (isReleasedApp(item) && !seen.has(item)) {
        seen.add(item)
        order.push(item)
      }
    }
  }
  for (const app of RELEASED_APP_IDS) {
    if (!seen.has(app)) {
      seen.add(app)
      order.push(app)
    }
  }

  const hidden: AppId[] = []
  const hiddenSeen = new Set<AppId>()
  if (Array.isArray(input.hidden)) {
    for (const item of input.hidden) {
      if (isReleasedApp(item) && !isLockedVisibleApp(item) && !hiddenSeen.has(item)) {
        hiddenSeen.add(item)
        hidden.push(item)
      }
    }
  }

  return {
    order,
    hidden,
    density: isHomeDensity(input.density) ? input.density : DEFAULT_HOME_LAYOUT.density,
    showLabels: typeof input.showLabels === 'boolean' ? input.showLabels : DEFAULT_HOME_LAYOUT.showLabels,
  }
}

/** Visible apps in their configured Home order. */
export function visibleHomeApps(layout: HomeLayout): AppId[] {
  const hiddenSet = new Set(layout.hidden)
  return layout.order.filter((app) => !hiddenSet.has(app))
}

/** Hidden apps in their relative order. */
export function hiddenHomeApps(layout: HomeLayout): AppId[] {
  const hiddenSet = new Set(layout.hidden)
  return layout.order.filter((app) => hiddenSet.has(app))
}

/** Moves a visible app to `toVisibleIndex` within the visible list, keeping hidden apps intact. */
export function moveVisibleHomeApp(layout: HomeLayout, app: AppId, toVisibleIndex: number): HomeLayout {
  const hiddenSet = new Set(layout.hidden)
  const visible = visibleHomeApps(layout)
  const fromIndex = visible.indexOf(app)
  if (fromIndex === -1) return layout
  const clampedTarget = Math.max(0, Math.min(visible.length - 1, Math.round(toVisibleIndex)))
  if (fromIndex === clampedTarget) return layout

  const nextVisible = [...visible]
  nextVisible.splice(fromIndex, 1)
  nextVisible.splice(clampedTarget, 0, app)

  let cursor = 0
  const nextOrder = layout.order.map((item) => (hiddenSet.has(item) ? item : nextVisible[cursor++]))
  return { ...layout, order: nextOrder }
}

/** Moves a visible app up (-1) or down (+1) by one slot. */
export function stepVisibleHomeApp(layout: HomeLayout, app: AppId, delta: -1 | 1): HomeLayout {
  const visible = visibleHomeApps(layout)
  const index = visible.indexOf(app)
  if (index === -1) return layout
  return moveVisibleHomeApp(layout, app, index + delta)
}

/** Toggles whether `app` is hidden from Home. Locked apps remain visible. */
export function toggleHomeAppHidden(layout: HomeLayout, app: AppId): HomeLayout {
  if (!isReleasedApp(app) || isLockedVisibleApp(app)) return layout
  const isHidden = layout.hidden.includes(app)
  if (!isHidden) {
    return { ...layout, hidden: [...layout.hidden, app] }
  }
  // Restoring an app places it at the end of visible apps so the player sees it right away at the tail.
  const withoutApp = layout.order.filter((item) => item !== app)
  const nextHidden = layout.hidden.filter((item) => item !== app)
  const hiddenSet = new Set(nextHidden)
  const nextOrder = [
    ...withoutApp.filter((item) => !hiddenSet.has(item)),
    app,
    ...withoutApp.filter((item) => hiddenSet.has(item)),
  ]
  return { ...layout, order: nextOrder, hidden: nextHidden }
}

/** Whether `layout` matches the factory default configuration. */
export function isDefaultHomeLayout(layout: HomeLayout): boolean {
  return (
    layout.density === DEFAULT_HOME_LAYOUT.density &&
    layout.showLabels === DEFAULT_HOME_LAYOUT.showLabels &&
    layout.hidden.length === 0 &&
    layout.order.length === DEFAULT_HOME_LAYOUT.order.length &&
    layout.order.every((app, index) => app === DEFAULT_HOME_LAYOUT.order[index])
  )
}
