import { useCallback, useEffect, useState } from 'react'
import { formatClock, getNextPlayableItem, play, replay, useBilibili } from '../bilibili'
import { CloseGlyph, NextGlyph, QueueGlyph, ReplayGlyph, TvGlyph } from '../glyphs'
import { BiliImage } from '../shared'

const COUNTDOWN_SEC = 5

export function EndedOverlay({ onOpenDrawer, onDismiss }: { onOpenDrawer: () => void; onDismiss: () => void }) {
  const queue = useBilibili((s) => s.queue)
  const related = useBilibili((s) => s.related)
  const autoPlayNext = useBilibili((s) => s.autoPlayNext)
  const current = useBilibili((s) => s.current)

  const nextItem = getNextPlayableItem()
  const [cancelledFor, setCancelledFor] = useState<string | null>(null)
  const itemKey = `${current?.bvid ?? ''}:${queue?.kind === 'pages' ? queue.page : queue?.kind === 'episodes' ? queue.epId : 0}`
  const autoActive = Boolean(autoPlayNext && nextItem && cancelledFor !== itemKey)
  const [countdownState, setCountdownState] = useState(() => ({
    key: itemKey,
    value: COUNTDOWN_SEC,
  }))
  const countdown = countdownState.key === itemKey ? countdownState.value : COUNTDOWN_SEC

  const playNextNow = useCallback(() => {
    if (!nextItem) return
    if (nextItem.kind === 'page') {
      play(undefined, true, nextItem.page)
    } else if (nextItem.kind === 'episode') {
      play(undefined, true, undefined, { epId: nextItem.epId, startSeconds: 0 })
    } else {
      play(nextItem.video, true)
    }
  }, [nextItem])

  useEffect(() => {
    if (!autoActive) return
    if (countdown <= 0) {
      playNextNow()
      return
    }
    const timer = setTimeout(() => setCountdownState({ key: itemKey, value: countdown - 1 }), 1000)
    return () => clearTimeout(timer)
  }, [autoActive, countdown, itemKey, playNextNow])

  const hasDrawerChoices =
    (queue?.kind === 'pages' && queue.pages.length > 1) || (queue?.kind === 'episodes' && queue.episodes.length > 1)

  return (
    <div className="bili-ended-overlay" role="dialog" aria-label="播放结束">
      <div className="bili-ended-card">
        <div className="bili-ended-top-row">
          <div className="bili-ended-status">
            <span className="bili-ended-status-dot" aria-hidden="true" />
            <span className="bili-ended-status-text">
              {autoActive ? `${countdown} 秒后自动播放下一集` : '播放已结束'}
            </span>
          </div>

          <div className="bili-ended-actions">
            {nextItem && (
              <button type="button" className="bili-btn-next-part" onClick={playNextNow}>
                <NextGlyph />
                <span>{autoActive ? `立即播放 (${countdown}s)` : '播放下一集'}</span>
              </button>
            )}

            {autoActive && (
              <button type="button" className="bili-btn-parts" onClick={() => setCancelledFor(itemKey)}>
                取消连播
              </button>
            )}

            <button type="button" className="bili-btn-replay-primary" onClick={() => replay()}>
              <ReplayGlyph />
              <span>重播</span>
            </button>

            {hasDrawerChoices && (
              <button type="button" className="bili-btn-parts" onClick={onOpenDrawer}>
                <QueueGlyph />
                <span>选集</span>
              </button>
            )}

            <button type="button" className="bili-btn-dismiss" aria-label="收起推荐" onClick={onDismiss}>
              <CloseGlyph />
            </button>
          </div>
        </div>

        {nextItem && (
          <div className="bili-ended-next-preview">
            <span className="bili-ended-next-tag">即将播放</span>
            <span className="bili-ended-next-label">{nextItem.label}</span>
          </div>
        )}

        <div className="bili-ended-shelf-section">
          <div className="bili-ended-shelf-header">
            <span className="bili-ended-shelf-title">相关视频推荐</span>
            <span className="bili-ended-shelf-sub">点击卡片即可直接播放</span>
          </div>

          <div className="bili-ended-shelf">
            {related && related.length > 0 ? (
              related.map((v) => (
                <button key={v.bvid} type="button" className="bili-ended-video-card" onClick={() => play(v, true)}>
                  <div className="bili-ended-thumb">
                    <BiliImage
                      src={v.artwork}
                      fallback={
                        <span className="bili-thumb-blank" aria-hidden="true">
                          <TvGlyph />
                        </span>
                      }
                    />
                    {v.duration ? <span className="bili-badge">{formatClock(v.duration)}</span> : null}
                  </div>
                  <div className="bili-ended-video-info">
                    <span className="bili-title">{v.title}</span>
                    <span className="bili-sub">
                      {v.author}
                      {v.playCount ? ` · ${v.playCount}播放` : ''}
                    </span>
                  </div>
                </button>
              ))
            ) : (
              <div className="bili-ended-loading">
                <span className="bili-note">正在获取推荐视频...</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
