import { type ReactNode, useState } from 'react'
import type {
  BilibiliAnswers,
  BilibiliChannel,
  BilibiliLiveRoom,
  BilibiliMovieItem,
  BilibiliVideo,
} from '../../../../shared/host'
import { ask, openChannel, openResults, play } from '../bilibili'
import { ClockGlyph, FilmGlyph, FireGlyph, LiveGlyph, PersonGlyph, PlayGlyph } from '../glyphs'
import { BiliImage, FeedSkeletons, FeedStatusNote, MovieCard, VideoCard, VideoRow } from '../shared'
import type { ChannelOrder, SearchFilter, SearchOrder } from '../types'
import { usePaginatedFeed } from '../usePaginatedFeed'

const VIDEO_ORDERS: { order: SearchOrder; label: string }[] = [
  { order: 'totalrank', label: '综合' },
  { order: 'click', label: '最多播放' },
  { order: 'pubdate', label: '最新发布' },
  { order: 'dm', label: '最多弹幕' },
]

const CHANNEL_ORDERS: { order: ChannelOrder; label: string; icon: ReactNode }[] = [
  { order: 'pubdate', label: '最新发布', icon: <ClockGlyph /> },
  { order: 'click', label: '最多播放', icon: <FireGlyph /> },
]

function playSearchLive(room: BilibiliLiveRoom) {
  play(
    {
      bvid: `live:${room.roomId}`,
      roomId: room.roomId,
      isLive: true,
      title: room.title,
      author: room.uname,
      artwork: room.cover,
      mid: room.uid ? String(room.uid) : undefined,
    },
    true,
  )
}

