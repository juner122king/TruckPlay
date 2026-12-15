import type { BilibiliVideo } from '../../../../shared/host'
import { clearWatched, sendSignIn, setHomeMode, useBilibili } from '../bilibili'
import { FireGlyph, PersonGlyph, SignalGlyph, SparkleGlyph } from '../glyphs'
import { FeedSkeletons, FeedStatusNote, SectionTitle, VideoCard } from '../shared'
import type { HomeMode } from '../types'
import { usePaginatedFeed } from '../usePaginatedFeed'

export function HomeTab({ signedIn, refreshKey }: { signedIn: boolean; refreshKey: number }) {
  const mode = useBilibili((store) => store.homeMode)
  const watched = useBilibili((store) => store.watched)

  if (mode === 'following' && !signedIn) {
    return (
      <div className="bili-scroll bili-home">
        <HomeModeBar mode={mode} onChange={setHomeMode} />
        <div className="bili-signin-guide-card">
          <div className="bili-signin-guide-icon" aria-hidden="true">
            <SignalGlyph />
          </div>
          <div className="bili-signin-guide-text">
            <h3>登录查看关注 UP 主更新</h3>
            <p>登录后自动聚合关注 UP 主的最新投稿视频，开车时直接点播</p>
          </div>
          <button type="button" className="bili-primary-btn" onClick={sendSignIn}>
            <PersonGlyph />
            <span>扫码登录</span>
          </button>
        </div>
      </div>
    )
  }

  return (
    <HomeFeed mode={mode} signedIn={signedIn} refreshKey={refreshKey} watched={watched} onChangeMode={setHomeMode} />
  )
}

function HomeModeBar({ mode, onChange }: { mode: HomeMode; onChange: (m: HomeMode) => void }) {
  const modes: { id: HomeMode; label: string; icon: React.ReactNode }[] = [
    { id: 'recommend', label: '个性推荐', icon: <SparkleGlyph /> },
    { id: 'popular', label: '热门榜', icon: <FireGlyph /> },
    { id: 'following', label: '关注更新', icon: <SignalGlyph /> },
  ]

  return (
    <div className="bili-subbar">
      <div className="bili-mode-pills" role="tablist" aria-label="首页分类">
        {modes.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={mode === m.id}
            className={`bili-subtab-btn${mode === m.id ? ' active' : ''}`}
            onClick={() => onChange(m.id)}
          >
            <span className="bili-subtab-icon">{m.icon}</span>
            <span>{m.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function HomeFeed({
  mode,
  signedIn,
  refreshKey,
  watched,
  onChangeMode,
}: {
  mode: HomeMode
  signedIn: boolean
  refreshKey: number
  watched: ReturnType<typeof useBilibili.getState>['watched']
  onChangeMode: (m: HomeMode) => void
}) {
  const {
    items: videos,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliVideo>({
    resetKey: `${mode}-${signedIn ? 'in' : 'out'}`,
    refreshKey,
    question: (page) => {
      if (mode === 'following') return { ask: 'feed', which: 'dynamic', page }
      if (mode === 'popular') return { ask: 'popular', page, freshIdx: refreshKey }
      return signedIn
        ? { ask: 'feed', which: 'recommend', page, freshIdx: refreshKey }
        : { ask: 'popular', page, freshIdx: refreshKey }
    },
    extract: (answer) => answer.videos,
    getKey: (video) => video.bvid,
  })

  return (
    <div ref={scrollRef} className="bili-scroll bili-home" onScroll={onScroll}>
      <HomeModeBar mode={mode} onChange={onChangeMode} />

      {mode === 'recommend' && watched.length > 0 && (
        <section className="bili-section">
          <SectionTitle title="继续观看" onClear={clearWatched} />
          <div className="bili-shelf">
            {watched.slice(0, 10).map((w) => (
              <VideoCard
                key={w.video.bvid}
                video={w.video}
                progress={w.duration > 0 ? w.time / w.duration : 0}
                resumeTime={w.time}
                className="shelf"
              />
            ))}
          </div>
        </section>
      )}

      <div className="bili-grid">
        {videos.map((video, index) => (
          <VideoCard key={video.bvid} video={video} rank={mode === 'popular' && refreshKey === 0 ? index : undefined} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="grid" count={videos.length > 0 ? 2 : 6} />}
      </div>

      <FeedStatusNote
        status={status}
        empty={videos.length === 0}
        emptyText={
          mode === 'following' ? '关注的 UP 主暂无新视频' : mode === 'popular' ? '暂无热门视频' : '暂无推荐视频'
        }
        onRetry={retry}
      />
    </div>
  )
}
