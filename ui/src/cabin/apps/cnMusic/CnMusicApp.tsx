import {
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useKeyboard } from '../../keyboard/store'
import { TextField } from '../../keyboard/TextField'
import { useCabin } from '../../state/store'
import { framed, GAP, INNER, type Place } from '../music/barLayout'
import {
  BackGlyph,
  CloseGlyph,
  NoteGlyph,
  PauseGlyph,
  PersonGlyph,
  PlayGlyph,
  RadioGlyph,
  SearchGlyph,
  ShuffleGlyph,
} from '../music/glyphs'
import type {
  CnMusicArtist,
  CnMusicCategory,
  CnMusicPlaylist,
  CnMusicRadio,
  CnMusicStoreHandle,
  CnMusicTrack,
  UserProfile,
} from './createStore'
import { HeadphonesGlyph, HeartGlyph, QrCodeGlyph, RoamingGlyph, SignOutGlyph } from './glyphs'
import { CnMusicMiniPlayer, CnMusicNowPlaying, type CnMusicPlayerBrand } from './NowPlaying'
import { PlaybackNoticeBanner } from './PlaybackNoticeBanner'
import { QueueDrawer } from './QueueDrawer'
import './cnMusic.css'

export interface CnMusicHeroActionContext<TTrack extends CnMusicTrack, TTab extends string> {
  tracks: TTrack[]
  recommendedPlaylists: CnMusicPlaylist[]
  currentDateNumber: number
  goTab(tab: TTab): void
  openChartInDiscover(chartId: string): void
  playTrack(track: TTrack, list: TTrack[], index: number): void
  selectPlaylist(playlist: CnMusicPlaylist): void
}

export interface CnMusicAppConfig<
  TTrack extends CnMusicTrack = CnMusicTrack,
  TTab extends string = string,
  TMyCategory extends string = string,
> {
  brand: CnMusicPlayerBrand<TTrack, TTab, TMyCategory>
  appClassName: string
  searchFieldId: string
  navAriaLabel: string
  navTabs: readonly { id: Exclude<TTab, 'search'>; label: string; icon(active: boolean): ReactNode }[]
  discoverTitle: string
  discoverAriaLabel: string
  discoverCategories: readonly CnMusicCategory[]
  hotSearchTags: readonly string[]
  recommendSongsHeading: string
  qrNoticeCopy: string
  myEmptyHeading: string
  myEmptyCopy: string
  myEmptyEmblem: ReactNode
  myCategories: readonly { id: TMyCategory; label: string }[]
  accountLabelFallback: string
  accountDefaultName: string
  vipDotIcon: ReactNode
  vipTierIcon: ReactNode
  vipTierLabel(vipType: number): string
  HeroCards: ComponentType<CnMusicHeroActionContext<TTrack, TTab>>
  /** 'roaming' renders NetEase's Roaming mode tab; 'radio' renders QQ Music's Radio stations tab. */
  thirdTab:
    | {
        kind: 'roaming'
        id: TTab
        title: string
        heroHeading: string
        heroDesc: string
        sectionHeading: string
      }
    | {
        kind: 'radio'
        id: TTab
        title: string
        heroHeading: string
        heroDesc: string
        sectionHeading: string
      }
  showPlayCountAlways: boolean
  radioCardStyle: 'programs' | 'listeners'
  emptyArtistsText: string
  radioUnitLabel: string
}

function formatPlayCount(count?: number): string {
  if (!count) return '10万'
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`
  return `${count}`
}

function formatDuration(secs?: number): string {
  if (!secs || !Number.isFinite(secs) || secs <= 0) return ''
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m < 10 ? `0${m}` : m}:${s < 10 ? `0${s}` : s}`
}

function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour >= 5 && hour < 11) return '早上好'
  if (hour >= 11 && hour < 14) return '中午好'
  if (hour >= 14 && hour < 19) return '下午好'
  return '晚上好'
}

interface BarMeasure {
  bar: number
  circle: number
  start: number
  end: number
  tabs: number
}

function computeBarPlaces(sizes: BarMeasure, searching: boolean): { tabs: Place; search: Place } {
  const from = sizes.start > 0 ? sizes.start + GAP : 0
  const to = sizes.bar - (sizes.end > 0 ? sizes.end + GAP : 0)
  if (searching) {
    const fieldLeft = from + sizes.circle + INNER
    return {
      tabs: { left: from, width: sizes.circle },
      search: { left: fieldLeft, width: Math.max(sizes.circle, to - fieldLeft) },
    }
  }
  const group = sizes.tabs + INNER + sizes.circle
  const centred = (sizes.bar - group) / 2
  const left = Math.max(from, Math.min(centred, to - group))
  return {
    tabs: { left, width: sizes.tabs },
    search: { left: left + sizes.tabs + INNER, width: sizes.circle },
  }
}

