import { type UIEvent, useCallback, useEffect, useRef, useState } from 'react'
import type { BilibiliHistoryCursor, BilibiliVideo } from '../../../../shared/host'
import { ask, clearWatched, sendSignIn, sendSignOut, setMineSection, useBilibili } from '../bilibili'
import { BookmarkGlyph, HistoryGlyph, PersonGlyph, WatchLaterGlyph } from '../glyphs'
import { FeedSkeletons, FeedStatusNote, SectionTitle, VideoCard } from '../shared'
import type { MineSection } from '../types'
import { type FeedStatus, usePaginatedFeed } from '../usePaginatedFeed'

export function MineTab({ signedIn, refreshKey }: { signedIn: boolean; refreshKey: number }) {
  const section = useBilibili((store) => store.mineSection)
  const profile = useBilibili((store) => store.profile)
  const watched = useBilibili((store) => store.watched)

  if (!signedIn) {
    return (
      <div className="bili-scroll bili-mine">
        <div className="bili-mine-hero-card">
          <div className="bili-signin-guide-icon" aria-hidden="true">
            <PersonGlyph />
          </div>
          <div className="bili-signin-guide-text">
            <h3>登录哔哩哔哩同步我的内容</h3>
            <p>同步云端观看历史断点续播、稍后再看列表与默认收藏夹</p>
          </div>
          <button type="button" className="bili-primary-btn" onClick={sendSignIn}>
            <PersonGlyph />
            <span>扫码登录</span>
          </button>
        </div>

        <section className="bili-section">
          <SectionTitle title="本机观看记录" onClear={watched.length > 0 ? clearWatched : undefined} />
          {watched.length > 0 ? (
            <div className="bili-grid">
              {watched.map((w) => (
                <VideoCard
                  key={w.video.bvid}
                  video={w.video}
                  progress={w.duration > 0 ? w.time / w.duration : 0}
                  resumeTime={w.time}
                />
              ))}
            </div>
          ) : (
            <p className="bili-note">暂无本机观看记录</p>
          )}
        </section>
      </div>
    )
  }

  return (
    <div className="bili-mine-root">
      <div className="bili-mine-header">
        <div className="bili-mine-profile">
          {profile?.avatar ? (
            <img className="bili-avatar" src={profile.avatar} alt="" referrerPolicy="no-referrer" />
          ) : (
            <span className="bili-avatar blank">
              <PersonGlyph />
            </span>
          )}
          <div className="bili-mine-profile-meta">
            <span className="bili-mine-name">{profile?.name || 'B站用户'}</span>
            <span className="bili-mine-sub">已登录账号 · 云端同步中</span>
          </div>
        </div>

        <div className="bili-mine-actions">
          <button type="button" className="bili-ghost-btn" onClick={sendSignIn}>
            切换账号
          </button>
          <button type="button" className="bili-ghost-btn danger" onClick={sendSignOut}>
            退出登录
          </button>
        </div>
      </div>

      <MineSectionBar section={section} onChange={setMineSection} />

      {section === 'history' && <HistoryList key={refreshKey} smoothTop={refreshKey > 0} />}
      {section === 'watchLater' && <WatchLaterList refreshKey={refreshKey} />}
      {section === 'favorites' && <FavoritesList refreshKey={refreshKey} />}
    </div>
  )
}

