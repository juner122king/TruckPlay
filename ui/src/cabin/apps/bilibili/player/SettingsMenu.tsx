import { setAutoPlayNext, setQuality, setRate, useBilibili } from '../bilibili'
import { AutoPlayGlyph, CheckGlyph } from '../glyphs'
import { DEFAULT_LIVE_QUALITIES, DEFAULT_VOD_QUALITIES } from './helpers'

export function SettingsMenu({
  currentQuality,
  currentRate,
  isLive,
  onClose,
}: {
  currentQuality: number
  currentRate: number
  isLive?: boolean
  onClose: () => void
}) {
  const hostQualities = useBilibili((s) => s.playback?.qualities)
  const autoPlayNext = useBilibili((s) => s.autoPlayNext)
  const qualities =
    hostQualities && hostQualities.length > 0 ? hostQualities : isLive ? DEFAULT_LIVE_QUALITIES : DEFAULT_VOD_QUALITIES
  const rates = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0]

  return (
    <div
      className={`bili-menu${isLive ? ' live' : ''}`}
      role="menu"
      aria-label={isLive ? '直播画质设置' : '画质与播放设置'}
    >
      <div className="bili-menu-section">
        <span className="bili-menu-title">{isLive ? '直播画质' : '播放画质'}</span>
        <div className="bili-menu-items">
          {qualities.map((item) => (
            <button
              key={item.quality}
              type="button"
              role="menuitemradio"
              aria-checked={currentQuality === item.quality}
              className={currentQuality === item.quality ? 'bili-menu-item on' : 'bili-menu-item'}
              onClick={() => {
                setQuality(item.quality, Boolean(isLive))
                onClose()
              }}
            >
              {currentQuality === item.quality && <CheckGlyph />}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {!isLive && (
        <>
          <div className="bili-menu-section">
            <span className="bili-menu-title">播放倍速</span>
            <div className="bili-menu-items grid">
              {rates.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentRate === r}
                  className={currentRate === r ? 'bili-menu-item on' : 'bili-menu-item'}
                  onClick={() => {
                    setRate(r)
                    onClose()
                  }}
                >
                  {currentRate === r && <CheckGlyph />}
                  <span>{r === 1.0 ? '正常' : `${r}x`}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="bili-menu-section">
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={autoPlayNext}
              className={`bili-menu-toggle${autoPlayNext ? ' on' : ''}`}
              onClick={() => setAutoPlayNext(!autoPlayNext)}
            >
              <span className="bili-menu-toggle-label">
                <AutoPlayGlyph />
                <span>自动连播下一集</span>
              </span>
              <span className="bili-toggle-pill">{autoPlayNext ? '开' : '关'}</span>
            </button>
          </div>
        </>
      )}
    </div>
  )
}
