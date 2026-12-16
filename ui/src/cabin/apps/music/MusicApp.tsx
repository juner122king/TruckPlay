import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  type UIEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useKeyboard } from '../../keyboard/store'
import { TextField } from '../../keyboard/TextField'
import { useLook } from '../../state/hooks'
import { useCabin } from '../../state/store'
import { useText } from '../../state/text'
import {
  clearToast,
  consumeUnplayed,
  goBack,
  openTab,
  openView,
  showToast,
  signIn,
  signOut,
  type Tab,
  TABS,
  useAccount,
  useAppleMusic,
  useRememberPlayback,
  useSongsEnd,
  useWebPlayer,
} from './appleMusic'
import { dockLayout, type DockMode, type DockSizes } from './barLayout'
import { useBackdropLight, useSidebarWords, wordsClass, wordsOverColor } from './contrast'
import {
  BackGlyph,
  CloseGlyph,
  HomeGlyph,
  LibraryGlyph,
  NewGlyph,
  PersonGlyph,
  RadioGlyph,
  SearchGlyph,
} from './glyphs'
import { MiniPlayer, NowPlaying } from './NowPlaying'
import { Home, Library, New, Page, Radio, Search, Typing } from './pages'
import './music.css'
import './appleMusic.css'

const FIELD = 'apple-music-search'

/**
 * Music: Apple Music in iOS 27's monochrome black-and-white look (Apple's blue only on the chosen tab), sized
 * for the cab. Its window has rounded corners like every other app's, with titles and buttons aligned on one
 * margin. At the top: Back (on pushed pages) and Sign In / Account. At the foot: the mini player and the
 * floating glass tab bar + Search, folding into one row as you scroll. Albums, playlists and artists colour
 * the whole screen behind the app so the sidebar's glass takes on their colour.
 */