function MineSectionBar({ section, onChange }: { section: MineSection; onChange: (s: MineSection) => void }) {
  const items: { id: MineSection; label: string; icon: React.ReactNode }[] = [
    { id: 'history', label: '观看历史', icon: <HistoryGlyph /> },
    { id: 'watchLater', label: '稍后再看', icon: <WatchLaterGlyph /> },
    { id: 'favorites', label: '默认收藏夹', icon: <BookmarkGlyph /> },
  ]
  return (
    <div className="bili-subbar bili-mine-subbar">
      <div className="bili-mode-pills" role="tablist" aria-label="我的内容">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            className={`bili-subtab-btn${section === item.id ? ' active' : ''}`}
            onClick={() => onChange(item.id)}
          >
            <span className="bili-subtab-icon">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function HistoryList({ smoothTop }: { smoothTop: boolean }) {
  const [videos, setVideos] = useState<BilibiliVideo[]>([])
  const [cursor, setCursor] = useState<BilibiliHistoryCursor | null>(null)
  const [hasMore, setHasMore] = useState(true)
  const [status, setStatus] = useState<FeedStatus>('loading')
  const reqSeq = useRef(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  const loadMore = useCallback((nextCursor: BilibiliHistoryCursor | null, reset: boolean) => {
    const seq = ++reqSeq.current
    setStatus('loading')
    ask({
      ask: 'history',
      cursorMax: nextCursor?.max,
      cursorViewAt: nextCursor?.viewAt,
      cursorBusiness: nextCursor?.business,
    }).then((ans) => {
      if (seq !== reqSeq.current) return
      if (ans.failed) {
        setStatus('failed')
        return
      }
      const incoming = ans.videos ?? []
      setVideos((prev) => {
        if (reset) return incoming.slice(0, 200)
        const seen = new Set(prev.map((v) => v.bvid))
        return [...prev, ...incoming.filter((v) => !seen.has(v.bvid))].slice(0, 200)
      })
      setCursor(ans.historyCursor ?? null)
      setHasMore(Boolean(ans.hasMore && ans.historyCursor))
      setStatus('done')
    })
  }, [])

  useEffect(() => {
    let cancelled = false
    const seq = ++reqSeq.current
    if (smoothTop) {
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    }
    ask({ ask: 'history' }).then((ans) => {
      if (cancelled || seq !== reqSeq.current) return
      if (ans.failed) {
        setStatus('failed')
        return
      }
      setVideos(ans.videos ?? [])
      setCursor(ans.historyCursor ?? null)
      setHasMore(Boolean(ans.hasMore && ans.historyCursor))
      setStatus('done')
    })
    return () => {
      cancelled = true
    }
  }, [smoothTop])

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    if (!hasMore || status !== 'done' || videos.length >= 200) return
    const el = e.currentTarget
    if (el.scrollTop + el.clientHeight > el.scrollHeight - el.clientHeight * 0.8) {
      loadMore(cursor, false)
    }
  }

  return (
    <div ref={scrollRef} className="bili-scroll bili-mine-scroll" onScroll={onScroll}>
      <div className="bili-grid">
        {videos.map((v) => (
          <VideoCard key={v.bvid} video={v} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="grid" count={videos.length > 0 ? 2 : 6} />}
      </div>
      <FeedStatusNote
        status={status}
        empty={videos.length === 0}
        emptyText="暂无云端观看历史"
        failedText="加载观看历史失败"
        onRetry={() => loadMore(videos.length > 0 ? cursor : null, videos.length === 0)}
      />
    </div>
  )
}

function WatchLaterList({ refreshKey }: { refreshKey: number }) {
  const {
    items: videos,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliVideo>({
    resetKey: 'mine-watch-later',
    refreshKey,
    question: () => ({ ask: 'watchLater' }),
    extract: (ans) => ans.videos,
    getKey: (v) => v.bvid,
  })

  return (
    <div ref={scrollRef} className="bili-scroll bili-mine-scroll" onScroll={onScroll}>
      <div className="bili-grid">
        {videos.map((v) => (
          <VideoCard key={v.bvid} video={v} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="grid" count={6} />}
      </div>
      <FeedStatusNote
        status={status}
        empty={videos.length === 0}
        emptyText="稍后再看列表为空"
        failedText="加载稍后再看失败"
        onRetry={retry}
      />
    </div>
  )
}

function FavoritesList({ refreshKey }: { refreshKey: number }) {
  const mediaIdRef = useRef<number | undefined>(undefined)

  const {
    items: videos,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliVideo>({
    resetKey: 'mine-favorites',
    refreshKey,
    question: (page) => ({ ask: 'favorites', mediaId: mediaIdRef.current, page }),
    extract: (ans) => ans.videos,
    getKey: (v) => v.bvid,
    onAnswer: (ans) => {
      if (ans.mediaId) mediaIdRef.current = ans.mediaId
    },
  })

  return (
    <div ref={scrollRef} className="bili-scroll bili-mine-scroll" onScroll={onScroll}>
      <div className="bili-grid">
        {videos.map((v) => (
          <VideoCard key={v.bvid} video={v} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="grid" count={videos.length > 0 ? 2 : 6} />}
      </div>
      <FeedStatusNote
        status={status}
        empty={videos.length === 0}
        emptyText="默认收藏夹暂无视频"
        failedText="加载收藏夹失败"
        onRetry={retry}
      />
    </div>
  )
}
