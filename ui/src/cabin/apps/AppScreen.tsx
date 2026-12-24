import { lazy, startTransition, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAppIcon } from '../state/hooks'
import { type AppId, APPS } from '../state/apps'
import { useLaunchStyle, whenTransitionEnds } from '../state/launch'
import { useLanguage, useText } from '../state/text'
import { isCopied, noteOpened, openedBefore, saveCopy, savedCopy } from './launchCopies'
import './apps.css'

const MapView = lazy(() => import('../dashboard/MapView').then((m) => ({ default: m.MapView })))
const MusicApp = lazy(() => import('./music/MusicApp').then((m) => ({ default: m.MusicApp })))
const PlayerApp = lazy(() => import('./player/PlayerApp').then((m) => ({ default: m.PlayerApp })))
const SafariApp = lazy(() => import('./safari/SafariApp').then((m) => ({ default: m.SafariApp })))
const SettingsApp = lazy(() => import('./settings/SettingsApp').then((m) => ({ default: m.SettingsApp })))
const BilibiliApp = lazy(() => import('./bilibili/BilibiliApp').then((m) => ({ default: m.BilibiliApp })))
const XimalayaApp = lazy(() => import('./ximalaya/XimalayaApp').then((m) => ({ default: m.XimalayaApp })))
const RadioApp = lazy(() => import('./radio/RadioApp').then((m) => ({ default: m.RadioApp })))
const NeteaseApp = lazy(() => import('./netease/NeteaseApp').then((m) => ({ default: m.NeteaseApp })))
const QqmusicApp = lazy(() => import('./qqmusic/QqmusicApp').then((m) => ({ default: m.QqmusicApp })))
const DouyinApp = lazy(() => import('./douyin/DouyinApp').then((m) => ({ default: m.DouyinApp })))
const HongguoApp = lazy(() => import('./hongguo/HongguoApp').then((m) => ({ default: m.HongguoApp })))
const WeatherApp = lazy(() => import('./weather/WeatherApp').then((m) => ({ default: m.WeatherApp })))
const YouTubeApp = lazy(() => import('./youtube/YouTubeApp').then((m) => ({ default: m.YouTubeApp })))
const CalendarApp = lazy(() => import('./calendar/CalendarApp').then((m) => ({ default: m.CalendarApp })))
const FreightApp = lazy(() => import('./freight/FreightApp').then((m) => ({ default: m.FreightApp })))
const ClusterApp = lazy(() => import('./cluster/ClusterApp').then((m) => ({ default: m.ClusterApp })))
const MessagesApp = lazy(() => import('./messages/MessagesApp').then((m) => ({ default: m.MessagesApp })))
const PhoneApp = lazy(() => import('./phone/PhoneApp').then((m) => ({ default: m.PhoneApp })))

/**
 * An open app: its window, which grows out of the icon that opened it and shrinks back into its Home icon
 * (state/launch.ts). Like CarPlay's, app windows are opaque: the wallpaper belongs to Home and the
 * Dashboard. Non-first-screen apps are code-split via `React.lazy()` and seamlessly bridge through
 * `launchCopies.ts` saved launch snapshots.
 */
export function AppScreen({ app }: { app: AppId }) {
  const launch = useLaunchStyle(app, { kind: 'window' })
  const language = useLanguage()
  // Its first opening since the page loaded: the cold one, through the copy.
  const [first] = useState(() => isCopied(app) && !openedBefore(app))
  const [copy] = useState(() => (first ? savedCopy(app, language) : null))
  const [live, setLive] = useState(copy === null)
  const appWindow = useRef<HTMLDivElement>(null)
  const saved = useRef(false)
  useLayoutEffect(() => {
    if (!live || saved.current || !first) return
    const capture = () => {
      if (saved.current) return
      const markup = appWindow.current?.innerHTML
      if (!markup) return
      saved.current = true
      noteOpened(app)
      saveCopy(app, language, markup)
    }
    capture()
    if (saved.current || !appWindow.current) return
    const observer = new MutationObserver(() => {
      capture()
      if (saved.current) observer.disconnect()
    })
    observer.observe(appWindow.current, { childList: true })
    return () => observer.disconnect()
  }, [live, first, app, language])
  useEffect(() => {
    if (live) return
    let gone = false
    whenTransitionEnds(() => {
      if (!gone) startTransition(() => setLive(true))
    })
    return () => {
      gone = true
    }
  }, [live])
  if (!live && copy !== null) {
    // The copy: markup this page saved from its own app, shown as it was (no script in it).
    return (
      <div
        ref={appWindow}
        className={`screen app-window app-${app}`}
        style={launch}
        dangerouslySetInnerHTML={{ __html: copy }}
      />
    )
  }
  return (
    <div ref={appWindow} className={`screen app-window app-${app}`} style={launch}>
      <Suspense fallback={null}>
        <AppContent app={app} />
      </Suspense>
    </div>
  )
}

function AppContent({ app }: { app: AppId }) {
  const text = useText()
  switch (app) {
    case 'maps':
      return (
        <section className="maps-app" aria-label={text.apps.maps}>
          <MapView interactive />
        </section>
      )
    case 'music':
      return <MusicApp />
    case 'bilibili':
      return <BilibiliApp />
    case 'ximalaya':
      return <XimalayaApp />
    case 'radio':
      return <RadioApp />
    case 'netease':
      return <NeteaseApp />
    case 'qqmusic':
      return <QqmusicApp />
    case 'douyin':
      return <DouyinApp />
    case 'hongguo':
      return <HongguoApp />
    case 'youtube':
      return <YouTubeApp />
    case 'settings':
      return <SettingsApp />
    case 'weather':
      return <WeatherApp />
    case 'calendar':
      return <CalendarApp />
    case 'player':
      return <PlayerApp />
    case 'freight':
      return <FreightApp />
    case 'cluster':
      return <ClusterApp />
    case 'messages':
      return <MessagesApp />
    case 'phone':
      return <PhoneApp />
    case 'safari':
      return <SafariApp />
    default:
      return <NotBuiltYet app={app} />
  }
}

/**
 * An app not built yet: its icon, its name and that it isn't ready. Deliberately plain.
 */
function NotBuiltYet({ app }: { app: AppId }) {
  const text = useText()
  const icon = useAppIcon(APPS[app].icon)
  return (
    <section className="app-panel not-built" aria-label={text.apps[app]}>
      <img src={icon} alt="" />
      <div className="name">{text.apps[app]}</div>
      <div className="note">{text.notBuiltYet}</div>
    </section>
  )
}