function barSliceStyle(frame: ReturnType<typeof framed>): CSSProperties {
  return {
    left: frame.left,
    width: frame.width,
    transform: `translateX(${frame.shift}px)`,
    clipPath: `inset(0 ${frame.cut}px 0 0 round calc(var(--cnm-bar) / 2))`,
  }
}

function useBar(
  parts: {
    bar: RefObject<HTMLDivElement | null>
    start: RefObject<HTMLDivElement | null>
    end: RefObject<HTMLDivElement | null>
    tabs: RefObject<HTMLDivElement | null>
  },
  searching: boolean,
) {
  const [sizes, setSizes] = useState<BarMeasure | null>(null)
  const [ready, setReady] = useState(false)
  const { bar, start, end, tabs } = parts

  useLayoutEffect(() => {
    if (!bar.current || !start.current || !end.current || !tabs.current) return
    const measure = () =>
      setSizes({
        bar: bar.current?.clientWidth ?? 0,
        circle: bar.current?.clientHeight || 76,
        start: start.current?.offsetWidth ?? 0,
        end: end.current?.offsetWidth ?? 0,
        tabs: tabs.current?.offsetWidth ?? 0,
      })
    measure()
    const observer = new ResizeObserver(measure)
    for (const el of [bar.current, start.current, end.current, tabs.current]) observer.observe(el)
    const timer = setTimeout(() => setReady(true), 80)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [bar, start, end, tabs])

  if (!sizes) return { ready, tabs: undefined, search: undefined }
  const closed = computeBarPlaces(sizes, false)
  const open = computeBarPlaces(sizes, true)
  const current = searching ? open : closed
  return {
    ready,
    tabs: barSliceStyle(framed(closed.tabs, current.tabs)),
    search: barSliceStyle(framed(open.search, current.search)),
  }
}

/** Shared CarPlay Liquid Glass shell for domestic streaming music apps (NetEase Cloud Music & QQ Music). */
export function CnMusicApp<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  config,
}: {
  config: CnMusicAppConfig<TTrack, TTab, TMyCategory>
}) {
  const { brand } = config
  const { store } = brand
  const {
    signedIn,
    signingIn,
    tracks,
    playlists,
    radios,
    artists,
    recommendedPlaylists,
    currentPlaylist,
    currentCollectionKind,
    currentCollectionSubtitle,
    tab,
    myCategory,
    discoverChartId,
    loading,
    hasPlayback,
    userProfile,
  } = store.useStore(
    useShallow((s) => ({
      signedIn: s.signedIn,
      signingIn: s.signingIn,
      tracks: s.tracks,
      playlists: s.playlists,
      radios: s.radios,
      artists: s.artists,
      recommendedPlaylists: s.recommendedPlaylists,
      currentPlaylist: s.currentPlaylist,
      currentCollectionKind: s.currentCollectionKind,
      currentCollectionSubtitle: s.currentCollectionSubtitle,
      tab: s.tab,
      myCategory: s.myCategory,
      discoverChartId: s.discoverChartId,
      loading: s.loading,
      hasPlayback: Boolean(s.playback),
      userProfile: s.userProfile,
    })),
  )

  const [query, setQuery] = useState('')
  const [beforeSearchTab, setBeforeSearchTab] = useState<Exclude<TTab, 'search'>>(
    'recommend' as Exclude<TTab, 'search'>,
  )
  const [currentDateNumber] = useState(() => new Date().getDate())
  const typing = useKeyboard((s) => s.field?.id === config.searchFieldId)

  const scrollRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const startRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const discoverTabsRef = useRef<HTMLDivElement>(null)
  const leavingTypingRef = useRef(false)
  const wasTypingRef = useRef(typing)

  store.usePreviewPlaybackEnd()

  useEffect(() => {
    store.sendStart()
  }, [store])

  useEffect(() => {
    if (typing) store.useStore.setState({ tab: 'search' as TTab, currentPlaylist: null })
  }, [typing, store])

  useEffect(() => {
    const dismissed = wasTypingRef.current && !typing
    wasTypingRef.current = typing
    if (!dismissed) return
    const deliberate = leavingTypingRef.current
    leavingTypingRef.current = false
    const trimmed = query.trim()
    if (!deliberate && trimmed) {
      store.searchSongs(trimmed)
    }
  }, [typing, query, store])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
  }, [tab, myCategory, currentPlaylist?.id, discoverChartId])

  useEffect(() => {
    if (tab !== 'discover') return
    const activeBtn = discoverTabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    activeBtn?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [discoverChartId, tab])

  const stopTyping = () => {
    if (useKeyboard.getState().field?.id === config.searchFieldId) leavingTypingRef.current = true
    useKeyboard.getState().detach(config.searchFieldId)
  }

  const goTab = (nextTab: TTab) => {
    stopTyping()
    if (nextTab === 'search' && tab !== 'search') {
      setBeforeSearchTab(tab as Exclude<TTab, 'search'>)
    }
    store.selectTab(nextTab)
  }

  const closeSearch = () => {
    stopTyping()
    setQuery('')
    store.selectTab(beforeSearchTab)
  }

  const handleSearchSubmit = () => {
    const trimmed = query.trim()
    if (!trimmed) return
    stopTyping()
    store.searchSongs(trimmed)
  }

  const handleTagClick = (tag: string) => {
    stopTyping()
    setQuery(tag)
    store.searchSongs(tag)
  }

  const openChartInDiscover = (chartId: string) => {
    stopTyping()
    store.useStore.setState({ discoverChartId: chartId })
    store.selectTab('discover' as TTab)
  }

  const searching = tab === 'search'
  const bar = useBar({ bar: barRef, start: startRef, end: endRef, tabs: tabsRef }, searching)

  const myPlaylists = playlists.filter((pl, idx, arr) => {
    if (arr.findIndex((other) => other.id === pl.id) !== idx) return false
    if (myCategory === 'created') return !pl.subscribed
    if (myCategory === 'collected') return Boolean(pl.subscribed)
    return true
  })

  const uniqueRecommended = recommendedPlaylists.filter(
    (pl, idx, arr) => arr.findIndex((other) => other.id === pl.id) === idx,
  )

  return (
    <>
      <section className={`app-panel cnm-app ${config.appClassName}`} aria-label={brand.brandName}>
        <header ref={barRef} className={`cnm-bar${bar.ready ? ' ready' : ''}`}>
          <div ref={startRef} className="cnm-bar-side">
            {currentPlaylist && !typing && (
              <button type="button" className="cnm-round glass" aria-label="返回" onClick={store.backToPlaylists}>
                <BackGlyph size={32} />
              </button>
            )}
          </div>

          <nav className={`cnm-tabs${searching ? ' searching' : ''}`} aria-label={config.navAriaLabel}>
            <div className="cnm-tab-bar glass" style={bar.tabs}>
              <div ref={tabsRef} className="cnm-tab-list" aria-hidden={searching}>
                {config.navTabs.map((item) => {
                  const active = item.id === tab && !typing && !currentPlaylist
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`cnm-tab${active ? ' on' : ''}`}
                      aria-current={active ? 'page' : undefined}
                      tabIndex={searching ? -1 : undefined}
                      onClick={() => goTab(item.id)}
                    >
                      {item.icon(active)}
                      <span>{item.label}</span>
                    </button>
                  )
                })}
              </div>

              <button
                type="button"
                className="cnm-close-search"
                aria-label="关闭搜索"
                aria-hidden={!searching}
                tabIndex={searching ? undefined : -1}
                onClick={closeSearch}
              >
                <CloseGlyph size={28} />
              </button>
            </div>

            <div className={`cnm-search glass${searching ? ' open' : ''}`} style={bar.search}>
              {searching ? (
                <TextField
                  id={config.searchFieldId}
                  value={query}
                  onChange={setQuery}
                  onSubmit={handleSearchSubmit}
                  returnKind="search"
                  hint="搜索歌曲、歌手、专辑…"
                  label="搜索歌曲"
                  icon={<SearchGlyph size={28} />}
                />
              ) : (
                <button
                  type="button"
                  className="cnm-search-button"
                  aria-label="搜索"
                  onClick={() => goTab('search' as TTab)}
                >
                  <SearchGlyph size={30} />
                </button>
              )}
            </div>
          </nav>

          <div ref={endRef} className="cnm-bar-side end">
            {signingIn ? (
              <div className="cnm-signing-pill glass" role="status">
                <span className="cnm-spinner" aria-hidden="true" />
                <span>扫码中…</span>
              </div>
            ) : signedIn && !typing ? (
              <AccountMenu config={config} userProfile={userProfile} onSignOut={store.sendSignOut} />
            ) : !signedIn ? (
              <button type="button" className="cnm-sign-in glass" onClick={store.sendSignIn}>
                扫码登录
              </button>
            ) : null}
          </div>
        </header>

        <div ref={scrollRef} className={`cnm-scroll${hasPlayback ? ' has-mini' : ''}`}>
          {signingIn && (
            <div className="cnm-qr-notice glass" role="status">
              <span className="cnm-qr-icon" aria-hidden="true">
                <QrCodeGlyph size={26} />
              </span>
              <div className="cnm-qr-copy">
                <strong>桌面扫码登录窗口已开启</strong>
                <span>{config.qrNoticeCopy}</span>
              </div>
            </div>
          )}

          <PlaybackNoticeBanner
            store={store}
            vipIcon={brand.vipIcon}
            supportsLoginRequired={brand.supportsLoginRequired}
            className="cnm-inline-notice"
          />

          {/* 1. RECOMMEND VIEW */}
          {tab === 'recommend' && !currentPlaylist && (
            <div className="cnm-page">
              <div className="cnm-page-head">
                <h1 className="cnm-page-title">推荐</h1>
                <span className="cnm-greeting-pill">{getGreeting()}</span>
              </div>

              <section className="cnm-hero-grid" aria-label="快捷听歌模式">
                <config.HeroCards
                  tracks={tracks}
                  recommendedPlaylists={recommendedPlaylists}
                  currentDateNumber={currentDateNumber}
                  goTab={goTab}
                  openChartInDiscover={openChartInDiscover}
                  playTrack={store.play}
                  selectPlaylist={store.selectPlaylist}
                />
              </section>

              <section className="cnm-section">
                <div className="cnm-section-head">
                  <h2>推荐歌单</h2>
                </div>
                <PlaylistGrid
                  playlists={uniqueRecommended}
                  onSelect={store.selectPlaylist}
                  showPlayCountAlways={config.showPlayCountAlways}
                />
              </section>

              <section className="cnm-section">
                <div className="cnm-section-head">
                  <h2>{config.recommendSongsHeading}</h2>
                </div>
                <SongListView store={store} getVipBadge={brand.getVipBadge} tracks={tracks} loading={loading} />
              </section>
            </div>
          )}

          {/* 2. DISCOVER / CHARTS VIEW */}
          {tab === 'discover' && !currentPlaylist && (
            <div className="cnm-page">
              <div className="cnm-page-head">
                <h1 className="cnm-page-title">{config.discoverTitle}</h1>
              </div>

              <div ref={discoverTabsRef} className="cnm-sub-tabs" role="tablist" aria-label={config.discoverAriaLabel}>
                {config.discoverCategories.map((c) => {
                  const active = discoverChartId === c.id
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`cnm-pill ${c.kind === 'brand' ? 'brand' : 'genre'}${active ? ' active' : ''}`}
                      onClick={() => store.selectDiscoverChart(c.id)}
                    >
                      {c.name}
                    </button>
                  )
                })}
              </div>

              <SongListView store={store} getVipBadge={brand.getVipBadge} tracks={tracks} loading={loading} showRank />
            </div>
          )}

          {/* 3. THIRD TAB: ROAMING (NetEase) OR RADIO (QQ Music) */}
          {tab === config.thirdTab.id && !currentPlaylist && (
            <div className="cnm-page">
              <div className="cnm-page-head">
                <h1 className="cnm-page-title">{config.thirdTab.title}</h1>
                {config.thirdTab.kind === 'radio' && loading && <span className="cnm-sync-badge">正在加载…</span>}
              </div>

              {config.thirdTab.kind === 'roaming' ? (
                <>
                  <div className="cnm-feature-hero">
                    <div className="cnm-feature-badge" aria-hidden="true">
                      <RoamingGlyph size={38} />
                    </div>
                    <div className="cnm-feature-info">
                      <h2>{config.thirdTab.heroHeading}</h2>
                      <p>{config.thirdTab.heroDesc}</p>
                      <div className="cnm-feature-actions">
                        <button
                          type="button"
                          className="cnm-btn-primary"
                          onClick={() => {
                            if (tracks.length > 0) store.play(tracks[0], tracks, 0)
                          }}
                        >
                          <PlayGlyph size={20} />
                          <span>开始漫游播放</span>
                        </button>
                        <button
                          type="button"
                          className="cnm-btn-secondary"
                          onClick={() => store.playShuffled(tracks)}
                          disabled={tracks.length === 0}
                        >
                          <ShuffleGlyph size={20} />
                          <span>随机切换</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <section className="cnm-section">
                    <div className="cnm-section-head">
                      <h2>{config.thirdTab.sectionHeading}</h2>
                    </div>
                    <SongListView store={store} getVipBadge={brand.getVipBadge} tracks={tracks} loading={loading} />
                  </section>
                </>
              ) : (
                <>
                  <div className="cnm-feature-hero">
                    <div className="cnm-feature-badge" aria-hidden="true">
                      <RadioGlyph size={38} />
                    </div>
                    <div className="cnm-feature-info">
                      <h2>{config.thirdTab.heroHeading}</h2>
                      <p>{config.thirdTab.heroDesc}</p>
                      <div className="cnm-feature-actions">
                        <button
                          type="button"
                          className="cnm-btn-primary"
                          disabled={radios.length === 0}
                          onClick={() => {
                            if (radios[0]) store.selectRadio(radios[0])
                          }}
                        >
                          <PlayGlyph size={20} />
                          <span>进入热门电台</span>
                        </button>
                        <button
                          type="button"
                          className="cnm-btn-secondary"
                          disabled={radios.length === 0}
                          onClick={() => {
                            if (radios.length > 0) {
                              const picked = radios[Math.floor(Math.random() * radios.length)]
                              if (picked) store.selectRadio(picked)
                            }
                          }}
                        >
                          <ShuffleGlyph size={20} />
                          <span>随机电台</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <section className="cnm-section">
                    <div className="cnm-section-head">
                      <h2>{config.thirdTab.sectionHeading}</h2>
                    </div>
                    {loading && radios.length === 0 ? (
                      <SkeletonGrid />
                    ) : radios.length === 0 ? (
                      <div className="cnm-list-empty">暂无可用电台</div>
                    ) : (
                      <RadioGrid radios={radios} onSelect={store.selectRadio} style={config.radioCardStyle} />
                    )}
                  </section>
                </>
              )}
            </div>
          )}

          {/* 4. MY MUSIC VIEW */}
          {tab === 'my' && !currentPlaylist && (
            <div className="cnm-page">
              <div className="cnm-page-head">
                <h1 className="cnm-page-title">我的</h1>
                {loading && <span className="cnm-sync-badge">正在同步…</span>}
              </div>

              {!signedIn ? (
                <div className="cnm-empty-card">
                  <span className="cnm-empty-emblem" aria-hidden="true">
                    {config.myEmptyEmblem}
                  </span>
                  <h2>{config.myEmptyHeading}</h2>
                  <p>{config.myEmptyCopy}</p>
                  <button type="button" className="cnm-btn-primary large" onClick={store.sendSignIn}>
                    桌面扫码登录
                  </button>
                </div>
              ) : (
                <>
                  <div className="cnm-sub-tabs" role="tablist" aria-label="我的曲库分类">
                    {config.myCategories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        role="tab"
                        aria-selected={myCategory === cat.id}
                        className={`cnm-pill brand${myCategory === cat.id ? ' active' : ''}`}
                        onClick={() => store.selectMyCategory(cat.id)}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  {myCategory === 'radio' ? (
                    loading && radios.length === 0 ? (
                      <SkeletonGrid />
                    ) : radios.length === 0 ? (
                      <div className="cnm-list-empty">暂无订阅电台</div>
                    ) : (
                      <RadioGrid radios={radios} onSelect={store.selectRadio} style={config.radioCardStyle} />
                    )
                  ) : myCategory === 'artist' ? (
                    loading && artists.length === 0 ? (
                      <SkeletonGrid round />
                    ) : artists.length === 0 ? (
                      <div className="cnm-list-empty">{config.emptyArtistsText}</div>
                    ) : (
                      <ArtistGrid artists={artists} onSelect={store.selectArtist} />
                    )
                  ) : loading && myPlaylists.length === 0 ? (
                    <SkeletonGrid />
                  ) : myPlaylists.length === 0 ? (
                    <div className="cnm-list-empty">暂无{myCategory === 'collected' ? '收藏' : '自建'}歌单</div>
                  ) : (
                    <PlaylistGrid
                      playlists={myPlaylists}
                      onSelect={store.selectPlaylist}
                      showCount
                      showPlayCountAlways={config.showPlayCountAlways}
                    />
                  )}
                </>
              )}
            </div>
          )}

          {/* 5. SEARCH VIEW */}
          {tab === 'search' && !currentPlaylist && (
            <div className="cnm-page">
              <div className="cnm-page-head">
                <h1 className="cnm-page-title">搜索</h1>
                {query.trim() && (
                  <button type="button" className="cnm-search-go" onClick={handleSearchSubmit}>
                    立即搜索
                  </button>
                )}
              </div>

              <div className="cnm-search-tags">
                <span className="cnm-tags-label">大家都在搜</span>
                <div className="cnm-sub-tabs">
                  {config.hotSearchTags.map((tag, idx) => (
                    <button
                      key={tag}
                      type="button"
                      className={`cnm-pill ${idx < 2 ? 'brand' : 'genre'}${query.trim() === tag ? ' active' : ''}`}
                      onClick={() => handleTagClick(tag)}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>

              <section className="cnm-section">
                <div className="cnm-section-head">
                  <h2>{query.trim() ? `搜索结果：“${query.trim()}”` : '推荐热搜好歌'}</h2>
                </div>
                <SongListView store={store} getVipBadge={brand.getVipBadge} tracks={tracks} loading={loading} />
              </section>
            </div>
          )}

          {/* 6. PLAYLIST / RADIO / ARTIST DETAIL VIEW */}
          {currentPlaylist && (
            <div className="cnm-page">
              <div className="cnm-collection-head">
                <div className={`cnm-collection-cover${currentCollectionKind === 'artist' ? ' round' : ''}`}>
                  {currentPlaylist.coverImgUrl ? (
                    <img src={currentPlaylist.coverImgUrl} alt="" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="cnm-cover-fallback" aria-hidden="true">
                      {currentCollectionKind === 'artist' ? (
                        <PersonGlyph size={56} />
                      ) : currentCollectionKind === 'radio' && config.radioCardStyle === 'listeners' ? (
                        <RadioGlyph size={56} />
                      ) : (
                        <NoteGlyph size={56} />
                      )}
                    </span>
                  )}
                </div>

                <div className="cnm-collection-meta">
                  <h1 className="cnm-collection-title">{currentPlaylist.name}</h1>
                  <p className="cnm-collection-sub">
                    {currentCollectionSubtitle && <span>{currentCollectionSubtitle} · </span>}
                    <span>
                      {tracks.length > 0 ? tracks.length : currentPlaylist.trackCount}{' '}
                      {currentCollectionKind === 'radio'
                        ? config.radioUnitLabel
                        : currentCollectionKind === 'artist'
                          ? '首热门单曲'
                          : '首歌曲'}
                    </span>
                    {loading && <span className="cnm-sync-badge">· 正在同步…</span>}
                  </p>
                  <div className="cnm-collection-actions">
                    <button
                      type="button"
                      className="cnm-btn-primary"
                      disabled={tracks.length === 0}
                      onClick={() => {
                        if (tracks.length > 0) store.play(tracks[0], tracks, 0)
                      }}
                    >
                      <PlayGlyph size={20} />
                      <span>播放全部</span>
                    </button>
                    <button
                      type="button"
                      className="cnm-btn-secondary"
                      disabled={tracks.length === 0}
                      onClick={() => store.playShuffled(tracks)}
                    >
                      <ShuffleGlyph size={20} />
                      <span>随机播放</span>
                    </button>
                  </div>
                </div>
              </div>

              <SongListView store={store} getVipBadge={brand.getVipBadge} tracks={tracks} loading={loading} />
            </div>
          )}
        </div>

        <CnMusicMiniPlayer brand={brand} aside={typing} />
        <QueueDrawer store={store} getVipBadge={brand.getVipBadge} />
      </section>

      <CnMusicNowPlaying brand={brand} />
    </>
  )
}

function SkeletonGrid({ round = false }: { round?: boolean }) {
  return (
    <div className="cnm-playlists-grid" aria-busy="true">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="cnm-pl-skeleton">
          <div className={`cnm-pl-skel-cover${round ? ' round' : ''}`} />
          <div className="cnm-pl-skel-line" />
        </div>
      ))}
    </div>
  )
}

