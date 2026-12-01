import { describe, expect, it } from 'vitest'
import { barLayout, CIRCLE, DOCK_CIRCLE, DOCK_INNER, DOCK_MAX_GROUP, dockLayout, framed, GAP, INNER } from './barLayout'

const barSizes = { bar: 1000, start: 0, end: 150, tabs: 500 }
const dockSizes = { bar: 1000, tabs: 440 }

describe('the shared top bar', () => {
  it('centres the tabs and search circle and keeps them clear of side buttons', () => {
    const { tabs, search } = barLayout({ ...barSizes, end: 0 }, false)
    const group = 500 + INNER + CIRCLE
    expect(tabs).toEqual({ left: (1000 - group) / 2, width: 500 })
    expect(search).toEqual({ left: tabs.left + 500 + INNER, width: CIRCLE })
    const narrow = barLayout({ bar: 700, start: 64, end: 150, tabs: 500 }, false)
    expect(narrow.tabs.left).toBe(64 + GAP)
  })
})

describe('the Music foot dock', () => {
  it('centres the tab bar and search circle when expanded, with the mini player aligned flush above them', () => {
    const { tabs, search, mini, inline } = dockLayout(dockSizes, 'expanded')
    const group = 440 + DOCK_INNER + DOCK_CIRCLE
    expect(inline).toBe(false)
    expect(tabs).toEqual({ left: (1000 - group) / 2, width: 440 })
    expect(search).toEqual({ left: tabs.left + 440 + DOCK_INNER, width: DOCK_CIRCLE })
    expect(mini).toEqual({ left: tabs.left, width: group })
    expect(mini.left + mini.width).toBe(search.left + search.width)
  })

  it('folds tab bar, mini player and search into one row when scrolled', () => {
    const { tabs, mini, search, inline } = dockLayout(dockSizes, 'folded')
    expect(inline).toBe(true)
    expect(tabs.width).toBe(DOCK_CIRCLE)
    expect(search.width).toBe(DOCK_CIRCLE)
    expect(mini.left).toBe(tabs.left + DOCK_CIRCLE + DOCK_INNER)
    expect(mini.left + mini.width + DOCK_INNER).toBe(search.left)
    expect(search.left + search.width - tabs.left).toBe(DOCK_MAX_GROUP)
  })

  it('folds the tab bar into the close circle and expands Search when searching', () => {
    const { tabs, search, inline } = dockLayout(dockSizes, 'searching')
    expect(inline).toBe(false)
    expect(tabs.width).toBe(DOCK_CIRCLE)
    expect(search.left).toBe(tabs.left + DOCK_CIRCLE + DOCK_INNER)
    expect(search.width).toBe(DOCK_MAX_GROUP - DOCK_CIRCLE - DOCK_INNER)
  })

  it('draws each piece at its larger box, slid and clipped cleanly between modes', () => {
    const expanded = dockLayout(dockSizes, 'expanded')
    const folded = dockLayout(dockSizes, 'folded')
    const searching = dockLayout(dockSizes, 'searching')
    expect(framed(expanded.tabs, folded.tabs)).toEqual({
      left: expanded.tabs.left,
      width: expanded.tabs.width,
      shift: folded.tabs.left - expanded.tabs.left,
      cut: expanded.tabs.width - DOCK_CIRCLE,
    })
    expect(framed(searching.search, expanded.search)).toMatchObject({
      left: searching.search.left,
      shift: expanded.search.left - searching.search.left,
      cut: searching.search.width - DOCK_CIRCLE,
    })
  })

  it('respects a smaller measured circle size and narrower bar width', () => {
    const circle = 60
    const narrow = dockLayout({ bar: 620, tabs: 360, circle }, 'folded')
    expect(narrow.tabs).toEqual({ left: 0, width: circle })
    expect(narrow.search).toEqual({ left: 620 - circle, width: circle })
    expect(narrow.mini).toEqual({ left: circle + DOCK_INNER, width: 620 - 2 * (circle + DOCK_INNER) })
  })
})
