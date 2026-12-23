import type {
  BilibiliBangumiEpisode,
  BilibiliHotSearchItem,
  BilibiliPlayback,
  BilibiliVideo,
  BilibiliVideoPage,
} from '../../../shared/host'

export type BilibiliTab = 'home' | 'movie' | 'live' | 'mine'
export type HomeMode = 'recommend' | 'popular' | 'following'
export type MineSection = 'history' | 'watchLater' | 'favorites' | 'bangumi'
export type SearchFilter = 'videos' | 'users' | 'bangumi' | 'live'
export type SearchOrder = 'totalrank' | 'click' | 'pubdate' | 'dm'
export type ChannelOrder = 'pubdate' | 'click'

export type BilibiliView =
  | { id: string; kind: 'results'; query: string; filter: SearchFilter; order: SearchOrder }
  | { id: string; kind: 'channel'; channel: { mid: string; name: string; avatar?: string | null } }

export interface BilibiliWatched {
  video: BilibiliVideo
  time: number
  duration: number
}

export type BilibiliQueue =
  | {
      kind: 'pages'
      video: BilibiliVideo
      page: number
      pages: BilibiliVideoPage[]
    }
  | {
      kind: 'episodes'
      video: BilibiliVideo
      epId: number
      seasonId?: number
      episodes: BilibiliBangumiEpisode[]
    }

export interface BilibiliProfile {
  mid?: string | null
  name: string
  avatar: string | null
}

export interface VideoRectHole {
  x: number
  y: number
  width: number
  height: number
  radius: number
}

export interface BilibiliState {
  signedIn: boolean | null
  signingIn: boolean
  profile: BilibiliProfile | null
  playing: boolean | null
  playback: (BilibiliPlayback & { at: number; wallAt?: number }) | null
  confirmedBvid: string | null
  hostReady: boolean
  buffering: boolean
  current: BilibiliVideo | null
  open: boolean
  returnToPlayer: boolean
  tab: BilibiliTab
  homeMode: HomeMode
  mineSection: MineSection
  views: BilibiliView[]
  queue: BilibiliQueue | null
  quality: number
  liveQuality: number
  rate: number
  audioOnly: boolean
  crop: boolean
  autoPlayNext: boolean
  searches: string[]
  hotSearches: BilibiliHotSearchItem[]
  watched: BilibiliWatched[]
  volume: number
  muted: boolean
  hole: VideoRectHole | null
  related: BilibiliVideo[] | null
}