function AccountMenu<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  config,
  userProfile,
  onSignOut,
}: {
  config: CnMusicAppConfig<TTrack, TTab, TMyCategory>
  userProfile: UserProfile | null
  onSignOut(): void
}) {
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const vipType = userProfile?.vipType ?? 0
  const isVip = vipType > 0

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={boxRef} className="cnm-account">
      <button
        type="button"
        className={`cnm-me glass${isVip ? ' vip' : ''}`}
        aria-label={userProfile?.nickname ? `账号：${userProfile.nickname}` : config.accountLabelFallback}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
      >
        {userProfile?.avatarUrl ? (
          <img src={userProfile.avatarUrl} alt="" referrerPolicy="no-referrer" draggable={false} />
        ) : (
          <PersonGlyph size={32} />
        )}
        {isVip && (
          <span className="cnm-me-vip-dot" aria-hidden="true">
            {config.vipDotIcon}
          </span>
        )}
      </button>

      {open && (
        <div className="cnm-account-menu" role="menu" aria-label="账号菜单">
          <div className="cnm-account-profile">
            <span className="cnm-account-name">{userProfile?.nickname || config.accountDefaultName}</span>
            <span className={`cnm-account-tier${isVip ? ' vip' : ''}`}>
              {isVip && config.vipTierIcon}
              <span>{config.vipTierLabel(vipType)}</span>
            </span>
          </div>
          <button
            type="button"
            role="menuitem"
            className="cnm-account-signout"
            onClick={() => {
              setOpen(false)
              onSignOut()
            }}
          >
            <SignOutGlyph size={20} />
            <span>退出登录</span>
          </button>
        </div>
      )}
    </div>
  )
}

