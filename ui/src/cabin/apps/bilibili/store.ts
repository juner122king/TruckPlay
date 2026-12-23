import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { isInHost } from '../../../shared/host'
import type { BilibiliState } from './types'

export const SEARCHES_KEPT = 8
export const WATCHED_KEPT = 24

const IN_HOST = typeof window !== 'undefined' && isInHost()

function sanitizePersisted(persisted: unknown) {
  const s = (persisted ?? {}) as Partial<BilibiliState>
  return {
    searches: Array.isArray(s.searches) ? s.searches.slice(0, SEARCHES_KEPT) : [],
    watched: Array.isArray(s.watched) ? s.watched.slice(0, WATCHED_KEPT) : [],
    volume: typeof s.volume === 'number' ? s.volume : 100,
    muted: Boolean(s.muted),
    quality: typeof s.quality === 'number' ? s.quality : 64,
    liveQuality: typeof s.liveQuality === 'number' ? s.liveQuality : 150,
    rate: typeof s.rate === 'number' ? s.rate : 1.0,
    audioOnly: Boolean(s.audioOnly),
    crop: Boolean(s.crop),
    autoPlayNext: typeof s.autoPlayNext === 'boolean' ? s.autoPlayNext : true,
  }
}

export const useBilibili = create<BilibiliState>()(
  persist(
    (): BilibiliState => ({
      signedIn: IN_HOST ? null : false,
      signingIn: false,
      profile: null,
      playing: false,
      playback: null,
      confirmedBvid: null,
      hostReady: false,
      buffering: false,
      current: null,
      open: false,
      returnToPlayer: false,
      tab: 'home',
      homeMode: 'recommend',
      mineSection: 'history',
      views: [],
      queue: null,
      quality: 64,
      liveQuality: 150,
      rate: 1.0,
      audioOnly: false,
      crop: false,
      autoPlayNext: true,
      searches: [],
      hotSearches: [],
      watched: [],
      volume: 100,
      muted: false,
      hole: null,
      related: null,
    }),
    {
      name: 'westplay.bilibili',
      version: 3,
      storage: createJSONStorage(() => localStorage),
      partialize: (store) => ({
        searches: store.searches,
        watched: store.watched,
        volume: store.volume,
        muted: store.muted,
        quality: store.quality,
        liveQuality: store.liveQuality,
        rate: store.rate,
        audioOnly: store.audioOnly,
        crop: store.crop,
        autoPlayNext: store.autoPlayNext,
      }),
      migrate: sanitizePersisted,
      merge: (stored, current) => ({
        ...current,
        ...sanitizePersisted(stored),
      }),
    },
  ),
)
