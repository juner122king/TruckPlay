import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { BilibiliMovieItem, BilibiliVideo } from '../../../shared/host'
import { formatClock, openChannel, play, playMovieItem, sendSignIn, sendSignOut, useBilibili } from './bilibili'
import { FilmGlyph, PersonGlyph, StarGlyph, TvGlyph } from './glyphs'
import type { FeedStatus } from './usePaginatedFeed'

export function BiliImage({
  src,
  alt = '',
  className,
  loading,
  fallback,
}: {
  src?: string | null
  alt?: string
  className?: string
  loading?: 'lazy' | 'eager'
  fallback: ReactNode
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (!src || failedSrc === src) {
    return <>{fallback}</>
  }
  return (
    <img
      src={src}
      alt={alt}
      className={className}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
    />
  )
}

export function Thumbnail({ video, progress, rank }: { video: BilibiliVideo; progress?: number; rank?: number }) {
  const computedProgress =
    progress ?? (video.progress && video.duration && video.duration > 0 ? video.progress / video.duration : 0)

  return (
    <span className="bili-thumb">
      <BiliImage
        src={video.artwork}
        loading="lazy"
        fallback={
          <span className="bili-thumb-blank" aria-hidden="true">
            <TvGlyph />
          </span>
        }
      />
      {rank !== undefined && (
        <span
          className={`bili-rank-badge ${rank === 0 ? 'gold' : rank === 1 ? 'silver' : rank === 2 ? 'bronze' : 'normal'}`}
        >
          {rank < 3 ? `TOP ${rank + 1}` : rank + 1}
        </span>
      )}
      {video.isLive ? (
        <span className="bili-badge live">直播中</span>
      ) : video.duration ? (
        <span className="bili-badge">{formatClock(video.duration)}</span>
      ) : null}
      {computedProgress > 0 && (
        <span className="bili-progress" style={{ width: `${Math.min(100, Math.max(4, computedProgress * 100))}%` }} />
      )}
    </span>
  )
}

function VideoMetaSub({ video, stats }: { video: BilibiliVideo; stats: string }) {
  return (
    <div className="bili-sub">
      {video.mid ? (
        <button
          type="button"
          className="bili-author-link"
          onClick={() => openChannel({ mid: video.mid!, name: video.author })}
        >
          {video.author}
        </button>
      ) : (
        <span className="bili-author-plain">{video.author}</span>
      )}
      {stats && <span className="bili-sub-stats"> · {stats}</span>}
    </div>
  )
}

export function VideoCard({
  video,
  rank,
  progress,
  resumeTime,
  className = '',
}: {
  video: BilibiliVideo
  rank?: number
  progress?: number
  resumeTime?: number
  className?: string
}) {
  const savedTime = resumeTime ?? (video.progress && video.progress >= 5 ? video.progress : 0)
  const stats = [savedTime > 0 ? `续播 ${formatClock(savedTime)}` : null, video.playCount, video.pubdate]
    .filter(Boolean)
    .join(' · ')

  return (
    <article className={`bili-card ${className}`.trim()}>
      <Thumbnail video={video} rank={rank} progress={progress} />
      <div className="bili-meta">
        <button type="button" className="bili-card-trigger" onClick={() => play(video, true)}>
          <span className="bili-title">{video.title}</span>
        </button>
        <VideoMetaSub video={video} stats={stats} />
      </div>
    </article>
  )
}

export function VideoRow({
  video,
  progress,
  onClick,
}: {
  video: BilibiliVideo
  progress?: number
  onClick?: () => void
}) {
  const savedTime = video.progress && video.progress >= 5 ? video.progress : 0
  const stats = [savedTime > 0 ? `已看 ${formatClock(savedTime)}` : null, video.playCount, video.pubdate]
    .filter(Boolean)
    .join(' · ')

  return (
    <article className="bili-row">
      <Thumbnail video={video} progress={progress} />
      <div className="bili-row-text">
        <button type="button" className="bili-card-trigger" onClick={onClick ?? (() => play(video, true))}>
          <span className="bili-title">{video.title}</span>
        </button>
        <VideoMetaSub video={video} stats={stats} />
      </div>
    </article>
  )
}

function movieBadgeClass(badge?: string) {
  if (!badge) return ''
  if (badge.includes('会员')) return 'vip'
  if (badge.includes('独家') || badge.includes('独播')) return 'exclusive'
  if (badge.includes('出品')) return 'original'
  if (badge.includes('限免') || badge.includes('限时')) return 'limited'
  return 'free'
}

export function MovieCard({ movie, className = '' }: { movie: BilibiliMovieItem; className?: string }) {
  const sub = movie.progressText || movie.subTitle || movie.order || '哔哩哔哩影视'
  return (
    <button type="button" className={`bili-movie-card ${className}`.trim()} onClick={() => playMovieItem(movie, true)}>
      <div className="bili-movie-poster-wrap">
        <BiliImage
          src={movie.cover}
          loading="lazy"
          fallback={
            <span className="bili-thumb-blank" aria-hidden="true">
              <FilmGlyph />
            </span>
          }
        />
        {movie.badge && <span className={`bili-movie-badge ${movieBadgeClass(movie.badge)}`}>{movie.badge}</span>}
        {movie.score && (
          <span className="bili-movie-score-badge">
            <StarGlyph />
            <span>{movie.score}</span>
          </span>
        )}
        {movie.indexShow && <span className="bili-movie-status-pill">{movie.indexShow}</span>}
      </div>
      <div className="bili-movie-meta">
        <span className="bili-movie-title">{movie.title}</span>
        <span className={`bili-movie-sub${movie.progressText ? ' resume' : ''}`}>{sub}</span>
      </div>
    </button>
  )
}

export function SectionTitle({
  title,
  actionLabel,
  onAction,
  onClear,
}: {
  title: string
  actionLabel?: string
  onAction?: () => void
  onClear?: () => void
}) {
  return (
    <div className="bili-section-title">
      <h3 className="bili-section-heading">{title}</h3>
      {onAction && actionLabel && (
        <button type="button" className="bili-clear" onClick={onAction}>
          {actionLabel}
        </button>
      )}
      {onClear && (
        <button type="button" className="bili-clear" onClick={onClear}>
          清除
        </button>
      )}
    </div>
  )
}

export function FeedSkeletons({ layout, count }: { layout: 'rows' | 'grid' | 'posters'; count: number }) {
  if (layout === 'posters') {
    return (
      <>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="bili-movie-card bili-skeleton" aria-hidden="true">
            <span className="bili-movie-poster-wrap" />
            <span className="bili-movie-meta">
              <span className="bili-skeleton-line" />
              <span className="bili-skeleton-line short" />
            </span>
          </div>
        ))}
      </>
    )
  }

  return (
    <>
      {Array.from({ length: count }, (_, i) =>
        layout === 'grid' ? (
          <div key={i} className="bili-card bili-skeleton" aria-hidden="true">
            <span className="bili-thumb" />
            <span className="bili-meta">
              <span className="bili-skeleton-line" />
              <span className="bili-skeleton-line short" />
            </span>
          </div>
        ) : (
          <div key={i} className="bili-row bili-skeleton" aria-hidden="true">
            <span className="bili-thumb" />
            <span className="bili-row-text">
              <span className="bili-skeleton-line" />
              <span className="bili-skeleton-line short" />
            </span>
          </div>
        ),
      )}
    </>
  )
}

