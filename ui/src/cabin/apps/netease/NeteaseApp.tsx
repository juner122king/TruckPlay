import type { NeteaseTrack } from '../../../shared/host'
import { CnMusicApp, type CnMusicAppConfig, type CnMusicHeroActionContext } from '../cnMusic/CnMusicApp'
import {
  CalendarDayGlyph,
  CrownGlyph,
  DiscoverGlyph,
  FlameGlyph,
  HeartbeatGlyph,
  NeteaseMarkGlyph,
  RoamingGlyph,
} from '../cnMusic/glyphs'
import { HomeGlyph, LibraryGlyph } from '../music/glyphs'
import { DISCOVER_CATEGORIES, HOT_SEARCH_TAGS, type MyCategory, neteaseStore, type NeteaseTab } from './netease'

function NeteaseHeroCards({
  tracks,
  recommendedPlaylists,
  currentDateNumber,
  goTab,
  playTrack,
  selectPlaylist,
}: CnMusicHeroActionContext<NeteaseTrack, NeteaseTab>) {
  return (
    <>
      <button
        type="button"
        className="cnm-hero-card hero-daily"
        onClick={() => {
          if (tracks.length > 0) playTrack(tracks[0], tracks, 0)
        }}
      >
        <div className="cnm-hero-top">
          <span className="cnm-hero-icon">
            <CalendarDayGlyph size={26} day={currentDateNumber} />
          </span>
          <span className="cnm-hero-badge">每日推荐</span>
        </div>
        <span className="cnm-hero-sub">符合口味的新鲜好歌</span>
      </button>

      <button type="button" className="cnm-hero-card hero-roaming" onClick={() => goTab('roaming')}>
        <div className="cnm-hero-top">
          <span className="cnm-hero-icon">
            <RoamingGlyph size={26} />
          </span>
          <span className="cnm-hero-badge">私人漫游</span>
        </div>
        <span className="cnm-hero-sub">多种听歌模式随心播</span>
      </button>

      <button
        type="button"
        className="cnm-hero-card hero-heartbeat"
        onClick={() => {
          const target = tracks[1] ?? tracks[0]
          const idx = tracks[1] ? 1 : 0
          if (target) playTrack(target, tracks, idx)
        }}
      >
        <div className="cnm-hero-top">
          <span className="cnm-hero-icon">
            <HeartbeatGlyph size={26} />
          </span>
          <span className="cnm-hero-badge">心动模式</span>
        </div>
        <span className="cnm-hero-sub">智能推荐你的红心最爱</span>
      </button>

      <button
        type="button"
        className="cnm-hero-card hero-soar"
        onClick={() =>
          selectPlaylist(
            recommendedPlaylists.find((p) => p.id === '19723756') ?? {
              id: '19723756',
              name: '云音乐飙升榜',
              trackCount: 100,
            },
          )
        }
      >
        <div className="cnm-hero-top">
          <span className="cnm-hero-icon">
            <FlameGlyph size={26} />
          </span>
          <span className="cnm-hero-badge">飙升榜单</span>
        </div>
        <span className="cnm-hero-sub">全网热度实时更新</span>
      </button>
    </>
  )
}

const NETEASE_CONFIG: CnMusicAppConfig<NeteaseTrack, NeteaseTab, MyCategory> = {
  brand: {
    store: neteaseStore,
    brandName: '网易云音乐',
    brandMark: <NeteaseMarkGlyph size={22} />,
    nowClassName: 'netease-now',
    defaultDuration: 215,
    tonearmAccent: '#e60026',
    supportsLyrics: false,
    supportsLoginRequired: false,
    syncSidebarWords: true,
    vipIcon: <CrownGlyph size={20} />,
    getVipBadge: (track) => (track.fee === 4 ? '付费' : track.fee === 1 ? 'VIP' : null),
  },
  appClassName: 'netease-app',
  searchFieldId: 'netease-search-input',
  navAriaLabel: '网易云导航',
  navTabs: [
    { id: 'recommend', label: '推荐', icon: (on) => <HomeGlyph size={28} on={on} /> },
    { id: 'discover', label: '发现', icon: (on) => <DiscoverGlyph size={28} on={on} /> },
    { id: 'roaming', label: '漫游', icon: () => <RoamingGlyph size={28} /> },
    { id: 'my', label: '我的', icon: () => <LibraryGlyph size={28} /> },
  ],
  discoverTitle: '发现',
  discoverAriaLabel: '榜单与曲风分类',
  discoverCategories: DISCOVER_CATEGORIES,
  hotSearchTags: HOT_SEARCH_TAGS,
  recommendSongsHeading: '今日热推好歌',
  qrNoticeCopy: '请在电脑桌面使用网易云音乐手机端扫码，即可同步个人红心歌单与黑胶权益。',
  myEmptyHeading: '登录网易云音乐',
  myEmptyCopy: '扫码登录后，可在座舱内同步「我喜欢的音乐」、自建歌单与黑胶 VIP 曲库。',
  myEmptyEmblem: <NeteaseMarkGlyph size={56} />,
  myCategories: [
    { id: 'all', label: '全部' },
    { id: 'created', label: '自建' },
    { id: 'collected', label: '收藏' },
    { id: 'radio', label: '电台' },
    { id: 'artist', label: '歌手' },
  ],
  accountLabelFallback: '网易云账号',
  accountDefaultName: '网易云音乐账号',
  vipDotIcon: <CrownGlyph size={11} />,
  vipTierIcon: <CrownGlyph size={13} />,
  vipTierLabel: (vipType) => (vipType > 0 ? '黑胶 VIP' : '已登录'),
  HeroCards: NeteaseHeroCards,
  thirdTab: {
    kind: 'roaming',
    id: 'roaming',
    title: '漫游',
    heroHeading: '车载私人漫游电台',
    heroDesc: '根据驾驶节奏与收听偏好持续匹配曲目，长途巡航省心连播。',
    sectionHeading: '漫游推荐曲目',
  },
  showPlayCountAlways: true,
  radioCardStyle: 'programs',
  emptyArtistsText: '暂无收藏歌手',
  radioUnitLabel: '期节目',
}

export function NeteaseApp() {
  return <CnMusicApp config={NETEASE_CONFIG} />
}
