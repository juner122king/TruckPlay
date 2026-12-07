import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

export interface PointerReorderState<T extends string> {
  draggingId: T | null
  targetIndex: number | null
  offsetY: number
  /** Visual Y displacement (in CSS px) for non-dragged rows to glide smoothly out of the way during drag. */
  displacementFor: (id: T) => number
  /** Captures current visual Y positions before an external order/visibility change so rows animate via FLIP. */
  capturePositions: (priorityId?: T) => void
  registerRow: (id: T) => (element: HTMLElement | null) => void
  handleProps: (id: T) => {
    'data-own-drag': true
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
  }
}

interface ActiveDrag<T extends string> {
  id: T
  pointerId: number
  startClientY: number
  lastClientY: number
  startIndex: number
  targetIndex: number
  scaleY: number
  tops: number[]
  midpoints: number[]
  startCenterY: number
  scroller: HTMLElement | null
  startScrollTop: number
  rafId: number
}

interface PendingFlip<T extends string> {
  tops: Map<T, number>
  scaleY: number
  priorityId?: T
}

interface DragSnapshot {
  startIndex: number
  scaleY: number
  tops: number[]
}

const FLIP_DURATION_MS = 260
const AUTO_SCROLL_TOP_INSET = 96
const AUTO_SCROLL_BOTTOM_INSET = 64
const AUTO_SCROLL_MAX_STEP = 10

/**
 * Vertical pointer drag-to-reorder + FLIP transition hook for cabin lists.
 * - During drag: non-dragged rows dynamically displace to their target slots (including across page dividers).
 * - On drop or button step (`↑`/`↓`): rows smoothly glide to their final positions via FLIP.
 * - Near scroll edges: automatically scrolls the enclosing `.settings-scroll` container while keeping the row locked to the pointer.
 */
