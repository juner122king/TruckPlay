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
import { BackGlyph, FilmGlyph, HomeGlyph, LiveGlyph, MineGlyph, RefreshGlyph } from './glyphs'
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
    setMountedTabs((prev) => new Set(prev).add(tab))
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
    useKeyboard.getState().detach(FIELD)
    openResults(trimmed)
  }

  const back = () => {
    useKeyboard.getState().detach(FIELD)
    goBack()
  }

  const cancelSearch = () => {
    useKeyboard.getState().detach(FIELD)
    setQuery('')
  }

  const top = views.at(-1)
  const shownQuery = top?.kind === 'results' ? top.query : ''
  const [lastShown, setLastShown] = useState(shownQuery)
  if (shownQuery !== lastShown) {
    setLastShown(shownQuery)
    setQuery(shownQuery)
  }

  const atHome = views.length === 0 && !typing
  const isMounted = (id: BilibiliTab) => mountedTabs.has(id) || tab === id

  return (
    <section className="app-panel bilibili-app" aria-label="哔哩哔哩">
      <header className="bili-top">
        {views.length > 0 && !typing && (
          <button type="button" className="bili-round" aria-label="返回" onClick={back}>
            <BackGlyph />
          </button>
        )}
        <TextField
          id={FIELD}
          value={query}
          onChange={setQuery}
          onSubmit={() => search(query)}
          returnKind="search"
          hint="搜索哔哩哔哩视频、UP主..."
          label="搜索哔哩哔哩"
          icon={<SearchGlyph />}
        />
        {typing ? (
          <button type="button" className="bili-cancel-search-btn" onClick={cancelSearch}>
            取消
          </button>
        ) : (
          <AccountControl />
        )}
      </header>

      {!typing && <SigningInBanner />}

      {atHome && (
        <div className="bili-home-header">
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
              }
            }}
          >
            {HOME_TABS.map((t, idx) => (
              <button
                key={t.id}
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

          <button
            type="button"
            className={`bili-home-refresh-btn${refreshing ? ' refreshing' : ''}`}
            onClick={triggerRefresh}
            aria-label="刷新当前频道"
          >
            <span className="bili-refresh-icon">
              <RefreshGlyph />
            </span>
            <span className="bili-refresh-label">刷新</span>
          </button>
        </div>
      )}

      <main className="bili-body">
        <div className={atHome ? 'bili-layer' : 'bili-layer away'} inert={!atHome || undefined} aria-hidden={!atHome}>
          <div className="bili-tab-content">
            {isMounted('home') && (
              <div
                className={`bili-tab-pane${tab === 'home' ? ' active' : ''}`}
                inert={tab !== 'home' || undefined}
                aria-hidden={tab !== 'home'}
              >
                <HomeTab signedIn={signedIn} refreshKey={refreshKeys.home} />
              </div>
            )}
            {isMounted('movie') && (
              <div
                className={`bili-tab-pane${tab === 'movie' ? ' active' : ''}`}
                inert={tab !== 'movie' || undefined}
                aria-hidden={tab !== 'movie'}
              >
                <MovieTab refreshKey={refreshKeys.movie} />
              </div>
            )}
            {isMounted('live') && (
              <div
                className={`bili-tab-pane${tab === 'live' ? ' active' : ''}`}
                inert={tab !== 'live' || undefined}
                aria-hidden={tab !== 'live'}
              >
                <LiveTab signedIn={signedIn} refreshKey={refreshKeys.live} />
              </div>
            )}
            {isMounted('mine') && (
              <div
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
          const active = index === views.length - 1 && !typing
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

        {typing && (
          <div className="bili-layer bili-search-layer">
            <SearchOverlay query={query} onSearch={search} onFill={setQuery} />
          </div>
        )}
      </main>

      {!typing && <NowPlayingBar />}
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
