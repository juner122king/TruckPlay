import { beforeEach, describe, expect, it } from 'vitest'
import { rootSectionOf, useSettings } from './settings'

describe('useSettings', () => {
  beforeEach(() => {
    useSettings.setState({ page: 'list', lastSection: 'homeLayout', went: 'none' })
  })

  it('resolves nested pages to their top-level master section', () => {
    expect(rootSectionOf('textSize')).toBe('appearance')
    expect(rootSectionOf('equalizer')).toBe('sound')
    expect(rootSectionOf('searchEngine')).toBe('safari')
    expect(rootSectionOf('clearHistory')).toBe('safari')
    expect(rootSectionOf('homeLayout')).toBe('homeLayout')
    expect(rootSectionOf('list', 'maps')).toBe('maps')
  })

  it('opens external target pages and syncs lastSection for split view', () => {
    useSettings.getState().open('maps')
    expect(useSettings.getState()).toMatchObject({ page: 'maps', lastSection: 'maps', went: 'in' })

    useSettings.getState().open('textSize')
    expect(useSettings.getState()).toMatchObject({ page: 'textSize', lastSection: 'appearance', went: 'in' })

    useSettings.getState().back()
    expect(useSettings.getState()).toMatchObject({ page: 'appearance', went: 'back' })

    useSettings.getState().back()
    expect(useSettings.getState()).toMatchObject({ page: 'list', went: 'back' })
  })

  it('switches master sections without horizontal slide transition', () => {
    useSettings.getState().selectSection('sidebar')
    expect(useSettings.getState()).toMatchObject({ page: 'sidebar', lastSection: 'sidebar', went: 'none' })
  })
})
