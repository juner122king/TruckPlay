import { createContext } from 'react'
import { create } from 'zustand'

export interface SettingsLayoutContextValue {
  split: boolean
  showBack: boolean
}

export const SettingsLayoutContext = createContext<SettingsLayoutContextValue>({
  split: false,
  showBack: true,
})

/** Top-level Setting categories shown in the master sidebar (wide screens) and ListPage (compact screens). */
export type TopSettingsPage =
  | 'homeLayout'
  | 'sidebar'
  | 'appearance'
  | 'wallpaper'
  | 'dashboard'
  | 'nowPlaying'
  | 'sound'
  | 'dateTime'
  | 'notifications'
  | 'maps'
  | 'safari'

/** The Settings app's pages: its list (compact screens), top-level categories, and nested detail pages. */
export type SettingsPage = 'list' | TopSettingsPage | 'textSize' | 'equalizer' | 'searchEngine' | 'clearHistory'

/** The page a page is within, where its back button goes (the list, or its parent category). */
export const PARENT: Partial<Record<SettingsPage, SettingsPage>> = {
  textSize: 'appearance',
  equalizer: 'sound',
  searchEngine: 'safari',
  clearHistory: 'safari',
}

/** Resolves any SettingsPage to its top-level category for highlighting the master rail in split view. */
export function rootSectionOf(page: SettingsPage, fallback: TopSettingsPage = 'homeLayout'): TopSettingsPage {
  if (page === 'list') return fallback
  const parent = PARENT[page]
  if (parent && parent !== 'list') return parent as TopSettingsPage
  return page as TopSettingsPage
}

interface SettingsState {
  /** The page shown; kept while the app is closed, as iOS's Settings comes back where it was. */
  page: SettingsPage
  /** Last top-level category selected, used by wide split-view when `page` is `'list'`. */
  lastSection: TopSettingsPage
  /** Which way the last page change went: a page slides in from the right, back from the left (`none`: no slide). */
  went: 'none' | 'in' | 'back'
  open(page: SettingsPage): void
  selectSection(section: TopSettingsPage): void
  back(): void
}

export const useSettings = create<SettingsState>()((set) => ({
  page: 'list',
  lastSection: 'homeLayout',
  went: 'none',
  open: (page) =>
    set((state) => ({
      page,
      lastSection: page === 'list' ? state.lastSection : rootSectionOf(page, state.lastSection),
      went: 'in',
    })),
  selectSection: (section) => set({ page: section, lastSection: section, went: 'none' }),
  back: () => set((state) => ({ page: PARENT[state.page] ?? 'list', went: 'back' })),
}))
