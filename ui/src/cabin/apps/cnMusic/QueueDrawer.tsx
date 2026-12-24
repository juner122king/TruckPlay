import { useEffect } from 'react'
import { CloseGlyph, RepeatGlyph, RepeatOneGlyph, ShuffleGlyph } from '../music/glyphs'
import type { CnMusicStoreHandle, CnMusicTrack } from './createStore'
import { TrashGlyph } from './glyphs'

export interface QueueDrawerProps<
  TTrack extends CnMusicTrack = CnMusicTrack,
  TTab extends string = string,
  TMyCategory extends string = string,
> {
  store: CnMusicStoreHandle<TTrack, TTab, TMyCategory>
  getVipBadge(track: TTrack): string | null
}

/** Shared slide-in queue drawer for domestic music apps. */
export function QueueDrawer<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  store,
  getVipBadge,
}: QueueDrawerProps<TTrack, TTab, TMyCategory>) {
  const queue = store.useStore((s) => s.queue)
  const queueIndex = store.useStore((s) => s.queueIndex)
  const queueOpen = store.useStore((s) => s.queueOpen)
  const playing = store.useStore((s) => s.playing)
  const playMode = store.useStore((s) => s.playMode)

  useEffect(() => {
    if (!queueOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') store.toggleQueue(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [queueOpen, store])

  if (!queueOpen) return null

  const modeLabel = playMode === 'loop' ? '列表循环' : playMode === 'shuffle' ? '随机播放' : '单曲循环'

  return (
    <div className="cnm-drawer-backdrop" onClick={() => store.toggleQueue(false)}>
      <aside
        className="cnm-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="播放队列"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="cnm-drawer-head">
          <div className="cnm-drawer-title-group">
            <h3 className="cnm-drawer-title">当前播放</h3>
            <span className="cnm-drawer-count">{queue.length} 首</span>
          </div>

          <div className="cnm-drawer-actions">
            <button
              type="button"
              className="cnm-drawer-mode-btn"
              onClick={store.togglePlayMode}
              aria-label={`切换播放模式，当前${modeLabel}`}
            >
              {playMode === 'loop' && <RepeatGlyph size={18} />}
              {playMode === 'shuffle' && <ShuffleGlyph size={18} />}
              {playMode === 'single' && <RepeatOneGlyph size={18} />}
              <span>{modeLabel}</span>
            </button>

            {queue.length > 0 && (
              <button type="button" className="cnm-drawer-clear-btn" onClick={store.clearQueue} aria-label="清空列表">
                <TrashGlyph size={18} />
                <span>清空</span>
              </button>
            )}

            <button
              type="button"
              className="cnm-drawer-close-btn"
              onClick={() => store.toggleQueue(false)}
              aria-label="关闭队列"
            >
              <CloseGlyph size={20} />
            </button>
          </div>
        </header>

        <div className="cnm-drawer-list">
          {queue.length === 0 ? (
            <div className="cnm-drawer-empty">播放列表为空</div>
          ) : (
            queue.map((track, idx) => {
              const isCurrent = idx === queueIndex
              const vipBadge = getVipBadge(track)
              const isUnplayable = track.playable === false
              return (
                <div
                  key={`${track.id}-${idx}`}
                  className={`cnm-queue-row${isCurrent ? ' active' : ''}${isUnplayable ? ' unplayable' : ''}`}
                >
                  <button
                    type="button"
                    className="cnm-queue-main"
                    onClick={() => store.playQueueTrack(idx)}
                    aria-current={isCurrent ? 'true' : undefined}
                  >
                    <span className="cnm-queue-indicator">
                      {isCurrent ? (
                        <span className="cnm-sound-bars" aria-hidden="true">
                          <i className={`b1${playing ? ' anim' : ''}`} />
                          <i className={`b2${playing ? ' anim' : ''}`} />
                          <i className={`b3${playing ? ' anim' : ''}`} />
                        </span>
                      ) : (
                        <span className="cnm-queue-num">{idx + 1}</span>
                      )}
                    </span>

                    <span className="cnm-queue-body">
                      <span className="cnm-queue-title-row">
                        <span className="cnm-queue-title">{track.title}</span>
                        {vipBadge && <span className="cnm-badge-vip">{vipBadge}</span>}
                      </span>
                      <span className="cnm-queue-artist">{track.artist}</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="cnm-queue-remove"
                    onClick={() => store.removeFromQueue(idx)}
                    aria-label={`移除 ${track.title}`}
                  >
                    <CloseGlyph size={16} />
                  </button>
                </div>
              )
            })
          )}
        </div>
      </aside>
    </div>
  )
}
