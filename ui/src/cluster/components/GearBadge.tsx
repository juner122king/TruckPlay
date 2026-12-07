import { memo, useEffect, useRef, useState } from 'react'

interface Props {
  label: string
  shiftHint?: 'up' | 'down' | null
  visible?: boolean
}

export const GearBadge = memo(function GearBadge({ label, shiftHint = null, visible = true }: Props) {
  const prevLabelRef = useRef(label)
  const [popKey, setPopKey] = useState(0)

  useEffect(() => {
    if (prevLabelRef.current !== label) {
      prevLabelRef.current = label
      setPopKey((k) => k + 1)
    }
  }, [label])

  if (!visible && !shiftHint) return null

  return (
    <span className="cl-gear-wrap">
      {visible && (
        <span key={popKey} className={`cl-gear-chip ${popKey > 0 ? 'cl-gear-pop' : ''}`}>
          {label}
        </span>
      )}
      {shiftHint && (
        <span
          className={`cl-shift-hint cl-shift-${shiftHint}`}
          aria-label={shiftHint === 'up' ? 'Shift up' : 'Shift down'}
        >
          {shiftHint === 'up' ? '▲' : '▼'}
        </span>
      )}
    </span>
  )
})
