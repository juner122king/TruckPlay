import { isPlaybackActive, openPlayer, playOrPause, stopVideo, useBilibili } from './bilibili'
import { CloseGlyph, HeadphonesGlyph, PauseGlyph, PlayGlyph, TvGlyph } from './glyphs'
import { BiliImage } from './shared'

export function NowPlayingBar() {
  const playback = useBilibili((store) => store.playback)
  const open = useBilibili((store) => store.open)
  const playing = useBilibili((store) => store.playing)
  const audioOnly = useBilibili((store) => store.audioOnly)

  if (!playback || open) return null

  const isPlayingNow = isPlaybackActive(playing, playback)
  const isError = playback.status === 'error'

  return (
    <div className="bili-now" role="region" aria-label="正在播放">
      <button
        type="button"
        className="bili-now-open"
        aria-label={`展开播放器：${playback.title}`}
        onClick={() => openPlayer(true)}
      >
        <span className="bili-thumb bili-now-video">
          <BiliImage
            src={playback.artwork}
            fallback={
              <span className="bili-thumb-blank" aria-hidden="true">
                <TvGlyph />
              </span>
            }
          />
          {audioOnly ? (
            <span className="bili-now-badge audio" aria-hidden="true">
              <HeadphonesGlyph />
            </span>
          ) : playback.isLive ? (
            <span className="bili-now-badge live" aria-hidden="true">
              LIVE
            </span>
          ) : isPlayingNow ? (
            <span className="bili-now-eq" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          ) : null}
        </span>

        <span className="bili-now-text">
          <span className="bili-title">{playback.title}</span>
          <span className="bili-sub">
            {isError
              ? playback.error || '播放异常'
              : audioOnly
                ? `听视频 · ${playback.artist}`
                : playback.isLive
                  ? `直播中 · ${playback.artist}`
                  : playback.artist}
          </span>
        </span>
      </button>

      <button
        type="button"
        className="bili-round"
        aria-label={isPlayingNow ? '暂停' : '播放'}
        onClick={() => playOrPause()}
      >
        {isPlayingNow ? <PauseGlyph /> : <PlayGlyph />}
      </button>

      <button type="button" className="bili-round" aria-label="关闭播放" onClick={() => stopVideo()}>
        <CloseGlyph />
      </button>
    </div>
  )
}