function PlaylistGrid({
  playlists,
  onSelect,
  showCount = false,
  showPlayCountAlways,
}: {
  playlists: CnMusicPlaylist[]
  onSelect(playlist: CnMusicPlaylist): void
  showCount?: boolean
  showPlayCountAlways: boolean
}) {
  const albumArt = useCabin((s) => s.albumArt)
  return (
    <div className="cnm-playlists-grid">
      {playlists.map((pl) => (
        <button key={pl.id} type="button" className="cnm-pl-card" onClick={() => onSelect(pl)}>
          <div className="cnm-pl-thumb">
            {albumArt && pl.coverImgUrl ? (
              <img src={pl.coverImgUrl} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="cnm-cover-fallback" aria-hidden="true">
                <NoteGlyph size={38} />
              </span>
            )}
            {(showPlayCountAlways || (pl.playCount !== undefined && pl.playCount > 0)) && (
              <span className="cnm-pl-play-count">
                <HeadphonesGlyph size={13} />
                <span>{formatPlayCount(pl.playCount)}</span>
              </span>
            )}
          </div>
          <span className="cnm-pl-title">{pl.name}</span>
          {showCount && <span className="cnm-pl-sub">{pl.trackCount} 首歌曲</span>}
        </button>
      ))}
    </div>
  )
}

