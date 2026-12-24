import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { VideoWidgetFrame } from './VideoWidgetFrame'

describe('VideoWidgetFrame', () => {
  it('renders unified live video widget shell with custom classes, aria label, and video hole', () => {
    const html = renderToStaticMarkup(
      <VideoWidgetFrame
        app="bilibili"
        ariaLabel="Bilibili"
        className="bili-widget"
        overClassName="bili-widget-over"
        playing={true}
        header={<div className="bili-widget-head">Test Video</div>}
        prevLabel="Previous"
        playPauseLabel="Pause"
        nextLabel="Next"
        fullScreenLabel="Full screen"
        onPrev={vi.fn()}
        onPlayPause={vi.fn()}
        onNext={vi.fn()}
        onFullScreen={vi.fn()}
      />,
    )
    expect(html).toContain('widget now-playing yt-widget bili-widget')
    expect(html).toContain('aria-label="Bilibili"')
    expect(html).toContain('yt-widget-video')
  })

  it('renders thumbnail fallback inside VideoHole when thumbnailSrc is provided', () => {
    const html = renderToStaticMarkup(
      <VideoWidgetFrame
        app="douyin"
        ariaLabel="Douyin"
        className="dy-widget"
        thumbnailSrc="https://example.com/poster.jpg"
        playing={false}
        header={<div>Clip</div>}
        prevLabel="Prev"
        playPauseLabel="Play"
        nextLabel="Next"
        fullScreenLabel="Full"
        onPrev={vi.fn()}
        onPlayPause={vi.fn()}
        onNext={vi.fn()}
        onFullScreen={vi.fn()}
      />,
    )
    expect(html).toContain('widget now-playing yt-widget dy-widget')
    expect(html).toContain('https://example.com/poster.jpg')
  })
})
