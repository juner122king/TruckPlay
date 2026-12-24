import { go } from '../../state/store'
import { VideoWidgetFrame } from '../media/VideoWidgetFrame'
import { isPlaybackActive, playOrPause, skip, useBilibili } from './bilibili'
import { FullScreenGlyph, NextGlyph, PauseGlyph, PlayGlyph, PreviousGlyph, ReplayGlyph } from './glyphs'

export function BilibiliVideoWidget() {
  const playback = useBilibili((store) => store.playback)
  const playing = useBilibili((store) => store.playing)
  const audioOnly = useBilibili((store) => store.audioOnly)
  const isLive = Boolean(playback?.isLive || playback?.bvid?.startsWith('live:'))
  const isPlayingNow = isPlaybackActive(playing, playback)
  const ended = !isLive && playback?.status === 'ended'

  if (!playback || audioOnly || playback.status === 'error') return null

  return (
    <VideoWidgetFrame
      app="bilibili"
      ariaLabel={playback.title}
      className="bili-widget"
      overClassName="bili-widget-over"
      playing={isPlayingNow}
      ended={ended}
      showSkip={!isLive}
      header={
        <div className="bili-widget-top">
          {isLive && <span className="bili-widget-live">LIVE</span>}
          <span className="yt-widget-title">{playback.title}</span>
        </div>
      }
      prevLabel="上一集/快退"
      playPauseLabel={ended ? '重播' : isPlayingNow ? '暂停' : '播放'}
      nextLabel="下一集/快进"
      fullScreenLabel="全屏播放"
      onPrev={() => skip(-1)}
      onPlayPause={playOrPause}
      onNext={() => skip(1)}
      onFullScreen={() => {
        useBilibili.setState({ returnToPlayer: true })
        go({ type: 'openApp', app: 'bilibili' })
      }}
      glyphs={{
        previous: <PreviousGlyph />,
        next: <NextGlyph />,
        play: <PlayGlyph />,
        pause: <PauseGlyph />,
        replay: <ReplayGlyph />,
        fullScreen: <FullScreenGlyph />,
      }}
    />
  )
}
