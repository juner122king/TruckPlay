/**
 * Where a bar puts its tab bar and search field, in pixels from the bar's left: worked out here rather than
 * left to the browser's layout, so changes between states are a plain move and clip of each, smooth and
 * blur-safe.
 *
 * - `barLayout`: shared top-bar layout used by domestic apps (Douyin, Ximalaya, etc.).
 * - `dockLayout`: Apple Music's iOS 27 foot dock layout (expanded 2-row, folded 1-row on scroll, searching).
 */

/** The circles' size (the bar's height) where none is measured. */
export const CIRCLE = 76
/** Between the tab bar and the search circle or field. */
export const INNER = 14
/** Between the bar's sides' things and the middle. */
export const GAP = 16

/** Apple Music foot dock defaults. */
export const DOCK_CIRCLE = 72
export const DOCK_INNER = 12
export const DOCK_MAX_GROUP = 780

export interface BarSizes {
  /** The bar's width. */
  bar: number
  /** The width of what's at its left (Back; 0 without it) and right (Sign In, the account; 0 without). */
  start: number
  end: number
  /** The tab bar's own width, its tabs all showing. */
  tabs: number
  /** The circles' size, the bar's height ([`CIRCLE`] when not given). */
  circle?: number
}

export interface Place {
  left: number
  width: number
}

/**
 * How a piece is drawn, between its two places, without changing its layout (a move or resize of glass,
 * blurred, makes the blur around it, the sidebar's, glitch): laid out once at the larger of its places
 * (`box`), slid (`shift`) to where it shows and cut from the right (`cut`) to its size there, its corners
 * rounded.
 */
export function framed(box: Place, shown: Place): { left: number; width: number; shift: number; cut: number } {
  return { left: box.left, width: box.width, shift: shown.left - box.left, cut: Math.max(0, box.width - shown.width) }
}

export function barLayout(sizes: BarSizes, searching: boolean): { tabs: Place; search: Place } {
  const circle = sizes.circle ?? CIRCLE
  const from = sizes.start > 0 ? sizes.start + GAP : 0
  const to = sizes.bar - (sizes.end > 0 ? sizes.end + GAP : 0)
  if (searching) {
    const field = from + circle + INNER
    return {
      tabs: { left: from, width: circle },
      search: { left: field, width: Math.max(circle, to - field) },
    }
  }
  const group = sizes.tabs + INNER + circle
  const centred = (sizes.bar - group) / 2
  // Centred if it's clear of the sides; as near the middle as it can be if not; from the left if it can't be.
  const left = Math.max(from, Math.min(centred, to - group))
  return {
    tabs: { left, width: sizes.tabs },
    search: { left: left + sizes.tabs + INNER, width: circle },
  }
}

export type DockMode = 'expanded' | 'folded' | 'searching'

export interface DockSizes {
  /** The foot dock's inner width. */
  bar: number
  /** The tab bar's natural width when all tabs show. */
  tabs: number
  /** The circles' size, the row's height ([`DOCK_CIRCLE`] when not given). */
  circle?: number
}

export interface DockLayout {
  tabs: Place
  search: Place
  mini: Place
  /** Whether the mini player sits on the same row as tabs + search (`true` when folded). */
  inline: boolean
}

export function dockLayout(sizes: DockSizes, mode: DockMode): DockLayout {
  const circle = sizes.circle ?? DOCK_CIRCLE
  const bar = Math.max(circle * 3 + DOCK_INNER * 2, sizes.bar)
  const tabsNatural = Math.min(sizes.tabs, Math.max(circle, bar - circle - DOCK_INNER))
  const expandedGroup = tabsNatural + DOCK_INNER + circle
  const dockWidth = Math.min(bar, Math.max(expandedGroup, DOCK_MAX_GROUP))
  const dockLeft = Math.max(0, (bar - dockWidth) / 2)

  if (mode === 'searching') {
    const fieldLeft = dockLeft + circle + DOCK_INNER
    return {
      tabs: { left: dockLeft, width: circle },
      search: { left: fieldLeft, width: Math.max(circle, dockWidth - circle - DOCK_INNER) },
      mini: { left: dockLeft, width: dockWidth },
      inline: false,
    }
  }

  if (mode === 'folded') {
    const miniLeft = dockLeft + circle + DOCK_INNER
    const miniWidth = Math.max(circle, dockWidth - 2 * (circle + DOCK_INNER))
    return {
      tabs: { left: dockLeft, width: circle },
      mini: { left: miniLeft, width: miniWidth },
      search: { left: dockLeft + dockWidth - circle, width: circle },
      inline: true,
    }
  }

  // Expanded: tab bar + search circle centred on the bottom row; mini player centred directly above them.
  const tabsLeft = Math.max(0, (bar - expandedGroup) / 2)
  return {
    tabs: { left: tabsLeft, width: tabsNatural },
    search: { left: tabsLeft + tabsNatural + DOCK_INNER, width: circle },
    mini: { left: dockLeft, width: dockWidth },
    inline: false,
  }
}
