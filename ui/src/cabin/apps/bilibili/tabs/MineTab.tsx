import { type ReactNode, type UIEvent, useCallback, useEffect, useRef, useState } from 'react'
import type {
  BilibiliFavoriteFolder,
  BilibiliHistoryCursor,
  BilibiliMovieItem,
  BilibiliVideo,
} from '../../../../shared/host'
import { ask, clearWatched, sendSignIn, setMineSection, useBilibili } from '../bilibili'
import { BookmarkGlyph, FilmGlyph, FolderGlyph, HistoryGlyph, PersonGlyph, WatchLaterGlyph } from '../glyphs'
import { FeedSkeletons, FeedStatusNote, MovieCard, SectionTitle, VideoCard } from '../shared'
import type { MineSection } from '../types'
import { type FeedStatus, usePaginatedFeed } from '../usePaginatedFeed'

export function MineTab({ signedIn, refreshKey }: { signedIn: boolean; refreshKey: number }) {
  const section = useBilibili((store) => store.mineSection)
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
            <p>同步云端观看历史、稍后再看、全部收藏夹与我的追番追剧</p>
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
      <MineSectionBar section={section} onChange={setMineSection} />

      {section === 'history' && <HistoryList key={refreshKey} smoothTop={refreshKey > 0} />}
      {section === 'watchLater' && <WatchLaterList refreshKey={refreshKey} />}
      {section === 'favorites' && <FavoritesList refreshKey={refreshKey} />}
      {section === 'bangumi' && <MyBangumiList refreshKey={refreshKey} />}
    </div>
  )
}

