import { go } from '../../state/store'
import { useText } from '../../state/text'
import { VideoWidgetFrame } from '../media/VideoWidgetFrame'
import { CloseGlyph, FullScreenGlyph } from '../youtube/glyphs'
import { nameOf, playOrPause, replay, skip, stopPlayback, useCurrentSong, usePlayer } from './player'

/**
 * Dashboard Now Playing widget while Player plays a local video: shows the live video through VideoHole
 * (cropped to fill the card) with touch HUD controls to skip, play/pause, expand to full screen, or close.
 */
export function PlayerVideoWidget() {
  const text = useText()
  const item = useCurrentSong()
  const playback = usePlayer((state) => state.playback)

  if (!playback || !item) return null

  const playing = Boolean(playback.playing && !playback.ended)
  const ended = Boolean(playback.ended)
  const title = nameOf(item)
  const openFullScreen = () => {
    usePlayer.setState({ returnToVideo: true })
    go({ type: 'openApp', app: 'player' })
  }

  return (
    <VideoWidgetFrame
      app="player"
      ariaLabel={title}
      playing={playing}
      ended={ended}
      header={<span className="yt-widget-title pl-widget-title">{title}</span>}
      prevLabel={text.previous}
      playPauseLabel={ended ? text.player.replay : playing ? text.pause : text.play}
      nextLabel={text.next}
      fullScreenLabel={text.player.fullScreen}
      onPrev={() => skip(-1)}
      onPlayPause={() => {
        if (ended) replay()
        else playOrPause()
      }}
      onNext={() => skip(1)}
      onFullScreen={openFullScreen}
      actionsSlot={
        <div className="pl-widget-actions">
          <button
            type="button"
            className="pl-widget-action"
            aria-label={text.player.fullScreen}
            onClick={openFullScreen}
          >
            <FullScreenGlyph />
          </button>
          <button
            type="button"
            className="pl-widget-action close"
            aria-label={text.player.closeVideo}
            onClick={stopPlayback}
          >
            <CloseGlyph />
          </button>
        </div>
      }
    />
  )
}
