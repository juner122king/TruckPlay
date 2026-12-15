import type { RefObject } from 'react'
import { formatClock, play, useBilibili } from '../bilibili'
import { CloseGlyph, TvGlyph } from '../glyphs'
import { BiliImage } from '../shared'

export function EpisodeDrawer({
  drawerBtnRef,
  onClose,
}: {
  drawerBtnRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const queue = useBilibili((s) => s.queue)
  const related = useBilibili((s) => s.related)

  const hasPages = queue?.kind === 'pages' && queue.pages.length > 1
  const hasEpisodes = queue?.kind === 'episodes' && queue.episodes.length > 1
  const title = hasEpisodes ? '剧集选集' : hasPages ? '分P选集与推荐' : '相关推荐'

  const close = () => {
    onClose()
    drawerBtnRef.current?.focus()
  }

  return (
    <div
      className="bili-drawer-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="bili-drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="bili-drawer-header">
          <h3>{title}</h3>
          <button type="button" className="bili-glass bili-round" aria-label="关闭抽屉" onClick={close}>
            <CloseGlyph />
          </button>
        </div>

        <div className="bili-drawer-body">
          {hasPages && queue.kind === 'pages' && (
            <section className="bili-drawer-section">
              <h4>选集 ({queue.pages.length}P)</h4>
              <div className="bili-pages-grid">
                {queue.pages.map((p) => (
                  <button
                    key={p.page}
                    type="button"
                    className={`bili-page-chip${queue.page === p.page ? ' active' : ''}`}
                    aria-current={queue.page === p.page ? 'true' : undefined}
                    onClick={() => {
                      play(undefined, true, p.page)
                      onClose()
                    }}
                  >
                    <span className="bili-page-num">P{p.page}</span>
                    <span className="bili-page-name">{p.part}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {hasEpisodes && queue.kind === 'episodes' && (
            <section className="bili-drawer-section">
              <h4>全部剧集 ({queue.episodes.length}集)</h4>
              <div className="bili-episodes-list">
                {queue.episodes.map((ep) => (
                  <button
                    key={ep.epId}
                    type="button"
                    className={`bili-episode-row${queue.epId === ep.epId ? ' active' : ''}`}
                    aria-current={queue.epId === ep.epId ? 'true' : undefined}
                    onClick={() => {
                      play(undefined, true, undefined, { epId: ep.epId, startSeconds: 0 })
                      onClose()
                    }}
                  >
                    <span className="bili-episode-main">
                      <span className="bili-episode-title">{ep.title}</span>
                      {ep.longTitle && <span className="bili-episode-sub">{ep.longTitle}</span>}
                    </span>
                    {ep.badge && <span className="bili-episode-badge">{ep.badge}</span>}
                  </button>
                ))}
              </div>
            </section>
          )}

          {related && related.length > 0 && (
            <section className="bili-drawer-section">
              <h4>相关推荐</h4>
              <div className="bili-related-list">
                {related.map((v) => (
                  <button
                    key={v.bvid}
                    type="button"
                    className="bili-related-card"
                    onClick={() => {
                      play(v, true)
                      onClose()
                    }}
                  >
                    <div className="bili-related-thumb">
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
                    <div className="bili-related-info">
                      <span className="bili-title">{v.title}</span>
                      <span className="bili-sub">{v.author}</span>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
