import { go } from '../../state/store'
import { VideoWidgetFrame } from '../media/VideoWidgetFrame'
import { playOrPause, skip, useDouyin } from './douyin'
import { DouyinLogoGlyph } from './glyphs'

/**
 * Dashboard Now Playing live video card for Douyin (`抖音`).
 * Embeds the live WebView2 via `VideoHole` (cropped to fit the dashboard frame) with CarPlay touch HUD controls.
 */
export function DouyinVideoWidget() {
  const playback = useDouyin((store) => store.playback)
  const playing = useDouyin((store) => store.playing)
  const current = useDouyin((store) => store.current)

  if (!playback) return null

  const isPlayingNow = Boolean(playing || playback.status === 'playing')
  const label = playback.title || current?.title || '抖音精选短视频'
  const author = playback.author || playback.artist || current?.author

  return (
    <VideoWidgetFrame
      app="douyin"
      ariaLabel={label}
      className="dy-widget"
      thumbnailSrc={playback.artwork ?? current?.artwork ?? null}
      playing={isPlayingNow}
      header={
        <div className="dy-widget-meta">
          <span className="dy-widget-badge">
            <DouyinLogoGlyph size={14} />
            <span>抖音{author ? ` · @${author}` : ''}</span>
          </span>
          <span className="yt-widget-title">{label}</span>
        </div>
      }
      prevLabel="上一条"
      playPauseLabel={isPlayingNow ? '暂停' : '播放'}
      nextLabel="下一条"
      fullScreenLabel="全屏观看"
      onPrev={() => skip(-1)}
      onPlayPause={playOrPause}
      onNext={() => skip(1)}
      onFullScreen={() => {
        useDouyin.setState({ returnToPlayer: true })
        go({ type: 'openApp', app: 'douyin' })
      }}
    />
  )
}
