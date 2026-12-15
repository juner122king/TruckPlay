import { useState } from 'react'
import { formatClock, seek, seekBy } from '../bilibili'
import { useBilibiliPosition } from './helpers'

const SKIP_SECONDS = 10

export function ProgressBar({ active = true, onTouch }: { active?: boolean; onTouch: () => void }) {
  const { time, duration } = useBilibiliPosition(active, 100)
  const [draggingPos, setDraggingPos] = useState<number | null>(null)
  const shownPos = draggingPos ?? time
  const safeDuration = duration || 1
  const ratio = Math.min(1, Math.max(0, shownPos / safeDuration))
  const pct = ratio * 100

  const calcSeconds = (bar: HTMLElement, clientX: number) => {
    const rect = bar.getBoundingClientRect()
    const r = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(rect.width, 1)))
    return r * safeDuration
  }

  return (
    <div
      className={`bili-bar${draggingPos !== null ? ' dragging' : ''}`}
      role="slider"
      tabIndex={0}
      data-own-drag=""
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(shownPos)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          onTouch()
          seekBy(SKIP_SECONDS)
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault()
          onTouch()
          seekBy(-SKIP_SECONDS)
        }
      }}
      onPointerDown={(e) => {
        const bar = e.currentTarget
        onTouch()
        let latest = calcSeconds(bar, e.clientX)
        setDraggingPos(latest)
        const onMove = (move: PointerEvent) => {
          latest = calcSeconds(bar, move.clientX)
          setDraggingPos(latest)
          onTouch()
        }
        const onEnd = () => {
          setDraggingPos(null)
          seek(latest)
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onEnd)
          window.removeEventListener('pointercancel', onEnd)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onEnd)
        window.addEventListener('pointercancel', onEnd)
      }}
    >
      <span
        className="bili-bar-played"
        style={{ width: '100%', transformOrigin: 'left center', transform: `scaleX(${ratio})` }}
      />
      <span className="bili-bar-dot" style={{ left: `${pct}%` }} />
    </div>
  )
}

export function TimeDisplay({ active }: { active: boolean }) {
  const { time, duration } = useBilibiliPosition(active, 1000)
  return (
    <span>
      {formatClock(time)} / {formatClock(duration)}
    </span>
  )
}
