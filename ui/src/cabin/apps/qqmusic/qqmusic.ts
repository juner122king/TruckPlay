import type { QqmusicTrack } from '../../../shared/host'
import {
  type CnMusicCategory,
  type CnMusicPlayMode,
  type CnMusicState,
  type CollectionKind,
  createCnMusicStore,
  parseLrc,
  type PlaybackNotice,
  type UserProfile,
} from '../cnMusic/createStore'

export type QqmusicCategory = CnMusicCategory
export type QqmusicTab = 'recommend' | 'discover' | 'radio' | 'my' | 'search'
export type MyCategory = 'all' | 'created' | 'collected' | 'artist'
export type QqmusicPlayMode = CnMusicPlayMode
export type { CollectionKind, PlaybackNotice, UserProfile }
export type QqmusicState = CnMusicState<QqmusicTrack, QqmusicTab, MyCategory>
export { parseLrc }

export const DISCOVER_CATEGORIES: QqmusicCategory[] = [
  { id: '26', name: '热歌榜', kind: 'brand' },
  { id: '62', name: '飙升榜', kind: 'brand' },
  { id: '27', name: '新歌榜', kind: 'brand' },
  { id: '4', name: '流行指数', kind: 'brand' },
  { id: '5', name: '内地榜', kind: 'genre' },
  { id: '3', name: '欧美榜', kind: 'genre' },
  { id: '58', name: '说唱榜', kind: 'genre' },
  { id: '57', name: '电音榜', kind: 'genre' },
  { id: '29', name: '影视金曲', kind: 'genre' },
  { id: '72', name: '动漫音乐', kind: 'genre' },
]

export const CHARTS = DISCOVER_CATEGORIES

export const HOT_SEARCH_TAGS = ['周杰伦', '林俊杰', '陈奕迅', '车载流行', '经典粤语', '公路民谣', '节奏电音'] as const

export const qqmusicStore = createCnMusicStore<QqmusicTrack, QqmusicTab, MyCategory>({
  service: 'qqmusic',
  albumName: 'QQ音乐',
  defaultUserNickname: 'QQ音乐用户',
  defaultDiscoverChartId: '26',
  defaultDuration: 240,
  vipTierName: ' QQ 音乐绿钻 VIP',
  supportsLyrics: true,
  supportsLoginRequired: true,
  radioMode: 'topTab',
  radioQuestion: 'radioSongs',
  fallbackEmptyUserPlaylists: false,
  userPlaylistsTimeoutMs: 3000,
  isSyntheticPlaylist: (id) => id.startsWith('user_') || id.startsWith('qqm_rec_'),
  isVipTrack: (track) => track.payPlay === 1,
  markTrackVipFlag: (track) => (track.payPlay === undefined ? { ...track, payPlay: 1 } : track),
  radioSubtitle: (radio) => (radio.djName ? `${radio.djName} · 随心听` : '官方电台'),
  artistDefaultSubtitle: '关注歌手',
  async loadMock() {
    const m = await import('./mock')
    return {
      tracks: m.MOCK_TRACKS,
      userPlaylists: m.DEFAULT_USER_PLAYLISTS,
      userRadios: m.MOCK_RADIOS,
      userArtists: m.DEFAULT_USER_ARTISTS,
      recommendedPlaylists: m.MOCK_RECOMMENDED_PLAYLISTS,
      previewProfile: m.PREVIEW_USER_PROFILE,
      previewLyricsLrc: m.MOCK_LYRICS_LRC,
      previewTrackIndex: 0,
      previewLikedIds: [m.MOCK_TRACKS[0].id, m.MOCK_TRACKS[2].id],
      getFallbackTracksForPlaylist: m.getFallbackTracksForPlaylist,
      getFallbackTracksForRadio: m.getFallbackTracksForRadio,
      getFallbackTracksForArtist: m.getFallbackTracksForArtist,
    }
  },
})

export const useQqmusic = qqmusicStore.useStore
export const hydrateQqmusicPreview = qqmusicStore.hydratePreview
export const requestLyrics = qqmusicStore.requestLyrics
export const sendStart = qqmusicStore.sendStart
export const sendSignIn = qqmusicStore.sendSignIn
export const sendSignOut = qqmusicStore.sendSignOut
export const selectTab = qqmusicStore.selectTab
export const selectMyCategory = qqmusicStore.selectMyCategory
export const selectDiscoverChart = qqmusicStore.selectDiscoverChart
export const searchSongs = qqmusicStore.searchSongs
export const selectPlaylist = qqmusicStore.selectPlaylist
export const selectRadio = qqmusicStore.selectRadio
export const selectArtist = qqmusicStore.selectArtist
export const backToPlaylists = qqmusicStore.backToPlaylists
export const togglePlayMode = qqmusicStore.togglePlayMode
export const toggleLike = qqmusicStore.toggleLike
export const toggleQueue = qqmusicStore.toggleQueue
export const toggleFullscreenPlayer = qqmusicStore.toggleFullscreenPlayer
export const clearQueue = qqmusicStore.clearQueue
export const removeFromQueue = qqmusicStore.removeFromQueue
export const playQueueTrack = qqmusicStore.playQueueTrack
export const isPlaybackPending = qqmusicStore.isPlaybackPending
export const formatPlaybackNotice = qqmusicStore.formatPlaybackNotice
export const dismissPlaybackNotice = qqmusicStore.dismissPlaybackNotice
export const receiveState = qqmusicStore.receiveState
export const receiveAnswer = qqmusicStore.receiveAnswer
export const advanceOnTrackEnd = qqmusicStore.advanceOnTrackEnd
export const receivePlayback = qqmusicStore.receivePlayback
export const positionOf = qqmusicStore.positionOf
export const play = qqmusicStore.play
export const playShuffled = qqmusicStore.playShuffled
export const playOrPause = qqmusicStore.playOrPause
export const skip = qqmusicStore.skip
export const seek = qqmusicStore.seek
export const sendVolume = qqmusicStore.sendVolume
export const setVolume = qqmusicStore.setVolume
export const setNowPlaying = qqmusicStore.setNowPlaying
export const usePreviewPlaybackEnd = qqmusicStore.usePreviewPlaybackEnd
export const useQqmusicSource = qqmusicStore.useMediaSource
export const releaseResource = qqmusicStore.releaseResource