function MineSectionBar({ section, onChange }: { section: MineSection; onChange: (s: MineSection) => void }) {
  const items: { id: MineSection; label: string; icon: ReactNode }[] = [
    { id: 'history', label: '观看历史', icon: <HistoryGlyph /> },
    { id: 'watchLater', label: '稍后再看', icon: <WatchLaterGlyph /> },
    { id: 'favorites', label: '收藏夹', icon: <BookmarkGlyph /> },
    { id: 'bangumi', label: '追番追剧', icon: <FilmGlyph /> },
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

// Lightweight memory cache for cursor-paginated cloud history keyed by account uid
let historyCache: {
  uid: string
  videos: BilibiliVideo[]
  cursor: BilibiliHistoryCursor | null
  hasMore: boolean
  cachedAt: number
} | null = null
const HISTORY_CACHE_TTL_MS = 2 * 60 * 1000

function HistoryList({ smoothTop }: { smoothTop: boolean }) {
  const uid = useBilibili((store) => store.profile?.mid ?? '')
  const [initialCache] = useState(() =>
    !smoothTop && historyCache && historyCache.uid === uid && Date.now() - historyCache.cachedAt < HISTORY_CACHE_TTL_MS
      ? historyCache
      : null,
  )
  const [videos, setVideos] = useState<BilibiliVideo[]>(() => initialCache?.videos ?? [])
  const [cursor, setCursor] = useState<BilibiliHistoryCursor | null>(() => initialCache?.cursor ?? null)
  const [hasMore, setHasMore] = useState(() => initialCache?.hasMore ?? true)
  const [status, setStatus] = useState<FeedStatus>(() => (initialCache ? 'done' : 'loading'))
  const reqSeq = useRef(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  const loadMore = useCallback(
    (nextCursor: BilibiliHistoryCursor | null, reset: boolean) => {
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
        const nextCur = ans.historyCursor ?? null
        const nextMore = Boolean(ans.hasMore && nextCur)
        setVideos((prev) => {
          const merged = reset
            ? incoming.slice(0, 120)
            : [...prev, ...incoming.filter((v) => !prev.some((p) => p.bvid === v.bvid))].slice(0, 120)
          historyCache = { uid, videos: merged, cursor: nextCur, hasMore: nextMore, cachedAt: Date.now() }
          return merged
        })
        setCursor(nextCur)
        setHasMore(nextMore)
        setStatus('done')
      })
    },
    [uid],
  )

  useEffect(() => {
    if (
      !smoothTop &&
      historyCache &&
      historyCache.uid === uid &&
      Date.now() - historyCache.cachedAt < HISTORY_CACHE_TTL_MS
    ) {
      return
    }
    let cancelled = false
    const seq = ++reqSeq.current
    if (smoothTop) {
      historyCache = null
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    }
    ask({ ask: 'history' }).then((ans) => {
      if (cancelled || seq !== reqSeq.current) return
      if (ans.failed) {
        setStatus('failed')
        return
      }
      const list = (ans.videos ?? []).slice(0, 120)
      const nextCur = ans.historyCursor ?? null
      const nextMore = Boolean(ans.hasMore && nextCur)
      historyCache = { uid, videos: list, cursor: nextCur, hasMore: nextMore, cachedAt: Date.now() }
      setVideos(list)
      setCursor(nextCur)
      setHasMore(nextMore)
      setStatus('done')
    })
    return () => {
      cancelled = true
    }
  }, [smoothTop, uid])

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    if (!hasMore || status !== 'done' || videos.length >= 120) return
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
  const [folders, setFolders] = useState<BilibiliFavoriteFolder[]>([])
  const [selectedFolder, setSelectedFolder] = useState<{ id?: number; isSeason?: boolean }>({})

  const activeFolderId = selectedFolder.id
  const activeIsSeason = selectedFolder.isSeason

  const {
    items: videos,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliVideo>({
    resetKey: `mine-favorites-${activeFolderId ?? 'default'}`,
    refreshKey,
    question: (page) => ({
      ask: 'favorites',
      mediaId: activeFolderId,
      isSeason: activeIsSeason,
      page,
    }),
    extract: (ans) => ans.videos,
    getKey: (v) => v.bvid,
    onAnswer: (ans, page) => {
      if (page === 1 && ans.folders && ans.folders.length > 0) {
        setFolders(ans.folders)
        if (!activeFolderId) {
          const initial = ans.folders.find((f) => f.id === ans.mediaId) ?? ans.folders[0]
          if (initial) {
            setSelectedFolder({ id: initial.id, isSeason: initial.folderType === 21 })
          }
        }
      }
    },
  })

  return (
    <div ref={scrollRef} className="bili-scroll bili-mine-scroll" onScroll={onScroll}>
      {folders.length > 1 && (
        <div className="bili-folder-strip" role="tablist" aria-label="选择收藏夹">
          {folders.map((folder) => {
            const selected = (activeFolderId ?? folders[0]?.id) === folder.id
            return (
              <button
                key={folder.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`bili-folder-chip${selected ? ' active' : ''}`}
                onClick={() =>
                  setSelectedFolder({
                    id: folder.id,
                    isSeason: folder.folderType === 21,
                  })
                }
              >
                <FolderGlyph />
                <span className="bili-folder-title">{folder.title}</span>
                {folder.isCollected && <span className="bili-folder-tag">合集</span>}
                <span className="bili-folder-count">{folder.mediaCount}</span>
              </button>
            )
          })}
        </div>
      )}

      <div className="bili-grid">
        {videos.map((v) => (
          <VideoCard key={v.bvid} video={v} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="grid" count={videos.length > 0 ? 2 : 6} />}
      </div>
      <FeedStatusNote
        status={status}
        empty={videos.length === 0}
        emptyText="当前收藏夹暂无视频"
        failedText="加载收藏夹失败"
        onRetry={retry}
      />
    </div>
  )
}

const BANGUMI_FOLLOW_FILTERS: { id: 0 | 1 | 2; label: string }[] = [
  { id: 0, label: '全部' },
  { id: 1, label: '追番' },
  { id: 2, label: '追剧' },
]

function MyBangumiList({ refreshKey }: { refreshKey: number }) {
  const [followType, setFollowType] = useState<0 | 1 | 2>(0)

  const {
    items: movies,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliMovieItem>({
    resetKey: `mine-bangumi-${followType}`,
    refreshKey,
    question: (page) => ({ ask: 'myBangumi', followType, page }),
    extract: (ans) => ans.movies,
    getKey: (m) => m.seasonId,
  })

  return (
    <div ref={scrollRef} className="bili-scroll bili-mine-scroll" onScroll={onScroll}>
      <div className="bili-folder-strip" role="tablist" aria-label="追番追剧类型">
        {BANGUMI_FOLLOW_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={followType === f.id}
            className={`bili-folder-chip${followType === f.id ? ' active' : ''}`}
            onClick={() => setFollowType(f.id)}
          >
            <span>{f.label}</span>
          </button>
        ))}
      </div>

      <div className="bili-movie-grid">
        {movies.map((movie) => (
          <MovieCard key={movie.seasonId} movie={movie} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="posters" count={movies.length > 0 ? 3 : 6} />}
      </div>
      <FeedStatusNote
        status={status}
        empty={movies.length === 0}
        emptyText="暂无追番或追剧记录"
        failedText="加载追番追剧失败"
        onRetry={retry}
      />
    </div>
  )
}
