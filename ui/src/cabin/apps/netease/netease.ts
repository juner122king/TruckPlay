import type { NeteaseTrack } from '../../../shared/host'
import {
  type CnMusicCategory,
  type CnMusicPlayMode,
  type CnMusicState,
  type CollectionKind,
  createCnMusicStore,
  type PlaybackNotice,
  type UserProfile,
} from '../cnMusic/createStore'

export type NeteaseCategory = CnMusicCategory
export type NeteaseTab = 'recommend' | 'discover' | 'roaming' | 'my' | 'search'
export type MyCategory = 'all' | 'created' | 'collected' | 'radio' | 'artist'
export type NeteasePlayMode = CnMusicPlayMode
export type { CollectionKind, PlaybackNotice, UserProfile }
export type NeteaseState = CnMusicState<NeteaseTrack, NeteaseTab, MyCategory>

export const DISCOVER_CATEGORIES: NeteaseCategory[] = [
  { id: '3778678', name: '推荐', kind: 'brand' },
  { id: '19723756', name: '官方', kind: 'brand' },
  { id: '2884035', name: '华语', kind: 'genre' },
  { id: '2809513713', name: '欧美', kind: 'genre' },
  { id: '3779629', name: '流行', kind: 'genre' },
  { id: 'rock', name: '摇滚', kind: 'genre' },
  { id: 'folk', name: '民谣', kind: 'genre' },
  { id: '1978921795', name: '电音', kind: 'genre' },
]

export const CHARTS = DISCOVER_CATEGORIES

export const HOT_SEARCH_TAGS = ['周杰伦', '起风了', '平凡之路', '车载摇滚', '经典民谣', '粤语老歌', '电音慢摇'] as const

export const neteaseStore = createCnMusicStore<NeteaseTrack, NeteaseTab, MyCategory>({
  service: 'netease',
  albumName: '网易云音乐',
  defaultUserNickname: '网易云用户',
  defaultDiscoverChartId: '3778678',
  defaultDuration: 215,
  vipTierName: '网易云黑胶 VIP',
  supportsLyrics: false,
  supportsLoginRequired: false,
  radioMode: 'myCategory',
  radioQuestion: 'radioPrograms',
  roamingChartId: '19723756',
  fallbackEmptyUserPlaylists: true,
  userPlaylistsTimeoutMs: 2000,
  isSyntheticPlaylist: (id) => id.startsWith('user_'),
  isVipTrack: (track) => track.fee === 1 || track.fee === 4,
  markTrackVipFlag: (track) => (track.fee === undefined ? { ...track, fee: 1 } : track),
  radioSubtitle: (radio) => (radio.djName ? `主播 ${radio.djName}` : '订阅电台'),
  artistDefaultSubtitle: '收藏歌手',
  async loadMock() {
    const m = await import('./mock')
    return {
      tracks: m.MOCK_TRACKS,
      userPlaylists: m.DEFAULT_USER_PLAYLISTS,
      userRadios: m.DEFAULT_USER_RADIOS,
      userArtists: m.DEFAULT_USER_ARTISTS,
      recommendedPlaylists: m.MOCK_RECOMMENDED_PLAYLISTS,
      previewProfile: m.PREVIEW_USER_PROFILE,
      previewTrackIndex: 1,
      previewLikedIds: ['1413585838', '186016'],
      getFallbackTracksForPlaylist: m.getFallbackTracksForPlaylist,
      getFallbackTracksForRadio: m.getFallbackTracksForRadio,
      getFallbackTracksForArtist: m.getFallbackTracksForArtist,
      getSpecialChartTracks: (chartId) =>
        chartId === 'rock' ? m.ROCK_TRACKS : chartId === 'folk' ? m.FOLK_TRACKS : null,
    }
  },
})

export const useNetease = neteaseStore.useStore
export const hydrateNeteasePreview = neteaseStore.hydratePreview
export const sendStart = neteaseStore.sendStart
export const sendSignIn = neteaseStore.sendSignIn
export const sendSignOut = neteaseStore.sendSignOut
export const selectTab = neteaseStore.selectTab
export const selectMyCategory = neteaseStore.selectMyCategory
export const selectDiscoverChart = neteaseStore.selectDiscoverChart
export const searchSongs = neteaseStore.searchSongs
export const selectPlaylist = neteaseStore.selectPlaylist
export const selectRadio = neteaseStore.selectRadio
export const selectArtist = neteaseStore.selectArtist
export const backToPlaylists = neteaseStore.backToPlaylists
export const togglePlayMode = neteaseStore.togglePlayMode
export const toggleLike = neteaseStore.toggleLike
export const toggleQueue = neteaseStore.toggleQueue
export const toggleFullscreenPlayer = neteaseStore.toggleFullscreenPlayer
export const clearQueue = neteaseStore.clearQueue
export const removeFromQueue = neteaseStore.removeFromQueue
export const playQueueTrack = neteaseStore.playQueueTrack
export const isPlaybackPending = neteaseStore.isPlaybackPending
export const formatPlaybackNotice = neteaseStore.formatPlaybackNotice
export const dismissPlaybackNotice = neteaseStore.dismissPlaybackNotice
export const receiveState = neteaseStore.receiveState
export const receiveAnswer = neteaseStore.receiveAnswer
export const advanceOnTrackEnd = neteaseStore.advanceOnTrackEnd
export const receivePlayback = neteaseStore.receivePlayback
export const positionOf = neteaseStore.positionOf
export const play = neteaseStore.play
export const playShuffled = neteaseStore.playShuffled
export const playOrPause = neteaseStore.playOrPause
export const skip = neteaseStore.skip
export const seek = neteaseStore.seek
export const sendVolume = neteaseStore.sendVolume
export const setVolume = neteaseStore.setVolume
export const setNowPlaying = neteaseStore.setNowPlaying
export const usePreviewPlaybackEnd = neteaseStore.usePreviewPlaybackEnd
export const useNeteaseSource = neteaseStore.useMediaSource
export const releaseResource = neteaseStore.releaseResource