export function ResultsView({ query, filter, order }: { query: string; filter: SearchFilter; order: SearchOrder }) {
  const [channels, setChannels] = useState<BilibiliChannel[]>([])
  const [movies, setMovies] = useState<BilibiliMovieItem[]>([])
  const [liveRooms, setLiveRooms] = useState<BilibiliLiveRoom[]>([])

  const {
    items: videos,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliVideo>({
    resetKey: `search-${query}-${filter}-${order}`,
    question: (page) => ({ ask: 'search', query, filter, order: filter === 'videos' ? order : undefined, page }),
    extract: (answer) => answer.videos ?? [],
    getKey: (video) => video.bvid,
    onAnswer: (answer, page) => {
      if (answer.channels) {
        setChannels((before) => {
          if (page === 1) return answer.channels!
          const seen = new Set(before.map((c) => c.mid))
          return [...before, ...answer.channels!.filter((c) => !seen.has(c.mid))]
        })
      } else if (page === 1) {
        setChannels([])
      }

      if (answer.movies) {
        setMovies((before) => {
          if (page === 1) return answer.movies!
          const seen = new Set(before.map((m) => m.seasonId))
          return [...before, ...answer.movies!.filter((m) => !seen.has(m.seasonId))]
        })
      } else if (page === 1) {
        setMovies([])
      }

      if (answer.liveRooms) {
        setLiveRooms((before) => {
          if (page === 1) return answer.liveRooms!
          const seen = new Set(before.map((r) => r.roomId))
          return [...before, ...answer.liveRooms!.filter((r) => !seen.has(r.roomId))]
        })
      } else if (page === 1) {
        setLiveRooms([])
      }
    },
  })

  const filters: { filter: SearchFilter; label: string; icon: ReactNode }[] = [
    { filter: 'videos', label: '视频', icon: <PlayGlyph /> },
    { filter: 'bangumi', label: '影视番剧', icon: <FilmGlyph /> },
    { filter: 'live', label: '直播', icon: <LiveGlyph /> },
    { filter: 'users', label: 'UP主', icon: <PersonGlyph /> },
  ]

  const isEmpty =
    (filter === 'videos' && videos.length === 0) ||
    (filter === 'bangumi' && movies.length === 0) ||
    (filter === 'live' && liveRooms.length === 0) ||
    (filter === 'users' && channels.length === 0)

  return (
    <div className="bili-subview">
      <div className="bili-results-header">
        <div className="bili-segmented-control small" role="tablist" aria-label="搜索结果类型">
          {filters.map((chip) => (
            <button
              key={chip.filter}
              type="button"
              role="tab"
              aria-selected={filter === chip.filter}
              className={`bili-segmented-btn${filter === chip.filter ? ' active' : ''}`}
              onClick={() => filter !== chip.filter && openResults(query, chip.filter, order)}
            >
              <span className="bili-tab-icon">{chip.icon}</span>
              <span>{chip.label}</span>
            </button>
          ))}
        </div>

        {filter === 'videos' && (
          <div className="bili-results-orders" role="group" aria-label="排序方式">
            {VIDEO_ORDERS.map((o) => (
              <button
                key={o.order}
                type="button"
                aria-pressed={order === o.order}
                className={`bili-sort-btn${order === o.order ? ' active' : ''}`}
                onClick={() => order !== o.order && openResults(query, filter, o.order)}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        className={filter === 'videos' ? 'bili-scroll bili-results' : 'bili-scroll bili-results-grid-wrap'}
        onScroll={onScroll}
      >
        {filter === 'users' && (
          <>
            <div className="bili-grid">
              {channels.map((ch) => (
                <button
                  key={ch.mid}
                  type="button"
                  className="bili-channel-row"
                  onClick={() => openChannel({ mid: ch.mid, name: ch.name, avatar: ch.avatar })}
                >
                  {ch.avatar ? (
                    <img
                      className="bili-avatar large"
                      src={ch.avatar}
                      alt=""
                      decoding="async"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span className="bili-avatar large blank">{ch.name.slice(0, 1)}</span>
                  )}
                  <span className="bili-row-text">
                    <span className="bili-title">{ch.name}</span>
                    <span className="bili-sub">
                      {[ch.fans ? `${ch.fans}粉丝` : '', ch.videos ? `${ch.videos}视频` : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {ch.sign && <span className="bili-sign-small">{ch.sign}</span>}
                  </span>
                </button>
              ))}
            </div>
            {status === 'loading' && (
              <div className="bili-results">
                <FeedSkeletons layout="rows" count={channels.length > 0 ? 2 : 4} />
              </div>
            )}
          </>
        )}

        {filter === 'bangumi' && (
          <div className="bili-movie-grid">
            {movies.map((movie) => (
              <MovieCard key={movie.seasonId} movie={movie} />
            ))}
            {status === 'loading' && <FeedSkeletons layout="posters" count={movies.length > 0 ? 3 : 6} />}
          </div>
        )}

        {filter === 'live' && (
          <div className="bili-grid">
            {liveRooms.map((room) => (
              <button
                key={room.roomId}
                type="button"
                className="bili-card bili-live-card"
                onClick={() => playSearchLive(room)}
              >
                <div className="bili-live-thumb-wrap">
                  <BiliImage
                    src={room.cover}
                    loading="lazy"
                    fallback={
                      <span className="bili-thumb-blank" aria-hidden="true">
                        <LiveGlyph />
                      </span>
                    }
                  />
                  <span className="bili-live-pill-badge">
                    <span className="bili-live-pulse-dot small" aria-hidden="true" />
                    直播中
                  </span>
                  {room.online && <span className="bili-live-bottom-heat">{room.online} 人气</span>}
                </div>
                <div className="bili-meta">
                  <span className="bili-title">{room.title}</span>
                  <span className="bili-sub">
                    {room.uname}
                    {room.areaName ? ` · ${room.areaName}` : ''}
                  </span>
                </div>
              </button>
            ))}
            {status === 'loading' && <FeedSkeletons layout="grid" count={liveRooms.length > 0 ? 2 : 6} />}
          </div>
        )}

        {filter === 'videos' && (
          <div className="bili-results">
            {videos.map((video) => (
              <VideoRow key={video.bvid} video={video} />
            ))}
            {status === 'loading' && <FeedSkeletons layout="rows" count={videos.length > 0 ? 2 : 5} />}
          </div>
        )}

        <FeedStatusNote
          status={status}
          empty={isEmpty}
          emptyText={
            filter === 'users'
              ? '未找到相关 UP 主'
              : filter === 'bangumi'
                ? '未找到相关番剧或影视'
                : filter === 'live'
                  ? '未找到相关直播间'
                  : '暂无相关视频'
          }
          onRetry={retry}
        />
      </div>
    </div>
  )
}

export function ChannelView({ channel: known }: { channel: { mid: string; name: string; avatar?: string | null } }) {
  const [channel, setChannel] = useState<BilibiliChannel>({
    mid: known.mid,
    name: known.name || 'UP主',
    avatar: known.avatar,
  })
  const [order, setOrder] = useState<ChannelOrder>('pubdate')
  const [subscribing, setSubscribing] = useState(false)

  const {
    items: videos,
    status,
    scrollRef,
    onScroll,
    retry,
  } = usePaginatedFeed<BilibiliVideo>({
    resetKey: `channel-${known.mid}-${order}`,
    question: (page) => ({ ask: 'channel', mid: known.mid, order, page }),
    extract: (answer) => answer.videos,
    getKey: (video) => video.bvid,
    onAnswer: (answer: BilibiliAnswers) => {
      if (answer.channel) {
        setChannel((prev) => ({
          ...prev,
          ...answer.channel,
          name: answer.channel?.name || prev.name,
        }))
      }
    },
  })

  const toggleSubscribe = async () => {
    if (subscribing || channel.subscribed === undefined || channel.subscribed === null) return
    setSubscribing(true)
    const next = !channel.subscribed
    setChannel((c) => ({ ...c, subscribed: next }))
    const res = await ask({ ask: 'subscribe', mid: known.mid, on: next })
    if (res.failed) {
      setChannel((c) => ({ ...c, subscribed: !next }))
    } else if (res.channel?.subscribed !== undefined && res.channel.subscribed !== null) {
      setChannel((c) => ({ ...c, subscribed: res.channel!.subscribed }))
    }
    setSubscribing(false)
  }

  return (
    <div ref={scrollRef} className="bili-scroll bili-channel-scroll" onScroll={onScroll}>
      <div className="bili-channel-head">
        {channel.banner && (
          <img className="bili-banner" src={channel.banner} alt="" decoding="async" referrerPolicy="no-referrer" />
        )}
        <div className="bili-channel-who">
          {channel.avatar ? (
            <img
              className="bili-avatar large"
              src={channel.avatar}
              alt=""
              decoding="async"
              referrerPolicy="no-referrer"
            />
          ) : (
            <span className="bili-avatar large blank">{channel.name.slice(0, 1)}</span>
          )}
          <div className="bili-channel-text">
            <h2>{channel.name}</h2>
            <span className="bili-sub">
              {[channel.fans ? `${channel.fans} 粉丝` : '', channel.videos ? `${channel.videos} 视频` : '']
                .filter(Boolean)
                .join(' · ')}
            </span>
            {channel.sign && <p className="bili-sign">{channel.sign}</p>}
          </div>
          {channel.subscribed !== undefined && channel.subscribed !== null && (
            <button
              type="button"
              className={`bili-subscribe${channel.subscribed ? ' subscribed' : ''}`}
              aria-pressed={channel.subscribed}
              disabled={subscribing}
              onClick={toggleSubscribe}
            >
              {channel.subscribed ? '已关注' : '关注 UP 主'}
            </button>
          )}
        </div>
      </div>

      <div className="bili-channel-bar" role="group" aria-label="投稿排序">
        <span className="bili-channel-bar-title">投稿视频</span>
        <div className="bili-results-orders">
          {CHANNEL_ORDERS.map((opt) => (
            <button
              key={opt.order}
              type="button"
              aria-pressed={order === opt.order}
              className={`bili-sort-btn${order === opt.order ? ' active' : ''}`}
              onClick={() => setOrder(opt.order)}
            >
              <span className="bili-sort-icon">{opt.icon}</span>
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="bili-grid">
        {videos.map((video) => (
          <VideoCard key={video.bvid} video={video} />
        ))}
        {status === 'loading' && <FeedSkeletons layout="grid" count={videos.length > 0 ? 2 : 6} />}
      </div>

      <FeedStatusNote status={status} empty={videos.length === 0} emptyText="该 UP 主暂无投稿视频" onRetry={retry} />
    </div>
  )
}
