import { useEffect, useRef, useState } from 'react'
import { isInHost } from '../../../shared/host'
import { useCabin } from '../../state/store'
import {
  ask,
  closePlayer,
  followArea,
  getNextPlayableItem,
  isPlaybackActive,
  leavePlayer,
  openChannel,
  play,
  playOrPause,
  replay,
  retryCurrentPlayback,
  seekBy,
  send,
  sendSignIn,
  setTransientRate,
  skip,
  toggleAudioOnly,
  useBilibili,
} from './bilibili'
import {
  AlertGlyph,
  BackGlyph,
  HeadphonesGlyph,
  MicGlyph,
  NextGlyph,
  PauseGlyph,
  PersonGlyph,
  PlayGlyph,
  PreviousGlyph,
  QueueGlyph,
  ReplayGlyph,
  SettingsGlyph,
  TvGlyph,
  VideoScreenGlyph,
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
const LONG_PRESS_MS = 450
const LONG_PRESS_MOVE_PX = 14
const SKIP_MS = 800
const SKIP_SECONDS = 10

type Side = 'back' | 'forward'

function errorHeading(code?: string | null): string {
  switch (code) {
    case 'offline':
      return '主播当前未开播'
    case 'vip_required':
      return '需要大会员权限'
    case 'login_required':
      return '需要登录账号'
    case 'region_blocked':
      return '受地区或版权限制'
    case 'decode':
      return '视频编码暂不支持'
    default:
      return '播放加载失败'
  }
}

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
  const audioOnly = useBilibili((store) => store.audioOnly)
  const crop = useBilibili((store) => store.crop)
  const vodQuality = useBilibili((store) => store.quality)
  const liveQuality = useBilibili((store) => store.liveQuality)
  const currentRate = useBilibili((store) => store.rate)

  const [controls, setControls] = useState(true)
  const [showDrawer, setShowDrawer] = useState(false)
  const [menu, setMenu] = useState<'settings' | null>(null)
  const [fastForward2x, setFastForward2x] = useState(false)
  const endedKey = `${current?.bvid ?? ''}:${queue?.kind === 'pages' ? queue.page : queue?.kind === 'episodes' ? queue.epId : 1}`
  const [dismissedForKey, setDismissedForKey] = useState<string | null>(null)
  const dismissEndedOverlay = dismissedForKey === endedKey
  const touched = useRef(0)
  const settingsBtnRef = useRef<HTMLButtonElement>(null)
  const drawerBtnRef = useRef<HTMLButtonElement>(null)

  const longPressRef = useRef<{
    timer?: ReturnType<typeof setTimeout>
    active: boolean
    startX: number
    startY: number
    baseRate: number
  }>({ active: false, startX: 0, startY: 0, baseRate: 1.0 })

  const isLive = Boolean(current?.isLive || playback?.isLive || playback?.bvid?.startsWith('live:'))
  const activeQuality = playback?.quality ?? (isLive ? liveQuality : vodQuality)
  const hasError = playback?.status === 'error'
  const isPlaybackPlaying = isPlaybackActive(playing, playback)
  const ended = !isLive && !hasError && playback?.status === 'ended'

  const endLongPress = () => {
    clearTimeout(longPressRef.current.timer)
    longPressRef.current.timer = undefined
    if (longPressRef.current.active) {
      longPressRef.current.active = false
      setFastForward2x(false)
      setTransientRate(useBilibili.getState().rate)
    }
  }

  useEffect(() => () => endLongPress(), [])

  // In non-host browser preview mode, simulate natural video end with a single one-shot timer
  useEffect(() => {
    if (isInHost() || isLive || ended || hasError || !isPlaybackPlaying || !playback || playback.duration <= 3) return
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
  }, [isLive, ended, hasError, isPlaybackPlaying, playback])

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
    if (!controls || !isPlaybackPlaying || showDrawer || menu || ended || hasError || audioOnly || fastForward2x) return
    const timer = setTimeout(() => setControls(false), CONTROLS_MS)
    return () => clearTimeout(timer)
  }, [controls, isPlaybackPlaying, showDrawer, menu, ended, hasError, audioOnly, fastForward2x])

  // Place underlying WebView2 video only when video mode is active and healthy
  useEffect(() => {
    if (audioOnly || hasError) {
      send({ action: 'hide' })
      return
    }
    let lastPlacedKey = ''
    const place = () => {
      const area = document.querySelector('.carplay')?.getBoundingClientRect()
      if (!area) return
      const scale = window.devicePixelRatio
      const x = Math.round(area.left * scale)
      const y = Math.round(area.top * scale)
      const width = Math.round(area.width * scale)
      const height = Math.round(area.height * scale)
      const key = `${x},${y},${width},${height},${crop}`
      if (key === lastPlacedKey) return
      lastPlacedKey = key
      send({
        action: 'show',
        x,
        y,
        width,
        height,
        crop,
      })
    }
    return followArea(place)
  }, [audioOnly, crop, hasError])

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
  const showCover = inHost && !audioOnly && !hostReady && !ended && !hasError
  const hudVisible = controls || audioOnly || hasError
  const nextPlayable = hasError ? getNextPlayableItem() : null

  const queueBadge =
    queue?.kind === 'pages' && queue.pages.length > 1
      ? `${queue.pages.length}P`
      : queue?.kind === 'episodes' && queue.episodes.length > 1
        ? `${queue.episodes.length}集`
        : null

  return (
    <div
      className={`bili-player${hudVisible ? ' controls' : ''}${audioOnly ? ' audio-only' : ''}`}
      onPointerDown={(event) => {
        const hit = event.target as HTMLElement | null
        if (
          hit?.closest(
            '.bili-player-top, .bili-player-bottom, .bili-menu, .bili-ended-overlay, .bili-error-overlay, .bili-drawer-backdrop, .bili-audio-switch-btn',
          )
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
        if (audioOnly || hasError) return

        // Start long-press 2x gesture for VOD while playing
        if (!isLive && !ended && isPlaybackPlaying) {
          clearTimeout(longPressRef.current.timer)
          longPressRef.current.startX = event.clientX
          longPressRef.current.startY = event.clientY
          longPressRef.current.baseRate = currentRate
          longPressRef.current.timer = setTimeout(() => {
            clearTimeout(lastTap.current.single)
            lastTap.current = { at: -Infinity, side: null }
            longPressRef.current.active = true
            setFastForward2x(true)
            setTransientRate(2.0)
          }, LONG_PRESS_MS)
        }

        const toggle = () => {
          if (longPressRef.current.active) return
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
          clearTimeout(longPressRef.current.timer)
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
      onPointerMove={(event) => {
        if (longPressRef.current.timer && !longPressRef.current.active) {
          const dx = event.clientX - longPressRef.current.startX
          const dy = event.clientY - longPressRef.current.startY
          if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX) {
            clearTimeout(longPressRef.current.timer)
            longPressRef.current.timer = undefined
          }
        }
        if (controls && !longPressRef.current.active) touch()
      }}
      onPointerUp={endLongPress}
      onPointerCancel={endLongPress}
      onPointerLeave={endLongPress}
    >
      {/* True Audio-Only ("听视频") driving stage */}
      {audioOnly && !hasError && (
        <div className="bili-audio-stage">
          <BiliImage className="bili-audio-backdrop" src={artwork} fallback={null} />
          <div className="bili-audio-center">
            <div className={`bili-audio-cover-card${isPlaybackPlaying ? ' playing' : ''}`}>
              <BiliImage
                src={artwork}
                fallback={
                  <div className="bili-audio-cover-blank">
                    <HeadphonesGlyph />
                  </div>
                }
              />
              {buffering && (
                <div className="bili-spinner large floating" role="progressbar" aria-label="正在缓冲音频" />
              )}
            </div>

            <div className="bili-audio-pill-status">
              <HeadphonesGlyph />
              <span>{isLive ? '直播纯音频听声中' : '纯音频听视频 · 已关闭视频解码'}</span>
            </div>

            <button
              type="button"
              className="bili-audio-switch-btn"
              onClick={() => {
                touch()
                toggleAudioOnly()
              }}
            >
              <VideoScreenGlyph />
              <span>切回视频画面</span>
            </button>
          </div>
        </div>
      )}

      {/* Non-host dev preview stage */}
      {!inHost && !audioOnly && !hasError && (
        <div className="bili-player-dev-stage" aria-hidden="true">
          <BiliImage className="bili-player-dev-blur" src={artwork} fallback={null} />
          <BiliImage
            className={`bili-player-dev-frame${crop ? ' crop' : ''}`}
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

      {inHost && !audioOnly && hostReady && buffering && !ended && !hasError && (
        <div className="bili-spinner large floating" role="progressbar" aria-label="正在缓冲" />
      )}

      {fastForward2x && (
        <div className="bili-speed-toast" aria-live="polite">
          <span className="bili-skip-arrows" aria-hidden="true">
            ▶▶
          </span>
          <span>2.0x 倍速播放中</span>
        </div>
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

      {/* Native structured error overlay */}
      {hasError && !showDrawer && (
        <div className="bili-error-overlay" role="alert">
          <div className="bili-error-card">
            <div className="bili-error-icon" aria-hidden="true">
              <AlertGlyph />
            </div>
            <h3 className="bili-error-heading">{errorHeading(playback?.errorCode)}</h3>
            <p className="bili-error-msg">{playback?.error || '播放线路异常，请重试或切换其他内容'}</p>
            <div className="bili-error-actions">
              {playback?.errorCode === 'login_required' && (
                <button type="button" className="bili-btn-next-part" onClick={sendSignIn}>
                  <PersonGlyph />
                  <span>扫码登录</span>
                </button>
              )}

              {playback?.errorCode !== 'vip_required' && playback?.errorCode !== 'region_blocked' && (
                <button type="button" className="bili-btn-next-part" onClick={retryCurrentPlayback}>
                  <ReplayGlyph />
                  <span>重试播放</span>
                </button>
              )}

              {nextPlayable && (
                <button
                  type="button"
                  className="bili-btn-replay-primary"
                  onClick={() => {
                    if (nextPlayable.kind === 'page') play(undefined, true, nextPlayable.page)
                    else if (nextPlayable.kind === 'episode')
                      play(undefined, true, undefined, { epId: nextPlayable.epId, startSeconds: 0 })
                    else play(nextPlayable.video, true)
                  }}
                >
                  <NextGlyph />
                  <span>播放下一集</span>
                </button>
              )}

              {queueBadge && (
                <button type="button" className="bili-btn-parts" onClick={() => setShowDrawer(true)}>
                  <QueueGlyph />
                  <span>选集</span>
                </button>
              )}

              <button type="button" className="bili-btn-parts" onClick={closePlayer}>
                <span>返回列表</span>
              </button>
            </div>
          </div>
        </div>
      )}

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
          {!isLive && <ProgressBar active={hudVisible} onTouch={touch} />}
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
              aria-label={ended ? '重播' : hasError ? '重试' : isPlaybackPlaying ? '暂停' : '播放'}
              onClick={() => {
                touch()
                if (ended) replay()
                else if (hasError) retryCurrentPlayback()
                else playOrPause()
              }}
            >
              {ended || hasError ? <ReplayGlyph /> : isPlaybackPlaying ? <PauseGlyph /> : <PlayGlyph />}
            </button>

            {isLive && (
              <button
                type="button"
                className="bili-glass bili-pill bili-live-refresh-btn"
                aria-label="刷新线路"
                onClick={() => {
                  touch()
                  if (current) play(current, true)
                  else retryCurrentPlayback()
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
                <TimeDisplay active={hudVisible} />
              </div>
            )}

            <span className="bili-spacer" />

            {/* One-tap Audio-Only ("听视频 / 看画面") toggle in the freed HUD slot */}
            <button
              type="button"
              className={`bili-glass bili-pill bili-audio-toggle-btn${audioOnly ? ' on' : ''}`}
              aria-label={audioOnly ? '切回视频画面' : '切换纯音频听视频'}
              aria-pressed={audioOnly}
              onClick={() => {
                touch()
                toggleAudioOnly()
              }}
            >
              {audioOnly ? <VideoScreenGlyph /> : <HeadphonesGlyph />}
              <span className="bili-pill-text">{audioOnly ? '看画面' : '听视频'}</span>
            </button>

            <button
              ref={settingsBtnRef}
              type="button"
              className={`bili-glass bili-pill${menu === 'settings' ? ' on' : ''}`}
              aria-label={isLive ? '直播画质与画面设置' : '画质与播放设置'}
              aria-haspopup="menu"
              aria-expanded={menu === 'settings'}
              onClick={() => {
                touch()
                setMenu(menu === 'settings' ? null : 'settings')
              }}
            >
              <SettingsGlyph />
              <span className="bili-quality-tag">{audioOnly ? '纯音频' : qualityLabel(activeQuality, isLive)}</span>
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

      {hudVisible && !showDrawer && menu === 'settings' && (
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
