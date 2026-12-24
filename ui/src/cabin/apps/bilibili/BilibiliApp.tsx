import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { SearchGlyph } from '../../keyboard/glyphs'
import { useKeyboard } from '../../keyboard/store'
import { TextField } from '../../keyboard/TextField'
import {
  type BilibiliTab,
  type BilibiliView,
  goBack,
  openPlayer,
  openResults,
  rememberSearch,
  selectTab,
  sendStart,
  useBilibili,
} from './bilibili'
import { BackGlyph, CloseGlyph, FilmGlyph, HomeGlyph, LiveGlyph, MineGlyph, RefreshGlyph } from './glyphs'
import { NowPlayingBar } from './NowPlayingBar'
import { AccountControl, SigningInBanner } from './shared'
import { HomeTab } from './tabs/HomeTab'
import { LiveTab } from './tabs/LiveTab'
import { MineTab } from './tabs/MineTab'
import { MovieTab } from './tabs/MovieTab'
import { SearchOverlay } from './views/SearchOverlay'
import { ChannelView, ResultsView } from './views/SubViews'
import './bilibili.css'

const FIELD = 'bilibili-search'

const HOME_TABS: { id: BilibiliTab; label: string; icon: ReactNode }[] = [
  { id: 'home', label: '首页', icon: <HomeGlyph /> },
  { id: 'movie', label: '影视', icon: <FilmGlyph /> },
  { id: 'live', label: '直播', icon: <LiveGlyph /> },
  { id: 'mine', label: '我的', icon: <MineGlyph /> },
]

