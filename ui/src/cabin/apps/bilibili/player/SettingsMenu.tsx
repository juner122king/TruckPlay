import { setAutoPlayNext, setQuality, setRate, toggleCrop, useBilibili } from '../bilibili'
import { AutoPlayGlyph, CheckGlyph, CropFillGlyph } from '../glyphs'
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
  const crop = useBilibili((s) => s.crop)
  const audioOnly = useBilibili((s) => s.audioOnly)
  const qualities =
    hostQualities && hostQualities.length > 0 ? hostQualities : isLive ? DEFAULT_LIVE_QUALITIES : DEFAULT_VOD_QUALITIES
  const rates = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0]

  return (
    <div
      className={`bili-menu${isLive ? ' live' : ''}`}
      role="menu"
      aria-label={isLive ? '直播画质与画面设置' : '画质与播放设置'}
    >
      <div className="bili-menu-section">
        <div className="bili-menu-title-row">
          <span className="bili-menu-title">{isLive ? '直播画质' : '播放画质'}</span>
          {audioOnly && <span className="bili-menu-hint">纯音频中，切回画面生效</span>}
        </div>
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
      )}

      <div className="bili-menu-section">
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={crop}
          className={`bili-menu-toggle${crop ? ' on' : ''}`}
          onClick={() => toggleCrop()}
        >
          <span className="bili-menu-toggle-label">
            <CropFillGlyph />
            <span>画面铺满裁剪</span>
          </span>
          <span className="bili-toggle-pill">{crop ? '铺满' : '完整'}</span>
        </button>

        {!isLive && (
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
        )}
      </div>
    </div>
  )
}
