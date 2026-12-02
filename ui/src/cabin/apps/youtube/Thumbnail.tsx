import type { YouTubeVideo } from '../../../shared/host'
import { useText } from '../../state/text'

export function Thumbnail({ video, progress = 0 }: { video: YouTubeVideo; progress?: number }) {
  const text = useText()
  return (
    <span className="yt-thumb">
      {video.thumbnail ? <img src={video.thumbnail} alt="" loading="lazy" /> : <span className="yt-thumb-blank" />}
      {video.live ? (
        <span className="yt-badge live">{text.youtube.live}</span>
      ) : (
        video.duration && <span className="yt-badge">{video.duration}</span>
      )}
      {progress > 0 && <span className="yt-progress" style={{ width: `${Math.min(100, progress * 100)}%` }} />}
    </span>
  )
}
