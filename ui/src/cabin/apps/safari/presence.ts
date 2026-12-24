import { useEffect, useState } from 'react'

/**
 * Something that animates in and out (a menu, a sheet, Safari's tab overview): `'in'` while it's open, `'out'` for
 * `ms` after it closes (its closing animation, still on screen), then `null` (gone).
 */
export function usePresence(open: boolean, ms: number): 'in' | 'out' | null {
  const [prevOpen, setPrevOpen] = useState(open)
  const [leaving, setLeaving] = useState(false)
  if (open !== prevOpen) {
    setPrevOpen(open)
    setLeaving(!open)
  }
  useEffect(() => {
    if (open || !leaving) return
    const timer = setTimeout(() => setLeaving(false), ms)
    return () => clearTimeout(timer)
  }, [open, leaving, ms])
  return open ? 'in' : leaving ? 'out' : null
}

/** The last value something showed while it had one, kept for its closing animation (a dialog's text as it goes). */
export function useLast<T>(value: T | null): T | null {
  const [last, setLast] = useState(value)
  if (value !== null && !Object.is(last, value)) {
    setLast(value)
  }
  return value ?? last
}