export function BilibiliApp() {
  const tab = useBilibili((store) => store.tab)
  const views = useBilibili((store) => store.views)
  const signedIn = useBilibili((store) => store.signedIn ?? false)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [mountedTabs, setMountedTabs] = useState<Set<BilibiliTab>>(() => new Set([tab]))
  const [refreshKeys, setRefreshKeys] = useState<Record<BilibiliTab, number>>({
    home: 0,
    movie: 0,
    live: 0,
    mine: 0,
  })
  const [refreshing, setRefreshing] = useState(false)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const typing = useKeyboard((state) => state.field?.id === FIELD)

  useEffect(() => {
    sendStart()
  }, [])

  useEffect(() => {
    if (useBilibili.getState().returnToPlayer) openPlayer(true)
  }, [])

  if (!mountedTabs.has(tab)) {
    setMountedTabs((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)))
  }

  const triggerRefresh = useCallback(() => {
    if (refreshing) return
    setRefreshing(true)
    setRefreshKeys((prev) => ({ ...prev, [tab]: prev[tab] + 1 }))
    setTimeout(() => setRefreshing(false), 650)
  }, [refreshing, tab])

  const search = (wanted: string) => {
    const trimmed = wanted.trim()
    if (!trimmed) return
    rememberSearch(trimmed)
    setQuery(trimmed)
    setSearchOpen(false)
    useKeyboard.getState().detach(FIELD)
    openResults(trimmed)
  }

  const back = () => {
    useKeyboard.getState().detach(FIELD)
    setSearchOpen(false)
    const nextTop = views.at(-2)
    setQuery(nextTop?.kind === 'results' ? nextTop.query : '')
    goBack()
  }

  const cancelSearch = () => {
    useKeyboard.getState().detach(FIELD)
    setSearchOpen(false)
    const top = views.at(-1)
    setQuery(top?.kind === 'results' ? top.query : '')
  }

  const openSearchBar = () => {
    const top = views.at(-1)
    if (top?.kind === 'results') setQuery(top.query)
    setSearchOpen(true)
  }

  const top = views.at(-1)
  const searching = searchOpen || typing
  const atHome = views.length === 0 && !searching
  const isMounted = (id: BilibiliTab) => mountedTabs.has(id) || tab === id
  const activeQuery = searching ? query : top?.kind === 'results' ? top.query : query

  return (
    <section className="app-panel bilibili-app" aria-label="哔哩哔哩">
      {/* Single-row CarPlay floating navigation bar */}
      <header className={`bili-top${searching ? ' searching' : ''}`}>
        {searching ? (
          <>
            <button type="button" className="bili-round" aria-label="关闭搜索" onClick={cancelSearch}>
              <CloseGlyph />
            </button>
            <TextField
              id={FIELD}
              value={activeQuery}
              onChange={setQuery}
              onSubmit={() => search(activeQuery)}
              returnKind="search"
              hint="搜索哔哩哔哩视频、番剧、直播、UP主..."
              label="搜索哔哩哔哩"
              icon={<SearchGlyph />}
              autoSelect
            />
            <button type="button" className="bili-cancel-search-btn" onClick={cancelSearch}>
              取消
            </button>
          </>
        ) : views.length > 0 ? (
          <>
            <button type="button" className="bili-round" aria-label="返回" onClick={back}>
              <BackGlyph />
            </button>
            {top?.kind === 'results' ? (
              <TextField
                id={FIELD}
                value={activeQuery}
                onChange={setQuery}
                onSubmit={() => search(activeQuery)}
                returnKind="search"
                hint="搜索哔哩哔哩视频、番剧、直播、UP主..."
                label="搜索哔哩哔哩"
                icon={<SearchGlyph />}
              />
            ) : (
              <div className="bili-top-crumb">
                <span className="bili-top-crumb-title">{top?.channel.name ?? 'UP主主页'}</span>
              </div>
            )}
            <div className="bili-top-actions">
              {top?.kind === 'channel' && (
                <button type="button" className="bili-round" aria-label="搜索哔哩哔哩" onClick={openSearchBar}>
                  <SearchGlyph />
                </button>
              )}
              <AccountControl />
            </div>
          </>
        ) : (
          <>
            <div
              className="bili-segmented-control"
              role="tablist"
              aria-label="哔哩哔哩频道"
              onKeyDown={(e) => {
                const currentIndex = HOME_TABS.findIndex((t) => t.id === tab)
                if (currentIndex < 0) return
                let nextIndex = -1
                if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % HOME_TABS.length
                else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + HOME_TABS.length) % HOME_TABS.length
                else if (e.key === 'Home') nextIndex = 0
                else if (e.key === 'End') nextIndex = HOME_TABS.length - 1
                if (nextIndex >= 0) {
                  e.preventDefault()
                  selectTab(HOME_TABS[nextIndex].id)
                  tabRefs.current[nextIndex]?.focus()
                  tabRefs.current[nextIndex]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                }
              }}
            >
              {HOME_TABS.map((t, idx) => (
                <button
                  key={t.id}
                  id={`bili-tab-${t.id}`}
                  ref={(el) => {
                    tabRefs.current[idx] = el
                  }}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  tabIndex={tab === t.id ? 0 : -1}
                  className={`bili-segmented-btn${tab === t.id ? ' active' : ''}`}
                  onClick={() => {
                    if (tab === t.id) triggerRefresh()
                    else selectTab(t.id)
                  }}
                >
                  <span className="bili-tab-icon">{t.icon}</span>
                  <span className="bili-tab-label">{t.label}</span>
                  {t.id === 'live' && <span className="bili-live-pulse-dot small" aria-hidden="true" />}
                </button>
              ))}
            </div>

            <div className="bili-top-actions">
              <button type="button" className="bili-round" aria-label="搜索哔哩哔哩" onClick={openSearchBar}>
                <SearchGlyph />
              </button>
              <button
                type="button"
                className={`bili-round bili-refresh-round${refreshing ? ' refreshing' : ''}`}
                onClick={triggerRefresh}
                aria-label="刷新当前频道"
              >
                <span className="bili-refresh-icon">
                  <RefreshGlyph />
                </span>
              </button>
              <AccountControl />
            </div>
          </>
        )}
      </header>

      {!searching && <SigningInBanner />}

      <main className="bili-body">
        <div className={atHome ? 'bili-layer' : 'bili-layer away'} inert={!atHome || undefined} aria-hidden={!atHome}>
          <div className="bili-tab-content">
            {isMounted('home') && (
              <div
                role="tabpanel"
                aria-labelledby="bili-tab-home"
                className={`bili-tab-pane${tab === 'home' ? ' active' : ''}`}
                inert={tab !== 'home' || undefined}
                aria-hidden={tab !== 'home'}
              >
                <HomeTab signedIn={signedIn} refreshKey={refreshKeys.home} />
              </div>
            )}
            {isMounted('movie') && (
              <div
                role="tabpanel"
                aria-labelledby="bili-tab-movie"
                className={`bili-tab-pane${tab === 'movie' ? ' active' : ''}`}
                inert={tab !== 'movie' || undefined}
                aria-hidden={tab !== 'movie'}
              >
                <MovieTab signedIn={signedIn} refreshKey={refreshKeys.movie} />
              </div>
            )}
            {isMounted('live') && (
              <div
                role="tabpanel"
                aria-labelledby="bili-tab-live"
                className={`bili-tab-pane${tab === 'live' ? ' active' : ''}`}
                inert={tab !== 'live' || undefined}
                aria-hidden={tab !== 'live'}
              >
                <LiveTab signedIn={signedIn} refreshKey={refreshKeys.live} />
              </div>
            )}
            {isMounted('mine') && (
              <div
                role="tabpanel"
                aria-labelledby="bili-tab-mine"
                className={`bili-tab-pane${tab === 'mine' ? ' active' : ''}`}
                inert={tab !== 'mine' || undefined}
                aria-hidden={tab !== 'mine'}
              >
                <MineTab signedIn={signedIn} refreshKey={refreshKeys.mine} />
              </div>
            )}
          </div>
        </div>

        {views.map((view, index) => {
          const active = index === views.length - 1 && !searching
          return (
            <div
              key={view.id}
              className={active ? 'bili-layer' : 'bili-layer away'}
              inert={!active || undefined}
              aria-hidden={!active}
            >
              <SubView view={view} />
            </div>
          )
        })}

        {searching && (
          <div className="bili-layer bili-search-layer">
            <SearchOverlay query={activeQuery} onSearch={search} onFill={setQuery} />
          </div>
        )}
      </main>

      {!searching && <NowPlayingBar />}
    </section>
  )
}

function SubView({ view }: { view: BilibiliView }) {
  switch (view.kind) {
    case 'results':
      return <ResultsView query={view.query} filter={view.filter} order={view.order} />
    case 'channel':
      return <ChannelView channel={view.channel} />
  }
}