export function usePointerReorder<T extends string>(
  items: readonly T[],
  onCommit: (id: T, targetIndex: number) => void,
  scrollSelector = '.settings-scroll',
): PointerReorderState<T> {
  const rowElements = useRef(new Map<T, HTMLElement>())
  const drag = useRef<ActiveDrag<T> | null>(null)
  const pendingFlip = useRef<PendingFlip<T> | null>(null)
  const flipCleanupTimers = useRef(new Map<T, number>())
  const [draggingId, setDraggingId] = useState<T | null>(null)
  const [targetIndex, setTargetIndex] = useState<number | null>(null)
  const [offsetY, setOffsetY] = useState(0)
  const [dragSnapshot, setDragSnapshot] = useState<DragSnapshot | null>(null)

  const itemsKey = items.join('\n')

  const cancelFlipStyles = useCallback(() => {
    for (const timer of flipCleanupTimers.current.values()) clearTimeout(timer)
    flipCleanupTimers.current.clear()
    for (const el of rowElements.current.values()) {
      el.style.transition = ''
      el.style.transform = ''
      el.style.zIndex = ''
    }
  }, [])

  const measureScaleY = useCallback((): number => {
    for (const item of items) {
      const el = rowElements.current.get(item)
      if (el && el.offsetHeight > 0) {
        const ratio = el.getBoundingClientRect().height / el.offsetHeight
        if (ratio > 0) return ratio
      }
    }
    return 1
  }, [items])

  const capturePositions = useCallback(
    (priorityId?: T) => {
      // Measure current live visual positions BEFORE clearing in-flight transition styles so rapid clicks glide seamlessly.
      const tops = new Map<T, number>()
      for (const item of items) {
        const el = rowElements.current.get(item)
        if (el) tops.set(item, el.getBoundingClientRect().top)
      }
      const scaleY = measureScaleY()
      cancelFlipStyles()
      pendingFlip.current = { tops, scaleY, priorityId }
    },
    [cancelFlipStyles, items, measureScaleY],
  )

  // FLIP animation when item order/visibility changes or a drag settles.
  useLayoutEffect(() => {
    if (draggingId !== null) return
    const flip = pendingFlip.current
    if (!flip) return
    pendingFlip.current = null

    const newTops = new Map<T, number>()
    for (const item of items) {
      const el = rowElements.current.get(item)
      if (el) newTops.set(item, el.getBoundingClientRect().top)
    }

    const animated: { item: T; el: HTMLElement }[] = []
    for (const item of items) {
      const el = rowElements.current.get(item)
      const prevTop = flip.tops.get(item)
      const newTop = newTops.get(item)
      if (!el || prevTop === undefined || newTop === undefined) continue
      const deltaY = (prevTop - newTop) / flip.scaleY
      if (Math.abs(deltaY) < 0.75) continue
      el.style.transition = 'none'
      el.style.transform = `translateY(${deltaY}px)`
      if (item === flip.priorityId) el.style.zIndex = '5'
      animated.push({ item, el })
    }

    if (animated.length === 0) return

    // Force layout so the initial inverted transform commits before transitioning back to rest.
    void animated[0].el.offsetHeight

    for (const { item, el } of animated) {
      el.style.transition = `transform ${FLIP_DURATION_MS}ms var(--motion-ease)`
      el.style.transform = 'translateY(0px)'
      const clear = () => {
        el.style.transition = ''
        el.style.transform = ''
        el.style.zIndex = ''
        flipCleanupTimers.current.delete(item)
      }
      const timer = window.setTimeout(clear, FLIP_DURATION_MS + 40)
      flipCleanupTimers.current.set(item, timer)
    }
  }, [itemsKey, draggingId, items])

  useEffect(() => () => cancelFlipStyles(), [cancelFlipStyles])

  const registerRow = useCallback(
    (id: T) => (element: HTMLElement | null) => {
      if (element) rowElements.current.set(id, element)
      else rowElements.current.delete(id)
    },
    [],
  )

  const syncDragPosition = useCallback((current: ActiveDrag<T>) => {
    const scrollDelta = current.scroller ? current.scroller.scrollTop - current.startScrollTop : 0
    const deltaViewportY = current.lastClientY - current.startClientY + scrollDelta
    setOffsetY(deltaViewportY / current.scaleY)

    const draggedCenterY = current.startCenterY + deltaViewportY
    let nextTarget = current.startIndex
    for (let i = 0; i < current.midpoints.length; i++) {
      if (i < current.startIndex && draggedCenterY < current.midpoints[i]) {
        nextTarget = i
        break
      }
      if (i > current.startIndex && draggedCenterY > current.midpoints[i]) {
        nextTarget = i
      }
    }
    current.targetIndex = nextTarget
    setTargetIndex(nextTarget)
  }, [])

  const startAutoScrollLoop = useCallback(
    (current: ActiveDrag<T>) => {
      if (!current.scroller) return
      const tick = () => {
        const active = drag.current
        if (!active || active !== current || !active.scroller) return
        const box = active.scroller.getBoundingClientRect()
        const topEdge = box.top + AUTO_SCROLL_TOP_INSET
        const bottomEdge = box.bottom - AUTO_SCROLL_BOTTOM_INSET
        let step = 0
        if (active.lastClientY < topEdge) {
          const ratio = Math.min(1, (topEdge - active.lastClientY) / AUTO_SCROLL_TOP_INSET)
          step = -Math.ceil(ratio * AUTO_SCROLL_MAX_STEP)
        } else if (active.lastClientY > bottomEdge) {
          const ratio = Math.min(1, (active.lastClientY - bottomEdge) / AUTO_SCROLL_BOTTOM_INSET)
          step = Math.ceil(ratio * AUTO_SCROLL_MAX_STEP)
        }
        if (step !== 0) {
          const before = active.scroller.scrollTop
          active.scroller.scrollTop = before + step
          if (active.scroller.scrollTop !== before) {
            syncDragPosition(active)
          }
        }
        active.rafId = requestAnimationFrame(tick)
      }
      current.rafId = requestAnimationFrame(tick)
    },
    [syncDragPosition],
  )

  const clearDrag = useCallback(() => {
    if (drag.current?.rafId) cancelAnimationFrame(drag.current.rafId)
    drag.current = null
    setDraggingId(null)
    setTargetIndex(null)
    setOffsetY(0)
    setDragSnapshot(null)
  }, [])

  const finishDrag = useCallback(
    (commit: boolean) => {
      const current = drag.current
      if (!current) return
      const finalTarget = commit ? current.targetIndex : current.startIndex
      // Capture current visual positions (including active drag + displaced rows) for smooth FLIP settle.
      capturePositions(current.id)
      clearDrag()
      if (commit && finalTarget !== current.startIndex) {
        onCommit(current.id, finalTarget)
      }
    },
    [capturePositions, clearDrag, onCommit],
  )

  const displacementFor = useCallback(
    (id: T): number => {
      if (!dragSnapshot || draggingId === null || targetIndex === null || id === draggingId) return 0
      const index = items.indexOf(id)
      if (index === -1) return 0
      const from = dragSnapshot.startIndex
      const to = targetIndex
      if (to > from && index > from && index <= to) {
        return (dragSnapshot.tops[index - 1] - dragSnapshot.tops[index]) / dragSnapshot.scaleY
      }
      if (to < from && index >= to && index < from) {
        return (dragSnapshot.tops[index + 1] - dragSnapshot.tops[index]) / dragSnapshot.scaleY
      }
      return 0
    },
    [dragSnapshot, draggingId, items, targetIndex],
  )

  const handleProps = useCallback(
    (id: T) => ({
      'data-own-drag': true as const,
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || items.length < 2) return
        const startIndex = items.indexOf(id)
        if (startIndex === -1) return
        const rowEl = rowElements.current.get(id)
        if (!rowEl) return

        cancelFlipStyles()
        const rowRect = rowEl.getBoundingClientRect()
        const scaleY = rowEl.offsetHeight > 0 ? rowRect.height / rowEl.offsetHeight : 1
        const tops: number[] = []
        const midpoints: number[] = []
        for (const item of items) {
          const r = rowElements.current.get(item)?.getBoundingClientRect()
          tops.push(r?.top ?? 0)
          midpoints.push(r ? r.top + r.height / 2 : 0)
        }
        const scroller = (scrollSelector ? rowEl.closest(scrollSelector) : null) as HTMLElement | null

        event.stopPropagation()
        event.currentTarget.setPointerCapture(event.pointerId)
        const nextDrag: ActiveDrag<T> = {
          id,
          pointerId: event.pointerId,
          startClientY: event.clientY,
          lastClientY: event.clientY,
          startIndex,
          targetIndex: startIndex,
          scaleY: scaleY > 0 ? scaleY : 1,
          tops,
          midpoints,
          startCenterY: midpoints[startIndex] ?? rowRect.top + rowRect.height / 2,
          scroller,
          startScrollTop: scroller?.scrollTop ?? 0,
          rafId: 0,
        }
        drag.current = nextDrag
        setDragSnapshot({ startIndex, scaleY: nextDrag.scaleY, tops })
        setDraggingId(id)
        setTargetIndex(startIndex)
        setOffsetY(0)
        startAutoScrollLoop(nextDrag)
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        const current = drag.current
        if (!current || current.id !== id || current.pointerId !== event.pointerId) return
        if ((event.buttons & 1) === 0) {
          finishDrag(true)
          return
        }
        current.lastClientY = event.clientY
        syncDragPosition(current)
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        const current = drag.current
        if (!current || current.id !== id || current.pointerId !== event.pointerId) return
        finishDrag(true)
      },
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
        const current = drag.current
        if (!current || current.id !== id || current.pointerId !== event.pointerId) return
        finishDrag(false)
      },
      onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => {
        const current = drag.current
        if (!current || current.id !== id || current.pointerId !== event.pointerId) return
        finishDrag(true)
      },
    }),
    [cancelFlipStyles, finishDrag, items, scrollSelector, startAutoScrollLoop, syncDragPosition],
  )

  return { draggingId, targetIndex, offsetY, displacementFor, capturePositions, registerRow, handleProps }
}
