import { go } from '../../state/store'
import { VideoWidgetFrame } from '../media/VideoWidgetFrame'
import { playOrPause, skip, useHongguo } from './hongguo'

/**
 * Dashboard Now Playing live video card for Hongguo Short Drama.
 * Embeds the live WebView2 via `VideoHole` (cropped to fit the dashboard frame) with touch HUD controls.
 */
export function HongguoVideoWidget() {
  const playback = useHongguo((store) => store.playback)
  const playing = useHongguo((store) => store.playing)
  const currentDrama = useHongguo((store) => store.currentDrama)
  const currentEpisode = useHongguo((store) => store.currentEpisode)

  if (!playback) return null

  const isPlayingNow = Boolean(playing || playback.status === 'playing')
  const ended = playback.status === 'ended'
  const ep = playback.episodeNumber ?? playback.episode ?? currentEpisode ?? 1
  const label = playback.dramaTitle || currentDrama?.title || playback.title

  return (
    <VideoWidgetFrame
      app="hongguo"
      ariaLabel={playback.title}
      className="hg-widget"
      thumbnailSrc={playback.artwork ?? currentDrama?.cover ?? null}
      playing={isPlayingNow}
      ended={ended}
      header={
        <div className="hg-widget-meta">
          <span className="hg-widget-badge">红果 · 第{ep}集</span>
          <span className="yt-widget-title">{label}</span>
        </div>
      }
      prevLabel="上一集"
      playPauseLabel={ended ? '重播' : isPlayingNow ? '暂停' : '播放'}
      nextLabel="下一集"
      fullScreenLabel="全屏观看"
      onPrev={() => skip(-1)}
      onPlayPause={playOrPause}
      onNext={() => skip(1)}
      onFullScreen={() => {
        useHongguo.setState({ returnToPlayer: true })
        go({ type: 'openApp', app: 'hongguo' })
      }}
    />
  )
}
