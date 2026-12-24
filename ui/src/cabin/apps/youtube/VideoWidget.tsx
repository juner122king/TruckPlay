import { go } from '../../state/store'
import { useText } from '../../state/text'
import { VideoWidgetFrame } from '../media/VideoWidgetFrame'
import { comingUp, command, nextVideo, play, positionNow, previousVideo, useYouTube } from './youtube'

/**
 * The Dashboard's Now Playing while a video plays: only the video, filling the card. A press brings up its
 * controls over it (previous, play or pause, next, and full screen), gone again after a while.
 */
export function VideoWidget() {
  const text = useText()
  const current = useYouTube((store) => store.current)
  const playing = useYouTube((store) => store.state?.state === 1 && store.state.video === store.current?.video)
  const hasNext = useYouTube((store) => comingUp(store).length > 0)

  return (
    <VideoWidgetFrame
      ariaLabel={current?.title}
      playing={playing}
      hasContent={current !== null}
      header={<span className="yt-widget-title">{current?.title}</span>}
      prevLabel={text.previous}
      playPauseLabel={playing ? text.pause : text.play}
      nextLabel={text.next}
      nextDisabled={!hasNext}
      fullScreenLabel={text.youtube.fullScreen}
      onPrev={() => {
        const before = previousVideo()
        if (positionNow() > 5 || !before) command({ action: 'seek', seconds: 0 })
        else play(before, false)
      }}
      onPlayPause={() => command({ action: playing ? 'pause' : 'play' })}
      onNext={() => {
        const next = nextVideo()
        if (next) play(next, false)
      }}
      onFullScreen={() => {
        useYouTube.setState({ returnToPlayer: true })
        go({ type: 'openApp', app: 'youtube' })
      }}
    />
  )
}
