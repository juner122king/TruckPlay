import { useEffect, useRef, useState } from 'react'
import { isInHost } from '../../../shared/host'
import { useCabin } from '../../state/store'
import {
  ask,
  closePlayer,
  followArea,
  isPlaybackActive,
  leavePlayer,
  openChannel,
  play,
  playOrPause,
  replay,
  seekBy,
  send,
  skip,
  toggleDanmaku,
  useBilibili,
} from './bilibili'
import {
  BackGlyph,
  DanmakuGlyph,
  MicGlyph,
  NextGlyph,
  PauseGlyph,
  PlayGlyph,
  PreviousGlyph,
  QueueGlyph,
  ReplayGlyph,
  SettingsGlyph,
  TvGlyph,
} from './glyphs'
import { EndedOverlay } from './player/EndedOverlay'
import { EpisodeDrawer } from './player/EpisodeDrawer'
import { qualityLabel } from './player/helpers'
import { ProgressBar, TimeDisplay } from './player/ProgressBar'
import { SettingsMenu } from './player/SettingsMenu'
import { VolumeControl } from './player/VolumeControl'
import { BiliImage } from './shared'
import './bilibili.css'

export { ProgressBar } from './player/ProgressBar'

const CONTROLS_MS = 3000
const DOUBLE_TAP_MS = 300
const SKIP_MS = 800
const SKIP_SECONDS = 10

type Side = 'back' | 'forward'

export function BilibiliPlayer() {
  const open = useBilibili((store) => store.open)
  const app = useCabin((state) => state.navigation.route)
  const handedOver = useCabin((state) => state.truckScreen)

  useEffect(() => {
    if (open && (handedOver || app.kind !== 'app' || app.app !== 'bilibili')) {
      leavePlayer()
    }
  }, [open, app, handedOver])

  return open ? <OpenPlayer /> : null
}

