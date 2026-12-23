import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { BilibiliMovieItem } from '../../../../shared/host'
import { selectTab, setMineSection } from '../bilibili'
import {
  CheckGlyph,
  ClockGlyph,
  DocGlyph,
  FilmGlyph,
  FireGlyph,
  PlayGlyph,
  SmileGlyph,
  SortGlyph,
  SparkleGlyph,
  StarGlyph,
  TvGlyph,
} from '../glyphs'
import { FeedSkeletons, FeedStatusNote, MovieCard, SectionTitle } from '../shared'
import { usePaginatedFeed } from '../usePaginatedFeed'

interface MovieCategory {
  seasonType: number
  label: string
  icon: ReactNode
}

const MOVIE_CATEGORIES: MovieCategory[] = [
  { seasonType: 2, label: '电影', icon: <FilmGlyph /> },
  { seasonType: 5, label: '电视剧', icon: <TvGlyph /> },
  { seasonType: 3, label: '纪录片', icon: <DocGlyph /> },
  { seasonType: 7, label: '综艺', icon: <SmileGlyph /> },
  { seasonType: 1, label: '番剧', icon: <SparkleGlyph /> },
]

interface MovieSortOption {
  order: number
  label: string
  icon: ReactNode
}

const MOVIE_SORT_OPTIONS: MovieSortOption[] = [
  { order: 3, label: '最热追剧', icon: <FireGlyph /> },
  { order: 2, label: '最高播放', icon: <PlayGlyph /> },
  { order: 4, label: '高分必看', icon: <StarGlyph /> },
  { order: 0, label: '最新上映', icon: <ClockGlyph /> },
]

export function MovieTab({ signedIn, refreshKey }: { signedIn: boolean; refreshKey: number }) {
  const [selectedType, setSelectedType] = useState(2)
  const [selectedOrder, setSelectedOrder] = useState(3)
  const [sortOpen, setSortOpen] = useState(false)
  const sortBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!sortOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (sortBoxRef.current && !sortBoxRef.current.contains(e.target as Node)) {
        setSortOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setSortOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [sortOpen])

  const { items: myBangumi } = usePaginatedFeed<BilibiliMovieItem>({
    resetKey: `movie-my-bangumi-${signedIn ? 'in' : 'out'}`,
    refreshKey,
    question: () => ({ ask: 'myBangumi', followType: 0, page: 1 }),
    extract: (answer) => (signedIn ? answer.movies : []),
    getKey: (movie) => movie.seasonId,
    cacheable: signedIn,
  })

  const {
    items: movies,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliMovieItem>({
    resetKey: `movie-${selectedType}-${selectedOrder}`,
    refreshKey,
    question: (page) => ({ ask: 'movie', seasonType: selectedType, order: selectedOrder, page }),
    extract: (answer) => answer.movies,
    getKey: (movie) => movie.seasonId,
  })

  const currentSort = MOVIE_SORT_OPTIONS.find((o) => o.order === selectedOrder) ?? MOVIE_SORT_OPTIONS[0]

  return (
    <div ref={scrollRef} className="bili-scroll bili-movie-scroll" onScroll={onScroll}>
      {/* Single-row category + compact sort dropdown */}
      <div className="bili-movie-toolbar">
        <div className="bili-subtabs-wrap">
          <div className="bili-subtabs-track" role="tablist" aria-label="影视频道">
            {MOVIE_CATEGORIES.map((cat) => (
              <button
                key={cat.seasonType}
                type="button"
                role="tab"
                aria-selected={selectedType === cat.seasonType}
                className={`bili-subtab-btn${selectedType === cat.seasonType ? ' active' : ''}`}
                onClick={() => setSelectedType(cat.seasonType)}
              >
                <span className="bili-subtab-icon">{cat.icon}</span>
                <span>{cat.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div ref={sortBoxRef} className="bili-sort-dropdown">
          <button
            type="button"
            className={`bili-sort-trigger${sortOpen ? ' active' : ''}`}
            aria-haspopup="menu"
            aria-expanded={sortOpen}
            aria-label={`排序：${currentSort.label}`}
            onClick={() => setSortOpen((v) => !v)}
          >
            <SortGlyph />
            <span>{currentSort.label}</span>
          </button>

          {sortOpen && (
            <div className="bili-sort-popover" role="menu" aria-label="影视排序">
              {MOVIE_SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.order}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selectedOrder === opt.order}
                  className={`bili-sort-popover-item${selectedOrder === opt.order ? ' active' : ''}`}
                  onClick={() => {
                    setSelectedOrder(opt.order)
                    setSortOpen(false)
                  }}
                >
                  <span className="bili-sort-icon">{opt.icon}</span>
                  <span>{opt.label}</span>
                  {selectedOrder === opt.order && (
                    <span className="bili-sort-check">
                      <CheckGlyph />
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Top quick shelf for personal "正在追" when signed in */}
      {signedIn && myBangumi.length > 0 && (
        <section className="bili-section">
          <SectionTitle
            title="正在追"
            actionLabel="全部 ›"
            onAction={() => {
              setMineSection('bangumi')
              selectTab('mine')
            }}
          />
          <div className="bili-shelf bili-movie-shelf">
            {myBangumi.slice(0, 12).map((movie) => (
              <MovieCard key={movie.seasonId} movie={movie} className="shelf" />
            ))}
          </div>
        </section>
      )}

      <div className="bili-movie-grid">
        {movies.map((movie) => (
          <MovieCard key={movie.seasonId} movie={movie} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="posters" count={movies.length > 0 ? 3 : 6} />}
      </div>

      <FeedStatusNote
        status={status}
        empty={movies.length === 0}
        emptyText="暂无相关影视内容"
        failedText="加载影视失败"
        onRetry={retry}
      />
    </div>
  )
}