function RadioGrid({
  radios,
  onSelect,
  style,
}: {
  radios: CnMusicRadio[]
  onSelect(radio: CnMusicRadio): void
  style: 'programs' | 'listeners'
}) {
  const albumArt = useCabin((s) => s.albumArt)
  return (
    <div className="cnm-playlists-grid">
      {radios.map((radio) => (
        <button key={radio.id} type="button" className="cnm-pl-card" onClick={() => onSelect(radio)}>
          <div className="cnm-pl-thumb">
            {albumArt && radio.picUrl ? (
              <img src={radio.picUrl} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="cnm-cover-fallback" aria-hidden="true">
                {style === 'programs' ? <RoamingGlyph size={38} /> : <RadioGlyph size={38} />}
              </span>
            )}
            {style === 'programs'
              ? radio.programCount > 0 && <span className="cnm-pl-play-count">{radio.programCount} 期</span>
              : radio.subCount !== undefined &&
                radio.subCount > 0 && (
                  <span className="cnm-pl-play-count">
                    <HeadphonesGlyph size={13} />
                    <span>{formatPlayCount(radio.subCount)}</span>
                  </span>
                )}
          </div>
          <span className="cnm-pl-title">{radio.name}</span>
          <span className="cnm-pl-sub">
            {style === 'programs' ? (radio.djName ? `by ${radio.djName}` : '播客电台') : radio.djName || '随心听'}
          </span>
        </button>
      ))}
    </div>
  )
}