function OpenPlayer() {
  const current = useBilibili((store) => store.current)
  const playback = useBilibili((store) => store.playback)
  const playing = useBilibili((store) => store.playing)
  const hostReady = useBilibili((store) => store.hostReady)
  const buffering = useBilibili((store) => store.buffering)
  const queue = useBilibili((store) => store.queue)
  const related = useBilibili((store) => store.related)
  const danmaku = useBilibili((store) => store.danmaku)
  const vodQuality = useBilibili((store) => store.quality)
  const liveQuality = useBilibili((store) => store.liveQuality)
  const currentRate = useBilibili((store) => store.rate)

  const [controls, setControls] = useState(true)
  const [showDrawer, setShowDrawer] = useState(false)
  const [menu, setMenu] = useState<'settings' | null>(null)
  const endedKey = `${current?.bvid ?? ''}:${queue?.kind === 'pages' ? queue.page : queue?.kind === 'episodes' ? queue.epId : 1}`
  const [dismissedForKey, setDismissedForKey] = useState<string | null>(null)
  const dismissEndedOverlay = dismissedForKey === endedKey
  const touched = useRef(0)
  const settingsBtnRef = useRef<HTMLButtonElement>(null)
  const drawerBtnRef = useRef<HTMLButtonElement>(null)

  const isLive = Boolean(current?.isLive || playback?.isLive || playback?.bvid?.startsWith('live:'))
  const activeQuality = playback?.quality ?? (isLive ? liveQuality : vodQuality)
  const isPlaybackPlaying = isPlaybackActive(playing, playback)
  const ended = !isLive && playback?.status === 'ended'

  // In non-host browser preview mode, simulate natural video end with a single one-shot timer
  // (in real WebView2 host mode, mse_player.js / web_fallback.js report `status: 'ended'` directly,
  // avoiding any periodic React re-renders while the HUD is hidden).
  useEffect(() => {
    if (isInHost() || isLive || ended || !isPlaybackPlaying || !playback || playback.duration <= 3) return
    const rate = playback.rate && playback.rate > 0 ? playback.rate : 1
    const elapsed = Math.max(0, (performance.now() - playback.at) / 1000) * rate
    const remainingSec = playback.duration - (playback.position + elapsed) - 0.35
    const delayMs = Math.max(0, (remainingSec / rate) * 1000)
    const timer = setTimeout(() => {
      const st = useBilibili.getState()
      if (st.playback && st.playback.status === 'playing' && !st.playback.isLive) {
        useBilibili.setState({
          playback: {
            ...st.playback,
            position: st.playback.duration,
            status: 'ended',
            at: performance.now(),
            wallAt: Date.now(),
          },
          playing: false,
        })
      }
    }, delayMs)
    return () => clearTimeout(timer)
  }, [isLive, ended, isPlaybackPlaying, playback])

  useEffect(() => {
    if (ended && (!related || related.length === 0) && (current?.bvid || playback?.bvid)) {
      const bvid = current?.bvid || playback?.bvid
      if (bvid && !bvid.startsWith('live:') && !bvid.startsWith('ss') && !bvid.startsWith('ep')) {
        ask({ ask: 'related', bvid }).then((ans) => {
          if (ans.videos) useBilibili.setState({ related: ans.videos })
        })
      }
    }
  }, [ended, related, current?.bvid, playback?.bvid])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (menu) {
        e.stopPropagation()
        setMenu(null)
        settingsBtnRef.current?.focus()
      } else if (showDrawer) {
        e.stopPropagation()
        setShowDrawer(false)
        drawerBtnRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menu, showDrawer])

  const lastTap = useRef<{ at: number; side: Side | null; single?: ReturnType<typeof setTimeout> }>({
    at: -Infinity,
    side: null,
  })
  const [skipInd, setSkipInd] = useState<{ side: Side; seconds: number; at: number } | null>(null)

  useEffect(() => {
    if (!skipInd) return
    const timer = setTimeout(() => setSkipInd(null), SKIP_MS)
    return () => clearTimeout(timer)
  }, [skipInd])

  useEffect(() => () => clearTimeout(lastTap.current.single), [])

  const touch = () => {
    touched.current = performance.now()
    setControls(true)
  }

  useEffect(() => {
    if (!controls || !isPlaybackPlaying || showDrawer || menu || ended) return
    const timer = setTimeout(() => setControls(false), CONTROLS_MS)
    return () => clearTimeout(timer)
  }, [controls, isPlaybackPlaying, showDrawer, menu, ended])

  useEffect(() => {
    const place = () => {
      const area = document.querySelector('.carplay')?.getBoundingClientRect()
      if (!area) return
      const scale = window.devicePixelRatio
      send({
        action: 'show',
        x: Math.round(area.left * scale),
        y: Math.round(area.top * scale),
        width: Math.round(area.width * scale),
        height: Math.round(area.height * scale),
        crop: false,
      })
    }
    return followArea(place)
  }, [])

  if (!current && !playback) return null

  const isGenericTitle = (t?: string) => !t || t === '正在直播' || t === '哔哩哔哩直播' || t === '哔哩哔哩视频'
  const isGenericAuthor = (a?: string) => !a || a === '主播' || a === 'UP主'

  const videoTitle =
    (!isGenericTitle(current?.title) ? current?.title : null) ||
    (!isGenericTitle(playback?.title) ? playback?.title : null) ||
    current?.title ||
    playback?.title ||
    (isLive ? '哔哩哔哩直播' : '哔哩哔哩视频')

  const authorName =
    (!isGenericAuthor(current?.author) ? current?.author : null) ||
    (!isGenericAuthor(playback?.artist) ? playback?.artist : null) ||
    current?.author ||
    playback?.artist ||
    (isLive ? '主播' : 'UP主')

  const mid = current?.mid || playback?.mid
  const roomId = current?.roomId || playback?.roomId
  const artwork = current?.artwork || playback?.artwork
  const inHost = isInHost()
  const showCover = inHost && !hostReady && !ended

  const queueBadge =
    queue?.kind === 'pages' && queue.pages.length > 1
      ? `${queue.pages.length}P`
      : queue?.kind === 'episodes' && queue.episodes.length > 1
        ? `${queue.episodes.length}集`
        : null

  return (
    <div
      className={`bili-player${controls ? ' controls' : ''}`}
      onPointerDown={(event) => {
        const hit = event.target as HTMLElement | null
        if (
          hit?.closest('.bili-player-top, .bili-player-bottom, .bili-menu, .bili-ended-overlay, .bili-drawer-backdrop')
        ) {
          return
        }
        if (menu) {
          setMenu(null)
          touch()
          return
        }
        if (ended && dismissEndedOverlay) {
          setDismissedForKey(null)
          touch()
          return
        }

        const toggle = () => {
          if (controls && isPlaybackPlaying && performance.now() - touched.current > 300) setControls(false)
          else touch()
        }

        const box = event.currentTarget.getBoundingClientRect()
        const across = (event.clientX - box.left) / Math.max(box.width, 1)
        const side: Side | null = isLive ? null : across < 1 / 3 ? 'back' : across > 2 / 3 ? 'forward' : null
        const now = performance.now()
        const last = lastTap.current
        const skipping = side !== null && skipInd?.side === side && now - skipInd.at < SKIP_MS

        if (!isLive && side && (skipping || (last.side === side && now - last.at < DOUBLE_TAP_MS))) {
          clearTimeout(last.single)
          lastTap.current = { at: -Infinity, side: null }
          seekBy(side === 'back' ? -SKIP_SECONDS : SKIP_SECONDS)
          setSkipInd({ side, seconds: (skipping ? skipInd.seconds : 0) + SKIP_SECONDS, at: now })
          return
        }

        clearTimeout(last.single)
        lastTap.current = { at: now, side, single: side ? setTimeout(toggle, DOUBLE_TAP_MS) : undefined }
        if (!side) toggle()
      }}
      onPointerMove={() => controls && touch()}
    >
      {!inHost && (
        <div className="bili-player-dev-stage" aria-hidden="true">
          <BiliImage className="bili-player-dev-blur" src={artwork} fallback={null} />
          <BiliImage
            className="bili-player-dev-frame"
            src={artwork}
            fallback={
              <div className="bili-player-dev-blank">
                <TvGlyph />
              </div>
            }
          />
        </div>
      )}

      {showCover && (
        <div className="bili-cover" aria-hidden="true">
          <BiliImage src={artwork} fallback={null} />
          <div className="bili-spinner large" role="progressbar" aria-label="正在加载视频" />
        </div>
      )}

      {inHost && hostReady && buffering && !ended && (
        <div className="bili-spinner large floating" role="progressbar" aria-label="正在缓冲" />
      )}

      {skipInd && (
        <div key={skipInd.at} className={`bili-skip ${skipInd.side}`} aria-live="polite">
          <span className="bili-skip-arrows" aria-hidden="true">
            {skipInd.side === 'back' ? '◀◀' : '▶▶'}
          </span>
          <span>{skipInd.seconds} 秒</span>
        </div>
      )}

      {/* Top HUD */}
      <div className={`bili-player-top${isLive ? ' live' : ''}`} inert={showDrawer || undefined}>
        <button type="button" className="bili-glass bili-round big" aria-label="返回" onClick={closePlayer}>
          <BackGlyph />
        </button>

        {isLive ? (
          <div className="bili-player-title live">
            <div className="bili-live-title-row">
              <span className="bili-live-player-badge">
                <span className="bili-live-pulse-dot" aria-hidden="true" />
                <span>LIVE 直播</span>
              </span>
              {roomId ? (
                <span className="bili-live-room-pill">
                  <span className="bili-live-room-lbl">房间</span>
                  <span className="bili-live-room-num">{roomId}</span>
                </span>
              ) : null}
              <span className="bili-player-title-text live">{videoTitle}</span>
            </div>

            <div className="bili-live-meta-row">
              {mid ? (
                <button
                  type="button"
                  className="bili-live-anchor-btn"
                  onClick={() => {
                    closePlayer()
                    openChannel({ mid, name: authorName })
                  }}
                >
                  <span className="bili-live-anchor-icon" aria-hidden="true">
                    <MicGlyph />
                  </span>
                  <span className="bili-live-anchor-label">主播:</span>
                  <span className="bili-live-anchor-name">{authorName}</span>
                  <span className="bili-live-anchor-arrow" aria-hidden="true">
                    ›
                  </span>
                </button>
              ) : (
                <span className="bili-live-anchor-tag">
                  <span className="bili-live-anchor-icon" aria-hidden="true">
                    <MicGlyph />
                  </span>
                  <span className="bili-live-anchor-label">主播:</span>
                  <span className="bili-live-anchor-name">{authorName}</span>
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="bili-player-title">
            <span className="bili-player-title-text">{videoTitle}</span>
            {mid ? (
              <button
                type="button"
                className="bili-player-author-btn"
                onClick={() => {
                  closePlayer()
                  openChannel({ mid, name: authorName })
                }}
              >
                UP主: {authorName}
              </button>
            ) : (
              <span className="bili-player-author-text">UP主: {authorName}</span>
            )}
          </div>
        )}

        {ended && dismissEndedOverlay && (
          <button
            type="button"
            className="bili-glass bili-pill bili-ended-pill-btn"
            onClick={() => setDismissedForKey(null)}
          >
            <ReplayGlyph />
            <span>相关推荐 / 重播</span>
          </button>
        )}
      </div>

      {ended && !dismissEndedOverlay && !showDrawer && (
        <EndedOverlay
          key={endedKey}
          onOpenDrawer={() => setShowDrawer(true)}
          onDismiss={() => setDismissedForKey(endedKey)}
        />
      )}

      {showDrawer ? (
        <EpisodeDrawer drawerBtnRef={drawerBtnRef} onClose={() => setShowDrawer(false)} />
      ) : (
        <div className="bili-player-bottom">
          {!isLive && <ProgressBar active={controls} onTouch={touch} />}
          <div className="bili-controls">
            {!isLive && (
              <button
                type="button"
                className="bili-glass bili-pill"
                aria-label="上一集/快退"
                onClick={() => {
                  touch()
                  skip(-1)
                }}
              >
                <PreviousGlyph />
              </button>
            )}

            <button
              type="button"
              className="bili-glass bili-round big play"
              aria-label={ended ? '重播' : isPlaybackPlaying ? '暂停' : '播放'}
              onClick={() => {
                touch()
                if (ended) replay()
                else playOrPause()
              }}
            >
              {ended ? <ReplayGlyph /> : isPlaybackPlaying ? <PauseGlyph /> : <PlayGlyph />}
            </button>

            {isLive && (
              <button
                type="button"
                className="bili-glass bili-pill bili-live-refresh-btn"
                aria-label="刷新线路"
                onClick={() => {
                  touch()
                  if (current) play(current, true)
                  else send({ action: 'seek', seconds: 0 })
                }}
              >
                <ReplayGlyph />
                <span className="bili-pill-text">刷新线路</span>
              </button>
            )}

            {!isLive && (
              <button
                type="button"
                className="bili-glass bili-pill"
                aria-label="下一集/快进"
                onClick={() => {
                  touch()
                  skip(1)
                }}
              >
                <NextGlyph />
              </button>
            )}

            <VolumeControl onTouch={touch} />

            {!isLive && (
              <div className="bili-glass bili-pill bili-time">
                <TimeDisplay active={controls} />
              </div>
            )}

            <span className="bili-spacer" />

            <button
              type="button"
              className={`bili-glass bili-pill bili-danmaku-btn${danmaku ? ' on' : ''}`}
              aria-label={danmaku ? '关闭弹幕' : '开启弹幕'}
              aria-pressed={danmaku}
              onClick={() => {
                touch()
                toggleDanmaku()
              }}
            >
              <DanmakuGlyph on={danmaku} />
              <span className="bili-pill-text">{danmaku ? '弹幕开' : '弹幕关'}</span>
            </button>

            <button
              ref={settingsBtnRef}
              type="button"
              className={`bili-glass bili-pill${menu === 'settings' ? ' on' : ''}`}
              aria-label={isLive ? '直播画质' : '画质与播放设置'}
              aria-haspopup="menu"
              aria-expanded={menu === 'settings'}
              onClick={() => {
                touch()
                setMenu(menu === 'settings' ? null : 'settings')
              }}
            >
              <SettingsGlyph />
              <span className="bili-quality-tag">{qualityLabel(activeQuality, isLive)}</span>
            </button>

            {!isLive && (
              <button
                ref={drawerBtnRef}
                type="button"
                className="bili-glass bili-pill"
                aria-label="选集与推荐"
                onClick={() => {
                  touch()
                  setMenu(null)
                  setShowDrawer(true)
                }}
              >
                <QueueGlyph />
                {queueBadge && <span className="bili-pill-badge">{queueBadge}</span>}
              </button>
            )}
          </div>
        </div>
      )}

      {controls && !showDrawer && menu === 'settings' && (
        <SettingsMenu
          currentQuality={activeQuality}
          currentRate={currentRate}
          isLive={isLive}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
