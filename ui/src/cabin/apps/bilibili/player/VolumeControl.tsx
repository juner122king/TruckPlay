import { sendVolume, toggleMute, useBilibili } from '../bilibili'
import { VolumeGlyph } from '../glyphs'

export function VolumeControl({ onTouch }: { onTouch: () => void }) {
  const volume = useBilibili((s) => s.volume)
  const muted = useBilibili((s) => s.muted)
  const shown = muted ? 0 : volume

  const at = (slider: HTMLElement, x: number) => {
    const box = slider.getBoundingClientRect()
    return Math.min(1, Math.max(0, (x - box.left) / Math.max(box.width, 1))) * 100
  }

  return (
    <div className="bili-glass bili-pill bili-volume">
      <button
        type="button"
        aria-label={shown === 0 ? '取消静音' : '静音'}
        onClick={() => {
          onTouch()
          toggleMute()
        }}
      >
        <VolumeGlyph muted={shown === 0} />
      </button>
      <span
        className="bili-volume-slider"
        role="slider"
        tabIndex={0}
        data-own-drag=""
        aria-label="音量调节"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={shown}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault()
            onTouch()
            sendVolume(shown + 5)
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault()
            onTouch()
            sendVolume(shown - 5)
          }
        }}
        onPointerDown={(event) => {
          const slider = event.currentTarget
          onTouch()
          sendVolume(at(slider, event.clientX))
          const drag = (move: PointerEvent) => {
            sendVolume(Math.round(at(slider, move.clientX)))
            onTouch()
          }
          const release = () => {
            window.removeEventListener('pointermove', drag)
            window.removeEventListener('pointerup', release)
            window.removeEventListener('pointercancel', release)
          }
          window.addEventListener('pointermove', drag)
          window.addEventListener('pointerup', release)
          window.addEventListener('pointercancel', release)
        }}
      >
        <span className="bili-volume-level" style={{ width: `${shown}%` }} />
      </span>
    </div>
  )
}