function ArtistGrid({ artists, onSelect }: { artists: CnMusicArtist[]; onSelect(artist: CnMusicArtist): void }) {
  const albumArt = useCabin((s) => s.albumArt)
  return (
    <div className="cnm-playlists-grid">
      {artists.map((artist) => {
        const subParts: string[] = []
        if (artist.musicSize) subParts.push(`${artist.musicSize} 首单曲`)
        if (artist.albumSize) subParts.push(`${artist.albumSize} 张专辑`)
        return (
          <button
            key={artist.id}
            type="button"
            className="cnm-pl-card cnm-artist-card"
            onClick={() => onSelect(artist)}
          >
            <div className="cnm-pl-thumb cnm-artist-thumb">
              {albumArt && artist.picUrl ? (
                <img src={artist.picUrl} alt="" referrerPolicy="no-referrer" />
              ) : (
                <span className="cnm-cover-fallback" aria-hidden="true">
                  <PersonGlyph size={44} />
                </span>
              )}
            </div>
            <span className="cnm-pl-title">{artist.name}</span>
            {subParts.length > 0 && <span className="cnm-pl-sub">{subParts.join(' · ')}</span>}
          </button>
        )
      })}
    </div>
  )
}

function SongListView<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  store,
  getVipBadge,
  tracks,
  loading,
  showRank = false,
}: {
  store: CnMusicStoreHandle<TTrack, TTab, TMyCategory>
  getVipBadge(track: TTrack): string | null
  tracks: TTrack[]
  loading: boolean
  showRank?: boolean
}) {
  const playback = store.useStore(
    useShallow((s) =>
      s.playback ? { trackId: s.playback.trackId, title: s.playback.title, artist: s.playback.artist } : null,
    ),
  )
  const playing = store.useStore((s) => Boolean(s.playing))
  const likedTrackIds = store.useStore((s) => s.likedTrackIds)
  const albumArt = useCabin((s) => s.albumArt)

  if (loading && tracks.length === 0) {
    return (
      <div className="cnm-list-loading" role="status">
        <span className="cnm-spinner" aria-hidden="true" />
        <span>正在加载歌曲列表…</span>
      </div>
    )
  }

  if (tracks.length === 0) {
    return <div className="cnm-list-empty">暂无歌曲</div>
  }

  return (
    <div className="cnm-song-list">
      {tracks.map((track, idx) => {
        const isCurrent = playback?.trackId
          ? playback.trackId === track.id
          : playback?.title === track.title && playback?.artist === track.artist
        const isUnplayable = track.playable === false
        const vipBadge = getVipBadge(track)
        const isLiked = likedTrackIds.includes(track.id)
        const durText = formatDuration(track.duration)

        return (
          <div
            key={`${track.id}-${idx}`}
            className={`cnm-song-row${isCurrent ? ' is-playing' : ''}${isUnplayable ? ' is-unplayable' : ''}`}
          >
            <button
              type="button"
              className="cnm-song-main"
              onClick={() => store.play(track, tracks, idx)}
              aria-current={isCurrent ? 'true' : undefined}
            >
              <span className="cnm-song-idx">
                {isCurrent ? (
                  <span className="cnm-sound-bars" aria-hidden="true">
                    <i className={`b1${playing ? ' anim' : ''}`} />
                    <i className={`b2${playing ? ' anim' : ''}`} />
                    <i className={`b3${playing ? ' anim' : ''}`} />
                  </span>
                ) : (
                  <span className={`cnm-idx-num${showRank && idx < 3 ? ' top' : ''}`}>{idx + 1}</span>
                )}
              </span>

              <span className="cnm-song-thumb">
                {albumArt && track.artwork ? (
                  <img src={track.artwork} alt="" referrerPolicy="no-referrer" />
                ) : (
                  <span className="cnm-song-thumb-fallback" aria-hidden="true">
                    <NoteGlyph size={24} />
                  </span>
                )}
              </span>

              <span className="cnm-song-body">
                <span className="cnm-song-title-row">
                  <span className="cnm-song-title">{track.title}</span>
                  {vipBadge && <span className="cnm-badge-vip">{vipBadge}</span>}
                  {isUnplayable && <span className="cnm-badge-muted">{vipBadge ? 'VIP限播' : '无音源'}</span>}
                </span>
                <span className="cnm-song-artist">
                  {track.artist}
                  {track.album ? ` · ${track.album}` : ''}
                </span>
              </span>

              {durText && <span className="cnm-song-duration">{durText}</span>}
            </button>

            <button
              type="button"
              className={`cnm-song-action cnm-song-like${isLiked ? ' liked' : ''}`}
              onClick={() => store.toggleLike(track.id)}
              aria-label={isLiked ? `取消喜欢 ${track.title}` : `喜欢 ${track.title}`}
              aria-pressed={isLiked}
            >
              <HeartGlyph size={20} on={isLiked} />
            </button>

            <button
              type="button"
              className="cnm-song-action cnm-song-play"
              onClick={() => {
                if (isCurrent) store.playOrPause()
                else store.play(track, tracks, idx)
              }}
              aria-label={isCurrent && playing ? `暂停 ${track.title}` : `播放 ${track.title}`}
            >
              {isCurrent && playing ? <PauseGlyph size={20} /> : <PlayGlyph size={20} />}
            </button>
          </div>
        )
      })}
    </div>
  )
}