export function MusicApp() {
  const text = useText()
  const { appearance } = useLook()
  const tab = useAppleMusic((state) => state.tab)
  const views = useAppleMusic((state) => state.views)
  const viewColors = useAppleMusic((state) => state.viewColors)
  const account = useAccount()
  const signingIn = useAppleMusic((state) => state.signingIn)
  const [query, setQuery] = useState('')
  // The tab Search was opened from: closing Search goes back to it.
  const [before, setBefore] = useState<Tab>('home')
  const [folded, setFolded] = useState(false)
  const keyboardField = useKeyboard((state) => state.field?.id ?? null)
  const typing = keyboardField === FIELD
  const typingOther = keyboardField !== null && !typing
  useWebPlayer()
  useSongsEnd()
  useRememberPlayback()

  // A play Apple Music didn't confirm: said once, then cleared so returning from another app never replays it.
  const unplayed = useAppleMusic((state) => state.unplayed)
  useEffect(() => {
    if (unplayed > 0 && consumeUnplayed()) showToast(text.appleMusic.cantPlay)
  }, [unplayed, text])

  // Clear any transient toast when leaving Music so returning doesn't replay its fade-in animation.
  useEffect(() => () => clearToast(), [])

  // Typing in the search field is being in Search.
  useEffect(() => {
    if (typing) useAppleMusic.setState({ tab: 'search' })
  }, [typing])

  // Reset the folded dock when switching tabs or navigating between pages.
  const pages = views[tab]
  const topView = !typing && pages.length > 0 ? pages[pages.length - 1] : null
  const topKey = `${tab}:${topView?.id ?? 'root'}`
  useEffect(() => {
    setFolded(false)
  }, [topKey])

  // Track each scroller's last position to fold the foot dock on downward scroll and unfold on upward scroll.
  const scrollPositions = useRef(new WeakMap<HTMLElement, number>())
  const onBodyScroll = (event: UIEvent<HTMLDivElement>) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.classList.contains('am-scroll')) return
    if (target.closest('.am-layer.away')) return
    const top = target.scrollTop
    const prev = scrollPositions.current.get(target) ?? top
    scrollPositions.current.set(target, top)
    const delta = top - prev
    if (top <= 20) setFolded(false)
    else if (delta > 8 && top > 44) setFolded(true)
    else if (delta < -12) setFolded(false)
  }

  // The keyboard put away by the player while results show (its own hide key): those results stay, as a page
  // (as Search pressed); put away by the app (a result picked, Search pressed, a tab), nothing more.
  const leaving = useRef(false)
  const wasTyping = useRef(typing)
  useEffect(() => {
    const put = wasTyping.current && !typing
    wasTyping.current = typing
    if (!put) return
    const deliberate = leaving.current
    leaving.current = false
    const wanted = query.trim()
    if (deliberate || !wanted) return
    const { views: now } = useAppleMusic.getState()
    const top = now.search[now.search.length - 1]
    if (top?.kind === 'results' && top.query === wanted) return
    openView({ kind: 'results', query: wanted })
    // Only as the keyboard goes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typing])

  const stopTyping = () => {
    if (useKeyboard.getState().field?.id === FIELD) leaving.current = true
    useKeyboard.getState().detach(FIELD)
  }
  const search = (wanted: string) => {
    const trimmed = wanted.trim()
    if (!trimmed) return
    setQuery(trimmed)
    stopTyping()
    useAppleMusic.setState({ tab: 'search' })
    openView({ kind: 'results', query: trimmed })
  }
  const go = (to: Tab) => {
    stopTyping()
    if (to === 'search' && tab !== 'search') setBefore(tab)
    openTab(to)
  }
  const closeSearch = () => {
    stopTyping()
    setQuery('')
    openTab(before)
  }

  const searching = tab === 'search'
  const mode: DockMode = searching ? 'searching' : folded ? 'folded' : 'expanded'
  const dockRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const tabBarRef = useRef<HTMLDivElement>(null)
  const searchBarRef = useRef<HTMLDivElement>(null)
  const nowPlayingOpen = useAppleMusic((state) => state.nowPlaying)
  const liteMode = useCabin((state) => state.liteMode)
  // Full-screen colour backdrop behind the whole window & sidebar on album, playlist and artist pages.
  const coloredItem = topView && (topView.kind === 'collection' || topView.kind === 'artist') ? topView.item : null
  const backdropColor = coloredItem ? (viewColors[coloredItem.id] ?? coloredItem.color) : null
  const backdropLook = backdropColor ? wordsOverColor(backdropColor, appearance) : null
  useSidebarWords('backdrop', backdropColor && backdropLook ? wordsClass(backdropLook) : null)
  const dockVisible = !nowPlayingOpen && !typingOther && !typing
  const dockRefreshKey = `${appearance}:${topKey}:${backdropColor ?? ''}:${liteMode}`
  const tabsLight = useBackdropLight(tabBarRef, dockVisible, appearance === 'light', dockRefreshKey)
  const searchLight = useBackdropLight(searchBarRef, dockVisible && !searching, appearance === 'light', dockRefreshKey)
  const dock = useDock({ dock: dockRef, tabs: tabsRef }, mode)
  const words = text.appleMusic
  const tabs = TABS.filter((each) => each !== 'search')
  const activeTab: Tab = tab === 'search' ? before : tab

  return (
    <>
      <div
        className={`am-backdrop${backdropColor && backdropLook ? ` shown ${wordsClass(backdropLook)}` : ''}`}
        style={backdropColor ? ({ '--cover': backdropColor } as CSSProperties) : undefined}
        aria-hidden
      />
      <section
        className={`app-panel am-app${backdropColor && backdropLook ? ` colored ${wordsClass(backdropLook)}` : ''}`}
        aria-label={text.apps.music}
      >
        <div className="am-top-bar">
          <div className="am-top-side">
            {pages.length > 0 && !typing && (
              <button type="button" className="am-round glass" aria-label={words.back} onClick={goBack}>
                <BackGlyph size={32} />
              </button>
            )}
          </div>
          <div className="am-top-side end">
            {account === 'out' && !typing && (
              <button type="button" className="am-sign-in glass" onClick={signIn} disabled={signingIn}>
                {words.signIn}
              </button>
            )}
            {account === 'in' && !typing && <Account />}
          </div>
        </div>

        {/* Layers, each kept as it is under the one over it (a tab left, or a page gone back from, is found
            as it was, its scroll and all): each tab's own page, the pages over it, then what's typed. */}
        <div className="am-body" onScrollCapture={onBodyScroll}>
          {TABS.map((each) => (
            <TabLayers key={each} tab={each} shown={each === tab && !typing} />
          ))}
          {typing && (
            <Layer shown={true} opened={false}>
              <Typing query={query} onPicked={stopTyping} />
            </Layer>
          )}
        </div>

        {signingIn && <p className="am-signing-in glass">{words.finishOnPc}</p>}

        {/* Foot dock: the mini player over the tab bar + Search, folding smoothly into one row as you scroll. */}
        <div
          ref={dockRef}
          className={`am-dock${dock.ready ? ' ready' : ''} mode-${mode}${typing ? ' typing' : ''}${typingOther ? ' aside' : ''}`}
        >
          <MiniPlayer
            folded={mode === 'folded'}
            aside={searching || typingOther}
            refreshKey={dockRefreshKey}
            style={dock.mini}
          />
          <nav className={`am-tabs mode-${mode}`} aria-label={text.apps.music}>
            <div ref={tabBarRef} className={`am-tab-bar glass ${tabsLight ? 'on-light' : 'on-dark'}`} style={dock.tabs}>
              <div ref={tabsRef} className="am-tab-list" aria-hidden={mode !== 'expanded'}>
                {tabs.map((each) => (
                  <button
                    key={each}
                    type="button"
                    className={each === tab && !typing ? 'am-tab on' : 'am-tab'}
                    aria-pressed={each === tab}
                    tabIndex={mode !== 'expanded' ? -1 : undefined}
                    onClick={() => go(each)}
                  >
                    <TabGlyph tab={each} on={each === tab && !typing} />
                    <span>{words.tabs[each]}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="am-tab-folded"
                aria-label={words.tabs[activeTab]}
                aria-hidden={mode !== 'folded'}
                tabIndex={mode === 'folded' ? undefined : -1}
                onClick={() => setFolded(false)}
              >
                <TabGlyph tab={activeTab} on />
              </button>
              <button
                type="button"
                className="am-close-search"
                aria-label={words.close}
                aria-hidden={mode !== 'searching'}
                tabIndex={mode === 'searching' ? undefined : -1}
                onClick={closeSearch}
              >
                <CloseGlyph size={28} />
              </button>
            </div>
            <div
              ref={searchBarRef}
              className={searching ? 'am-search glass open' : `am-search glass ${searchLight ? 'on-light' : 'on-dark'}`}
              style={dock.search}
            >
              {searching ? (
                <TextField
                  id={FIELD}
                  value={query}
                  onChange={setQuery}
                  onSubmit={() => search(query)}
                  returnKind="search"
                  hint={words.searchHint}
                  label={words.tabs.search}
                  icon={<SearchGlyph size={28} />}
                />
              ) : (
                <button
                  type="button"
                  className="am-search-button"
                  aria-label={words.tabs.search}
                  onClick={() => go('search')}
                >
                  <SearchGlyph size={30} />
                </button>
              )}
            </div>
          </nav>
        </div>
      </section>
      <NowPlaying />
      <div className="am-overlay">
        {!typing && <Toast />}
        <SignInPrompt />
      </div>
    </>
  )
}

/**
 * The foot dock's tab bar, mini player and search field, placed by measure (`barLayout.ts`): each piece is
 * laid out at its larger box, then slid and clipped between expanded, folded (one row), and searching.
 */
function useDock(parts: Record<'dock' | 'tabs', RefObject<HTMLDivElement | null>>, mode: DockMode) {
  const [sizes, setSizes] = useState<DockSizes | null>(null)
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const { dock, tabs } = parts
    if (!dock.current || !tabs.current) return
    const measure = () => {
      const rowHeight = dock.current?.querySelector<HTMLElement>('.am-tabs')?.offsetHeight || undefined
      setSizes({
        bar: dock.current?.clientWidth ?? 0,
        tabs: tabs.current?.offsetWidth ?? 0,
        circle: rowHeight,
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(dock.current)
    observer.observe(tabs.current)
    const timer = setTimeout(() => setReady(true), 80)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (!sizes) return { ready, tabs: undefined, search: undefined, mini: undefined }
  const now = dockLayout(sizes, mode)
  return {
    ready,
    tabs: { left: now.tabs.left, width: now.tabs.width } as CSSProperties,
    search: { left: now.search.left, width: now.search.width } as CSSProperties,
    mini: { left: now.mini.left, width: now.mini.width } as CSSProperties,
  }
}

/** A tab's glyph (our own drawings, in Apple's manner): over its word, filled while chosen. */
function TabGlyph({ tab, on }: { tab: Tab; on: boolean }) {
  switch (tab) {
    case 'home':
      return <HomeGlyph size={28} on={on} />
    case 'new':
      return <NewGlyph size={28} on={on} />
    case 'radio':
      return <RadioGlyph size={28} />
    case 'library':
      return <LibraryGlyph size={28} />
    case 'search':
      return <SearchGlyph size={28} />
  }
}

/** A tab's page and the pages over it: the top one showing while the tab is. */
function TabLayers({ tab, shown }: { tab: Tab; shown: boolean }) {
  const views = useAppleMusic((state) => state.views[tab])
  return (
    <>
      <Layer shown={shown && views.length === 0} opened={false}>
        <TabPage tab={tab} shown={shown && views.length === 0} />
      </Layer>
      {views.map((view, index) => (
        <Layer key={view.id} shown={shown && index === views.length - 1} opened={true}>
          <Page view={view} shown={shown && index === views.length - 1} />
        </Layer>
      ))}
    </>
  )
}

function TabPage({ tab, shown }: { tab: Tab; shown: boolean }) {
  switch (tab) {
    case 'home':
      return <Home shown={shown} />
    case 'new':
      return <New />
    case 'radio':
      return <Radio />
    case 'library':
      return <Library shown={shown} />
    case 'search':
      return <Search />
  }
}

/** A layer: a page just opened comes in from the side (where it's going, forward); one shown again (Back, a
 * tab chosen again) only fades up, where it was. */
function Layer({ shown, opened, children }: { shown: boolean; opened: boolean; children: ReactNode }) {
  const [fresh, setFresh] = useState(opened)
  const className = `am-layer${opened ? ' pushed' : ''}${!shown ? ' away' : fresh ? ' fresh' : ''}`
  return (
    <div
      className={className}
      aria-hidden={!shown}
      onAnimationEnd={(event) => event.target === event.currentTarget && setFresh(false)}
    >
      {children}
    </div>
  )
}

/** The account: its picture (a person, without one), its menu holding Sign Out (Apple's account button). */
function Account() {
  const text = useText()
  const avatar = useAppleMusic((state) => state.avatar)
  const [menu, setMenu] = useState(false)
  return (
    <div className="am-account">
      <button
        type="button"
        className="am-me glass"
        aria-label={text.appleMusic.account}
        aria-expanded={menu}
        onClick={() => setMenu(!menu)}
      >
        {avatar ? <img src={avatar} alt="" draggable={false} /> : <PersonGlyph size={32} />}
      </button>
      {menu && (
        <div className="am-menu glass" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(false)
              signOut()
            }}
          >
            {text.appleMusic.signOut}
          </button>
        </div>
      )}
    </div>
  )
}

/** "Added to Library": a moment over the foot dock. */
function Toast() {
  const toast = useAppleMusic((state) => state.toast)
  return toast ? (
    <p key={toast.id} className="am-toast glass" role="status">
      {toast.text}
    </p>
  ) : null
}

/** Apple's ask to sign in first (to keep music in the Library, to favourite), over the app. */
function SignInPrompt() {
  const text = useText()
  const prompt = useAppleMusic((state) => state.prompt)
  if (!prompt) return null
  const words = text.appleMusic
  const close = () => useAppleMusic.setState({ prompt: null })
  return (
    <div className="am-prompt-veil" onClick={close}>
      <div
        className="am-prompt"
        role="dialog"
        aria-label={words.promptTitle}
        onClick={(event) => event.stopPropagation()}
      >
        <h2>{words.promptTitle}</h2>
        <p>{words.promptFor[prompt]}</p>
        <div className="am-prompt-buttons">
          <button type="button" className="am-pill" onClick={close}>
            {words.notNow}
          </button>
          <button type="button" className="am-pill key" onClick={signIn}>
            {words.signIn}
          </button>
        </div>
      </div>
    </div>
  )
}
