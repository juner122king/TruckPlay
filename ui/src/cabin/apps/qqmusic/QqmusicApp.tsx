import type { QqmusicTrack } from '../../../shared/host'
import { CnMusicApp, type CnMusicAppConfig, type CnMusicHeroActionContext } from '../cnMusic/CnMusicApp'
import {
  CalendarDayGlyph,
  DiamondVipGlyph,
  DiscoverGlyph,
  FlameGlyph,
  QqmusicMarkGlyph,
  TrendGlyph,
} from '../cnMusic/glyphs'
import { HomeGlyph, LibraryGlyph, RadioGlyph } from '../music/glyphs'
import { DISCOVER_CATEGORIES, HOT_SEARCH_TAGS, type MyCategory, qqmusicStore, type QqmusicTab } from './qqmusic'

function QqmusicHeroCards({
  tracks,
  currentDateNumber,
  goTab,
  openChartInDiscover,
  playTrack,
}: CnMusicHeroActionContext<QqmusicTrack, QqmusicTab>) {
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
          <span className="cnm-hero-badge">每日热歌</span>
        </div>
        <span className="cnm-hero-sub">一键开听今日精选好歌</span>
      </button>

      <button type="button" className="cnm-hero-card hero-radio" onClick={() => goTab('radio')}>
        <div className="cnm-hero-top">
          <span className="cnm-hero-icon">
            <RadioGlyph size={26} />
          </span>
          <span className="cnm-hero-badge">随心听电台</span>
        </div>
        <span className="cnm-hero-sub">车载场景电台省心连播</span>
      </button>

      <button type="button" className="cnm-hero-card hero-soar" onClick={() => openChartInDiscover('62')}>
        <div className="cnm-hero-top">
          <span className="cnm-hero-icon">
            <FlameGlyph size={26} />
          </span>
          <span className="cnm-hero-badge">巅峰飙升</span>
        </div>
        <span className="cnm-hero-sub">全网热度实时上升榜</span>
      </button>

      <button type="button" className="cnm-hero-card hero-trend" onClick={() => openChartInDiscover('4')}>
        <div className="cnm-hero-top">
          <span className="cnm-hero-icon">
            <TrendGlyph size={26} />
          </span>
          <span className="cnm-hero-badge">流行指数</span>
        </div>
        <span className="cnm-hero-sub">近期高人气趋势热曲</span>
      </button>
    </>
  )
}

const QQMUSIC_CONFIG: CnMusicAppConfig<QqmusicTrack, QqmusicTab, MyCategory> = {
  brand: {
    store: qqmusicStore,
    brandName: 'QQ音乐',
    brandMark: <QqmusicMarkGlyph size={22} />,
    nowClassName: 'qqmusic-now',
    defaultDuration: 240,
    tonearmAccent: '#1ecc94',
    supportsLyrics: true,
    supportsLoginRequired: true,
    syncSidebarWords: false,
    vipIcon: <DiamondVipGlyph size={20} />,
    getVipBadge: (track) => (track.payPlay === 1 ? 'VIP' : null),
  },
  appClassName: 'qqmusic-app',
  searchFieldId: 'qqmusic-search-input',
  navAriaLabel: 'QQ音乐导航',
  navTabs: [
    { id: 'recommend', label: '推荐', icon: (on) => <HomeGlyph size={28} on={on} /> },
    { id: 'discover', label: '乐馆', icon: (on) => <DiscoverGlyph size={28} on={on} /> },
    { id: 'radio', label: '电台', icon: () => <RadioGlyph size={28} /> },
    { id: 'my', label: '我的', icon: () => <LibraryGlyph size={28} /> },
  ],
  discoverTitle: '乐馆',
  discoverAriaLabel: '巅峰榜与特色榜分类',
  discoverCategories: DISCOVER_CATEGORIES,
  hotSearchTags: HOT_SEARCH_TAGS,
  recommendSongsHeading: '巅峰热歌榜',
  qrNoticeCopy: '请在电脑桌面使用手机 QQ 或微信扫码，即可解锁曲库播放、个人歌单与绿钻 VIP 权益。',
  myEmptyHeading: '登录 QQ 音乐',
  myEmptyCopy: '支持手机 QQ 或微信扫码登录，在座舱内同步「我喜欢」、自建/收藏歌单、关注歌手与绿钻 VIP 曲库。',
  myEmptyEmblem: <QqmusicMarkGlyph size={56} />,
  myCategories: [
    { id: 'all', label: '全部' },
    { id: 'created', label: '自建' },
    { id: 'collected', label: '收藏' },
    { id: 'artist', label: '歌手' },
  ],
  accountLabelFallback: 'QQ音乐账号',
  accountDefaultName: 'QQ音乐账号',
  vipDotIcon: <DiamondVipGlyph size={11} />,
  vipTierIcon: <DiamondVipGlyph size={13} />,
  vipTierLabel: (vipType) => (vipType >= 2 ? '豪华绿钻' : vipType === 1 ? '绿钻 VIP' : '已登录'),
  HeroCards: QqmusicHeroCards,
  thirdTab: {
    kind: 'radio',
    id: 'radio',
    title: '电台',
    heroHeading: 'QQ音乐随心听',
    heroDesc: '官方精选主题与场景电台，点开即播，陪伴每一段长途旅程。',
    sectionHeading: '精选电台',
  },
  showPlayCountAlways: false,
  radioCardStyle: 'listeners',
  emptyArtistsText: '暂无关注歌手',
  radioUnitLabel: '首歌曲',
}

export function QqmusicApp() {
  return <CnMusicApp config={QQMUSIC_CONFIG} />
}