export function FeedStatusNote({
  status,
  empty,
  emptyText,
  failedText = '加载失败',
  onRetry,
}: {
  status: FeedStatus
  empty: boolean
  emptyText: string
  failedText?: string
  onRetry: () => void
}) {
  if (status === 'done' && empty) {
    return <p className="bili-note">{emptyText}</p>
  }
  if (status === 'failed') {
    return (
      <div className="bili-note" role="status">
        <span>{failedText}</span>
        <button type="button" className="bili-retry-btn" onClick={onRetry}>
          重试
        </button>
      </div>
    )
  }
  return null
}

export function AccountControl() {
  const signedIn = useBilibili((store) => store.signedIn)
  const profile = useBilibili((store) => store.profile)
  const [menuOpen, setMenuOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setMenuOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  if (!signedIn) {
    return (
      <button type="button" className="bili-sign-in" onClick={sendSignIn}>
        <PersonGlyph />
        <span>登录</span>
      </button>
    )
  }

  return (
    <div ref={boxRef} className="bili-account-box">
      <button
        ref={triggerRef}
        type="button"
        className="bili-me"
        aria-label={profile?.name ? `${profile.name} 账号菜单` : '账号菜单'}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setMenuOpen(true)
            requestAnimationFrame(() => itemRefs.current[0]?.focus())
          }
        }}
      >
        {profile?.avatar ? (
          <img src={profile.avatar} alt="" decoding="async" referrerPolicy="no-referrer" />
        ) : (
          <PersonGlyph />
        )}
      </button>

      {menuOpen && (
        <div
          className="bili-account-popover"
          role="menu"
          aria-label="账号操作"
          onKeyDown={(e) => {
            const items = itemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el))
            if (items.length === 0) return
            const idx = items.indexOf(document.activeElement as HTMLButtonElement)
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              items[(idx + 1) % items.length].focus()
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              items[(idx - 1 + items.length) % items.length].focus()
            }
          }}
        >
          {profile?.name && (
            <div className="bili-account-name" role="presentation">
              {profile.name}
            </div>
          )}
          <button
            ref={(el) => {
              itemRefs.current[0] = el
            }}
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false)
              sendSignIn()
            }}
          >
            切换账号
          </button>
          <button
            ref={(el) => {
              itemRefs.current[1] = el
            }}
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              setMenuOpen(false)
              sendSignOut()
            }}
          >
            退出登录
          </button>
        </div>
      )}
    </div>
  )
}

export function SigningInBanner() {
  const signingIn = useBilibili((store) => store.signingIn)
  if (!signingIn) return null
  return (
    <div className="bili-signing-in-banner" role="status">
      <span className="bili-spinner" aria-hidden="true" />
      <span>请在电脑屏幕上使用哔哩哔哩手机客户端扫码登录...</span>
    </div>
  )
}
