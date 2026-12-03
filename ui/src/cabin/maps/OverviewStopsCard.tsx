import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { formatTripDistance, formatTripTime } from '../../shared/format'
import type { RouteAnswer } from '../../shared/host'
import { useLive } from '../state/store'
import { type Strings, useText } from '../state/text'
import {
  clearOverviewRoutePreview,
  holdLiveOverview,
  reframeLiveOverview,
  setOverviewRoutePreview,
  touchLiveOverview,
} from './liveMap'
import { useMapScale } from './mapData'
import type { Point } from './route'
import { previewRouteStops, setRouteStops } from './routeChange'
import {
  computeDragShift,
  deleteOverviewStop,
  editableUidsOf,
  type OverviewStopsSnapshot,
  reorderOverviewStops,
  sameStopOrder,
  useOverviewStops,
} from './routeTargets'

const EMPTY_UIDS: readonly string[] = []

/** Auto-scroll speed cap (px/s) while pointer-dragging near the list's top or bottom edge. */
const MAX_AUTO_SCROLL_PX_PER_SEC = 420
/** Fallback timeout (ms) to release post-confirm optimistic state if the game answers 'done' without changing routeId. */
const OPTIMISTIC_FALLBACK_MS = 4000
/** Spring-out easing used by WAAPI FLIP landing & sibling glides. */
const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
const FLIP_SETTLE_MS = 240
const FLIP_SIBLING_MS = 230
const FLIP_ENTER_MS = 200

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)

export interface DropMarkerGeometry {
  /** Vertical offset (px) inside `.overview-stops-list`'s scroll coordinate space. */
  y: number
}

export interface SlotGhostGeometry {
  /** Vertical offset (px) of the opened target slot inside `.overview-stops-list`'s scroll coordinate space. */
  y: number
  /** Height (px) of the dragged item so the slot outline matches it cleanly. */
  height: number
}

export interface OverviewStopsCardViewProps {
  snapshot: OverviewStopsSnapshot
  text: Strings
  busy: boolean
  draggingIndex: number | null
  dragOffsetY: number
  /** Current live drop target index during pointer drag (drives pure-CSS sibling parting). */
  previewIndex?: number | null
  /** Row stride (dragged row height + list gap, px) for live sibling parting. */
  dragShiftStep?: number
  /** Single open target slot indicator while dragging. */
  slotGhost?: SlotGhostGeometry | null
  /** @deprecated Legacy drop marker retained as optional prop for test compatibility. */
  dropMarker?: DropMarkerGeometry | null
  keyboardGrabbedIndex: number | null
  statusAnnouncement: string
  /** True when the user has staged local stop edits waiting for explicit confirmation. */
  hasPendingChanges?: boolean
  /** True when confirming the current draft will end the free-roam route (0 remaining stops). */
  pendingEndsRoute?: boolean
  /** Optional formatted preview summary (distance + duration) from the offline road-graph planner. */
  previewSummary?: string | null
  /** Keys of rows whose position differs from the live committed route. */
  modifiedKeys?: ReadonlySet<string>
  cardRef?: RefObject<HTMLElement | null>
  listRef?: RefObject<HTMLOListElement | null>
  setItemRef?: (key: string, element: HTMLLIElement | null) => void
  setHandleRef?: (key: string, element: HTMLButtonElement | null) => void
  onAddStop?: () => void
  onDelete?: (index: number) => void
  onConfirm?: () => void
  onDiscard?: () => void
  onHandlePointerDown?: (index: number, event: ReactPointerEvent<HTMLButtonElement>) => void
  onHandleKeyDown?: (index: number, event: ReactKeyboardEvent<HTMLButtonElement>) => void
  onHandleBlur?: (index: number) => void
  onInteract?: () => void
}

/**
 * Pure presentation of the Route Overview waypoint list card:
 * - Shows intermediate stops (emerald numbered pins) + trailing destination (red flag).
 * - On an active freight job (`snapshot.onJob`), the destination is locked at the bottom with no drag handle
 *   and no delete button; intermediate stops can be drag-reordered among themselves and deleted.
 * - Off a job (`!snapshot.onJob`), every item including the final destination has a drag handle and delete
 *   button; moving any item to the end promotes it to the new destination.
 * - All edits stage locally with live sibling parting + FLIP settling until the user clicks Confirm.
 */
export function OverviewStopsCardView({
  snapshot,
  text,
  busy,
  draggingIndex,
  dragOffsetY,
  previewIndex = null,
  dragShiftStep = 0,
  slotGhost = null,
  keyboardGrabbedIndex,
  statusAnnouncement,
  hasPendingChanges = false,
  pendingEndsRoute = false,
  previewSummary = null,
  modifiedKeys,
  cardRef,
  listRef,
  setItemRef,
  setHandleRef,
  onAddStop,
  onDelete,
  onConfirm,
  onDiscard,
  onHandlePointerDown,
  onHandleKeyDown,
  onHandleBlur,
  onInteract,
}: OverviewStopsCardViewProps) {
  const { items, onJob, movableCount, intermediateCount } = snapshot
  const words = text.destinations.overviewStops
  const canReorderAny = movableCount >= 2
  const isDragging = draggingIndex !== null

  const slotGhostStyle: CSSProperties | undefined = slotGhost
    ? ({
        '--slot-y': `${slotGhost.y}px`,
        '--slot-h': `${slotGhost.height}px`,
      } as CSSProperties)
    : undefined

  return (
    <aside
      ref={cardRef}
      className={`overview-stops-card glass${busy ? ' is-busy' : ''}${isDragging ? ' is-dragging' : ''}${hasPendingChanges ? ' has-pending' : ''}`}
      aria-label={words.title}
      onPointerDown={onInteract}
      onWheel={onInteract}
      onClick={onInteract}
    >
      <header className="overview-stops-head">
        <div className="overview-stops-title-group">
          <h2 className="overview-stops-title">{words.title}</h2>
          {hasPendingChanges ? (
            <span className="overview-stops-pending-badge">{words.pendingBadge}</span>
          ) : (
            intermediateCount > 0 && (
              <span className="overview-stops-count">{text.destinations.stopsCount(intermediateCount)}</span>
            )
          )}
        </div>
        {onAddStop && (
          <button type="button" className="overview-stops-add" disabled={busy} onClick={onAddStop}>
            <PlusGlyph />
            <span>{words.add}</span>
          </button>
        )}
      </header>

      {items.length > 0 ? (
        <ol ref={listRef} className="overview-stops-list">
          {slotGhost && <li className="overview-stops-slot-ghost" style={slotGhostStyle} aria-hidden="true" />}
          {items.map((item, index) => {
            const isDragged = draggingIndex === index
            const isKeyboardGrabbed = keyboardGrabbedIndex === index
            const isModified = hasPendingChanges && (modifiedKeys?.has(item.key) ?? false)
            const handleDisabled = busy || !item.editable || !canReorderAny
            const deleteDisabled = busy || !item.editable
            const shiftY =
              isDragging && previewIndex !== null
                ? computeDragShift(index, draggingIndex, previewIndex, dragShiftStep)
                : 0
            let rowStyle: CSSProperties | undefined
            if (isDragged && dragOffsetY !== 0) {
              rowStyle = { translate: `0 ${dragOffsetY}px` }
            } else if (!isDragged && shiftY !== 0) {
              rowStyle = { '--drag-shift': `${shiftY}px` } as CSSProperties
            }
            const meta = [item.subtitle, item.distance].filter(Boolean).join(' · ')

            return (
              <li
                key={item.key}
                ref={(el) => setItemRef?.(item.key, el)}
                className={`overview-stop-row${item.isDestination ? ' is-destination' : ''}${item.locked ? ' is-locked' : ''}${isDragged ? ' is-lifted' : ''}${isKeyboardGrabbed ? ' is-grabbed' : ''}${isModified ? ' is-modified' : ''}`}
                style={rowStyle}
              >
                {item.locked ? (
                  <span className="overview-stop-handle-spacer" aria-hidden="true" />
                ) : (
                  <button
                    ref={(el) => setHandleRef?.(item.key, el)}
                    type="button"
                    className="overview-stop-handle"
                    data-own-drag=""
                    disabled={handleDisabled}
                    aria-label={words.reorderHandle(item.title)}
                    aria-pressed={isKeyboardGrabbed}
                    onPointerDown={(event) => onHandlePointerDown?.(index, event)}
                    onKeyDown={(event) => onHandleKeyDown?.(index, event)}
                    onBlur={() => onHandleBlur?.(index)}
                  >
                    <GripGlyph />
                  </button>
                )}

                <span
                  className={`overview-stop-marker${item.isDestination ? ' destination' : ' waypoint'}`}
                  aria-hidden="true"
                >
                  {item.isDestination ? <FlagGlyph /> : item.stopNumber}
                </span>

                <div className="overview-stop-body">
                  <div className="overview-stop-name">{item.title}</div>
                  {meta && <div className="overview-stop-meta">{meta}</div>}
                </div>

                {item.locked ? (
                  <span
                    className="overview-stop-lock"
                    role="img"
                    aria-label={words.jobLockedBadge}
                    title={words.jobLockedBadge}
                  >
                    <LockGlyph />
                  </span>
                ) : (
                  <button
                    type="button"
                    className="overview-stop-delete"
                    disabled={deleteDisabled}
                    aria-label={words.removeStop(item.title)}
                    onClick={() => onDelete?.(index)}
                  >
                    <RemoveGlyph />
                  </button>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        hasPendingChanges && <p className="overview-stops-empty-draft">{words.pendingEndHint}</p>
      )}

      {!hasPendingChanges && intermediateCount === 0 && (
        <p className="overview-stops-hint">{onJob ? words.jobLockedBadge : words.emptyStops}</p>
      )}

      <div
        className={`overview-stops-confirm-slot${hasPendingChanges ? ' is-open' : ''}`}
        aria-hidden={!hasPendingChanges}
        inert={!hasPendingChanges}
      >
        <div className="overview-stops-confirm-clip">
          <footer className="overview-stops-confirm-bar">
            {items.length > 0 && (
              <p className={`overview-stops-confirm-note${previewSummary ? ' is-preview' : ''}`}>
                {pendingEndsRoute ? words.pendingEndHint : (previewSummary ?? words.pendingHint)}
              </p>
            )}
            <div className="overview-stops-actions">
              <button
                type="button"
                className="overview-stops-btn overview-stops-cancel"
                disabled={busy}
                onClick={onDiscard}
              >
                {words.cancelChanges}
              </button>
              <button
                type="button"
                className={`overview-stops-btn overview-stops-confirm${pendingEndsRoute ? ' is-danger' : ''}`}
                disabled={busy}
                onClick={onConfirm}
              >
                {busy ? words.applying : pendingEndsRoute ? words.confirmEndRoute : words.confirmChanges}
              </button>
            </div>
          </footer>
        </div>
      </div>

      <p className="visually-hidden" role="status" aria-live="polite">
        {statusAnnouncement}
      </p>
    </aside>
  )
}

interface ActiveDrag {
  pointerId: number
  handle: HTMLButtonElement
  itemKey: string
  fromIndex: number
  itemTitle: string
  movableCount: number
  startClientY: number
  startScrollTop: number
  lastClientY: number
  targetIndex: number
  draggedHeight: number
  shiftStep: number
  rowTops: number[]
  rowHeights: number[]
  rafId: number
  lastFrameTime: number
}

interface KeyboardGrab {
  startUids: readonly string[]
  currentIndex: number
  itemKey: string
  itemTitle: string
}

/** Ratio between rendered viewport pixels and local CSS pixels (accounts for `--ui-scale` and `--nav-ui-scale`). */
function effectiveScale(el: HTMLElement | null): number {
  if (!el || el.offsetHeight <= 0) return 1
  const ratio = el.getBoundingClientRect().height / el.offsetHeight
  return Number.isFinite(ratio) && ratio > 0.1 ? ratio : 1
}

interface PendingFlip {
  rects: Map<string, DOMRect>
  settledKey: string | null
  settledFromLifted: boolean
  scrollKey: string | null
  animateRestored: boolean
}

function slotGhostFor(drag: ActiveDrag, targetIndex: number): SlotGhostGeometry | null {
  if (targetIndex === drag.fromIndex) return null
  const targetTop = drag.rowTops[targetIndex]
  const targetHeight = drag.rowHeights[targetIndex]
  if (targetTop === undefined || targetHeight === undefined) return null
  const y = targetIndex < drag.fromIndex ? targetTop : targetTop + targetHeight - drag.draggedHeight
  return { y, height: drag.draggedHeight }
}

/**
 * Interactive Route Overview waypoint list card:
 * - Connects to `useOverviewStops` and stages pointer/keyboard reorder and delete edits into a local draft.
 * - Keeps the live map route line completely unchanged until the user clicks Confirm (`确认路线`).
 * - Uses direct DOM translate + pure-CSS sibling parting during drag and Web Animations API FLIP on every
 *   drop, cancel, keyboard move, delete, and discard so rows glide smoothly without flashing the map canvas.
 */
export function OverviewStopsCard({
  onAddStop,
  onNotify,
}: {
  onAddStop: () => void
  onNotify?: (message: string) => void
}) {
  const text = useText()
  const scale = useMapScale()
  const [draft, setDraft] = useState<{ routeId: number; uids: readonly string[] } | null>(null)
  const [committed, setCommitted] = useState<{ routeId: number; uids: readonly string[] } | null>(null)
  const [previewEstimate, setPreviewEstimate] = useState<{ key: string; summary: string } | null>(null)
  const activeOverride = draft ?? committed
  const snapshot = useOverviewStops(activeOverride)

  const [busy, setBusy] = useState(false)
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [dragShiftStep, setDragShiftStep] = useState(0)
  const [slotGhost, setSlotGhost] = useState<SlotGhostGeometry | null>(null)
  const [keyboardGrab, setKeyboardGrab] = useState<KeyboardGrab | null>(null)
  const [statusAnnouncement, setStatusAnnouncement] = useState('')
  const [flipSeq, setFlipSeq] = useState(0)

  const cardRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const itemRefs = useRef<Map<string, HTMLLIElement>>(new Map())
  const handleRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const activeDragRef = useRef<ActiveDrag | null>(null)
  const pendingFlipRef = useRef<PendingFlip | null>(null)
  const ignoringBlurRef = useRef(false)
  const snapshotRef = useRef(snapshot)
  const textRef = useRef(text)

  useLayoutEffect(() => {
    snapshotRef.current = snapshot
    textRef.current = text
  })

  // Discard stale draft or post-confirm override once the game's route changes externally or replans.
  if (draft && snapshot.routeId !== draft.routeId) {
    setDraft(null)
  }
  if (committed && snapshot.routeId !== committed.routeId) {
    setCommitted(null)
  }

  useEffect(() => {
    if (!committed) return
    const timer = setTimeout(() => setCommitted(null), OPTIMISTIC_FALLBACK_MS)
    return () => clearTimeout(timer)
  }, [committed])

  const baseUids = snapshot.baseEditableUids ?? EMPTY_UIDS
  const hasPendingChanges = draft !== null && draft.routeId === snapshot.routeId && !sameStopOrder(draft.uids, baseUids)
  const pendingEndsRoute = hasPendingChanges && !snapshot.onJob && snapshot.items.length === 0
  const previewActive = hasPendingChanges || (committed !== null && committed.routeId === snapshot.routeId)
  const previewKey = previewActive
    ? `${snapshot.routeId ?? ''}:${snapshot.items.map((item) => item.key).join('|')}`
    : null
  const previewSummary = previewKey && previewEstimate?.key === previewKey ? previewEstimate.summary : null

  // Sync overview map preview route & markers whenever draft/committed waypoints differ from the live route.
  useEffect(() => {
    if (!previewKey) {
      clearOverviewRoutePreview()
      return
    }
    const items = snapshotRef.current.items
    const stops: Point[] = items.slice(0, Math.max(0, items.length - 1)).map((item) => item.position)
    const destination: Point | null = items.length > 0 ? items[items.length - 1].position : null
    const truck = useLive.getState().telemetry
    const fallbackLine: Point[] =
      items.length > 0
        ? [...(truck ? ([[truck.x, truck.z]] as Point[]) : []), ...items.map((item) => item.position as Point)]
        : []

    setOverviewRoutePreview({
      line: fallbackLine,
      dashed: true,
      stops,
      destination,
    })

    if (items.length === 0) return

    let cancelled = false
    const uids = items.map((item) => item.uid)
    const positions = items.map((item) => item.position)
    void previewRouteStops(uids, positions).then((result) => {
      if (cancelled || result.line.length < 2) return
      setOverviewRoutePreview({
        line: result.line,
        dashed: false,
        stops,
        destination,
      })
      if (result.length > 0) {
        const live = useLive.getState()
        const words = textRef.current
        const dist = formatTripDistance(result.gameLength ?? result.length * scale, words.decimal, live.mph)
        const time = formatTripTime(Math.max(1, (result.gameSeconds ?? result.seconds * scale) / 60), words)
        setPreviewEstimate({ key: previewKey, summary: words.destinations.overviewStops.previewSummary(dist, time) })
      }
    })

    return () => {
      cancelled = true
    }
  }, [previewKey, scale])

  // Ensure any overview route preview is cleared when leaving Overview or unmounting.
  useEffect(() => () => clearOverviewRoutePreview(), [])

  const modifiedKeys = useMemo(() => {
    const changed = new Set<string>()
    if (!hasPendingChanges) return changed
    for (let i = 0; i < snapshot.items.length; i++) {
      const item = snapshot.items[i]
      if (item.locked) continue
      if (baseUids[i] !== item.uid) changed.add(item.key)
    }
    return changed
  }, [hasPendingChanges, snapshot.items, baseUids])

  // Keep timed route overview paused while dragging, keyboard-grabbing, reviewing edits, or committing.
  const shouldHoldOverview = draggingIndex !== null || keyboardGrab !== null || hasPendingChanges || busy
  useEffect(() => {
    holdLiveOverview(shouldHoldOverview)
    return () => holdLiveOverview(false)
  }, [shouldHoldOverview])

  // Reframe the overview map to clear the card's rendered width on mount and resize.
  useLayoutEffect(() => {
    reframeLiveOverview()
    const card = cardRef.current
    if (!card || typeof ResizeObserver === 'undefined') return
    let lastWidth = Math.round(card.getBoundingClientRect().width)
    const ro = new ResizeObserver(() => {
      const nextWidth = Math.round(card.getBoundingClientRect().width)
      if (Math.abs(nextWidth - lastWidth) >= 2) {
        lastWidth = nextWidth
        reframeLiveOverview()
      }
    })
    ro.observe(card)
    return () => ro.disconnect()
  }, [])

  // Reveal whole item when keyboard focus enters a handle via Tab.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (!target.matches(':focus-visible')) return
      const row = target.closest<HTMLLIElement>('.overview-stop-row')
      if (!row || row.getAnimations?.().some((anim) => anim.playState === 'running')) return
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    list.addEventListener('focusin', onFocusIn)
    return () => list.removeEventListener('focusin', onFocusIn)
  }, [])

  const announce = useCallback((message: string) => {
    setStatusAnnouncement('')
    requestAnimationFrame(() => setStatusAnnouncement(message))
  }, [])

  const captureRowRects = useCallback((): Map<string, DOMRect> => {
    const rects = new Map<string, DOMRect>()
    for (const [key, el] of itemRefs.current) {
      if (!el.isConnected) continue
      rects.set(key, el.getBoundingClientRect())
    }
    return rects
  }, [])

  const finishRowAnimations = useCallback(() => {
    for (const el of itemRefs.current.values()) {
      if (!el.isConnected) continue
      el.classList.remove('is-settling')
      el.getAnimations?.().forEach((anim) => anim.finish())
    }
  }, [])

  const scheduleFlip = useCallback(
    (
      rects: Map<string, DOMRect>,
      options?: {
        settledKey?: string | null
        settledFromLifted?: boolean
        scrollKey?: string | null
        animateRestored?: boolean
      },
    ) => {
      if (prefersReducedMotion()) return
      pendingFlipRef.current = {
        rects,
        settledKey: options?.settledKey ?? null,
        settledFromLifted: options?.settledFromLifted ?? false,
        scrollKey: options?.scrollKey ?? null,
        animateRestored: options?.animateRestored ?? false,
      }
      setFlipSeq((seq) => seq + 1)
    },
    [],
  )

  // Execute WAAPI FLIP animations synchronously after React commits the updated row order.
  useLayoutEffect(() => {
    const flip = pendingFlipRef.current
    if (!flip) return
    pendingFlipRef.current = null
    if (prefersReducedMotion()) return

    if (flip.scrollKey) {
      itemRefs.current.get(flip.scrollKey)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }

    for (const [key, el] of itemRefs.current) {
      if (!el.isConnected || typeof el.animate !== 'function') continue
      el.getAnimations?.().forEach((anim) => anim.finish())
      const prev = flip.rects.get(key)
      if (!prev) {
        if (flip.animateRestored) {
          el.animate(
            [
              { opacity: 0, scale: '0.96', translate: '0 -6px' },
              { opacity: 1, scale: '1', translate: '0 0' },
            ],
            { duration: FLIP_ENTER_MS, easing: 'ease-out' },
          )
        }
        continue
      }

      const next = el.getBoundingClientRect()
      const scale = effectiveScale(el)
      const dx = (prev.left + prev.width / 2 - (next.left + next.width / 2)) / scale
      const dy = (prev.top + prev.height / 2 - (next.top + next.height / 2)) / scale
      const isSettled = flip.settledKey === key && flip.settledFromLifted

      if (isSettled) {
        el.classList.add('is-settling')
        const anim = el.animate(
          [
            { translate: `${dx}px ${dy}px`, scale: '1.015' },
            { translate: '0 0', scale: '1' },
          ],
          { duration: FLIP_SETTLE_MS, easing: FLIP_EASING },
        )
        const cleanup = () => {
          if (activeDragRef.current?.itemKey !== key) {
            el.classList.remove('is-settling')
          }
        }
        anim.addEventListener('finish', cleanup, { once: true })
        anim.addEventListener('cancel', cleanup, { once: true })
      } else if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], {
          duration: FLIP_SIBLING_MS,
          easing: FLIP_EASING,
        })
      }
    }
  }, [flipSeq, snapshot.items])

  const stageDraftUids = useCallback((routeId: number | null, nextUids: readonly string[]) => {
    if (routeId === null) return
    const currentBase = snapshotRef.current.baseEditableUids ?? []
    if (sameStopOrder(nextUids, currentBase)) {
      setDraft(null)
    } else {
      setDraft({ routeId, uids: nextUids })
    }
  }, [])

  const computeTargetIndex = useCallback((clientY: number, drag: ActiveDrag) => {
    const list = listRef.current
    if (!list) return drag.fromIndex
    const listRect = list.getBoundingClientRect()
    const scale = effectiveScale(list)
    const clampedY = Math.max(listRect.top, Math.min(listRect.bottom, clientY))
    const pointerInList = (clampedY - listRect.top) / scale + list.scrollTop - list.clientTop

    let dropBefore = drag.movableCount
    for (let i = 0; i < drag.movableCount; i++) {
      const top = drag.rowTops[i]
      const height = drag.rowHeights[i]
      if (top === undefined || height === undefined) continue
      if (pointerInList < top + height / 2) {
        dropBefore = i
        break
      }
    }
    const target = dropBefore > drag.fromIndex ? dropBefore - 1 : dropBefore
    return Math.max(0, Math.min(drag.movableCount - 1, target))
  }, [])

  const finishPointerDrag = useCallback(
    (commit: boolean) => {
      const drag = activeDragRef.current
      if (!drag) return

      // Capture exact live screen rects BEFORE clearing drag offset or updating order.
      const beforeRects = captureRowRects()
      const draggedEl = itemRefs.current.get(drag.itemKey)

      activeDragRef.current = null
      cancelAnimationFrame(drag.rafId)
      if (drag.handle.hasPointerCapture?.(drag.pointerId)) {
        try {
          drag.handle.releasePointerCapture(drag.pointerId)
        } catch {
          // Pointer capture may already have been released.
        }
      }
      document.documentElement.classList.remove('overview-stops-dragging')
      if (draggedEl) {
        draggedEl.style.translate = ''
      }
      setDraggingIndex(null)
      setPreviewIndex(null)
      setDragShiftStep(0)
      setSlotGhost(null)

      if (!commit || drag.targetIndex === drag.fromIndex) {
        scheduleFlip(beforeRects, {
          settledKey: drag.itemKey,
          settledFromLifted: true,
          scrollKey: drag.itemKey,
        })
        if (!commit) {
          announce(textRef.current.destinations.overviewStops.cancelled(drag.itemTitle))
        }
        return
      }

      const current = snapshotRef.current
      const result = reorderOverviewStops(current.items, current.onJob, drag.fromIndex, drag.targetIndex)
      if (!result) {
        scheduleFlip(beforeRects, { settledKey: drag.itemKey, settledFromLifted: true })
        return
      }

      scheduleFlip(beforeRects, {
        settledKey: drag.itemKey,
        settledFromLifted: true,
        scrollKey: drag.itemKey,
      })
      stageDraftUids(current.routeId, result.submitUids)
      announce(
        textRef.current.destinations.overviewStops.dropped(drag.itemTitle, drag.targetIndex + 1, current.movableCount),
      )
    },
    [announce, captureRowRects, scheduleFlip, stageDraftUids],
  )

  // Global pointer & Escape listeners while a pointer drag is active.
  useEffect(() => {
    const itemsMap = itemRefs.current
    const applyDragOffset = (drag: ActiveDrag, offsetY: number) => {
      const el = itemsMap.get(drag.itemKey)
      if (el) el.style.translate = `0 ${offsetY}px`
    }

    const onPointerMove = (event: PointerEvent) => {
      const drag = activeDragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      const list = listRef.current
      drag.lastClientY = event.clientY
      const scale = effectiveScale(list ?? cardRef.current)
      const scrollDelta = list ? list.scrollTop - drag.startScrollTop : 0
      applyDragOffset(drag, (event.clientY - drag.startClientY) / scale + scrollDelta)
      const nextTarget = computeTargetIndex(event.clientY, drag)
      if (nextTarget !== drag.targetIndex) {
        drag.targetIndex = nextTarget
        setPreviewIndex(nextTarget)
        setSlotGhost(slotGhostFor(drag, nextTarget))
      }
    }

    const onPointerUp = (event: PointerEvent) => {
      const drag = activeDragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      finishPointerDrag(true)
    }

    const onPointerCancel = (event: PointerEvent) => {
      const drag = activeDragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      finishPointerDrag(false)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activeDragRef.current) {
        event.preventDefault()
        finishPointerDrag(false)
      }
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      if (activeDragRef.current) {
        const active = activeDragRef.current
        cancelAnimationFrame(active.rafId)
        const el = itemsMap.get(active.itemKey)
        if (el) el.style.translate = ''
        activeDragRef.current = null
        document.documentElement.classList.remove('overview-stops-dragging')
      }
    }
  }, [computeTargetIndex, finishPointerDrag])

  const handlePointerDown = (index: number, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || busy || activeDragRef.current) return
    const current = snapshotRef.current
    const item = current.items[index]
    if (!item || item.locked || !item.editable || current.movableCount < 2 || index >= current.movableCount) return
    event.preventDefault()
    event.stopPropagation()

    finishRowAnimations()

    const handle = event.currentTarget
    const list = listRef.current
    const rowTops: number[] = []
    const rowHeights: number[] = []
    for (let i = 0; i < current.movableCount; i++) {
      const entry = current.items[i]
      const el = entry ? itemRefs.current.get(entry.key) : null
      rowTops.push(el?.offsetTop ?? 0)
      rowHeights.push(el?.offsetHeight ?? 56)
    }
    const draggedHeight = rowHeights[index] ?? 56
    const gap = list ? parseFloat(getComputedStyle(list).rowGap || '6') || 6 : 6
    const shiftStep = draggedHeight + gap

    try {
      handle.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic events in tests may not support pointer capture.
    }
    document.documentElement.classList.add('overview-stops-dragging')

    const drag: ActiveDrag = {
      pointerId: event.pointerId,
      handle,
      itemKey: item.key,
      fromIndex: index,
      itemTitle: item.title,
      movableCount: current.movableCount,
      startClientY: event.clientY,
      startScrollTop: list?.scrollTop ?? 0,
      lastClientY: event.clientY,
      targetIndex: index,
      draggedHeight,
      shiftStep,
      rowTops,
      rowHeights,
      rafId: 0,
      lastFrameTime: performance.now(),
    }

    const tickAutoScroll = (now: number) => {
      const active = activeDragRef.current
      if (!active || active !== drag) return
      const dt = Math.min((now - active.lastFrameTime) / 1000, 0.05)
      active.lastFrameTime = now
      const scroller = listRef.current
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) {
        const rect = scroller.getBoundingClientRect()
        const edgeZone = Math.min(active.draggedHeight, rect.height / 3)
        let speed = 0
        if (active.lastClientY < rect.top + edgeZone) {
          const depth = Math.min(1.5, (rect.top + edgeZone - active.lastClientY) / Math.max(1, edgeZone))
          speed = -depth * MAX_AUTO_SCROLL_PX_PER_SEC
        } else if (active.lastClientY > rect.bottom - edgeZone) {
          const depth = Math.min(1.5, (active.lastClientY - (rect.bottom - edgeZone)) / Math.max(1, edgeZone))
          speed = depth * MAX_AUTO_SCROLL_PX_PER_SEC
        }
        if (speed !== 0) {
          const prevTop = scroller.scrollTop
          scroller.scrollTop = prevTop + speed * dt
          if (scroller.scrollTop !== prevTop) {
            const draggedEl = itemRefs.current.get(active.itemKey)
            if (draggedEl) {
              const scale = effectiveScale(scroller)
              draggedEl.style.translate = `0 ${(active.lastClientY - active.startClientY) / scale + (scroller.scrollTop - active.startScrollTop)}px`
            }
            const nextTarget = computeTargetIndex(active.lastClientY, active)
            if (nextTarget !== active.targetIndex) {
              active.targetIndex = nextTarget
              setPreviewIndex(nextTarget)
              setSlotGhost(slotGhostFor(active, nextTarget))
            }
          }
        }
      }
      active.rafId = requestAnimationFrame(tickAutoScroll)
    }

    activeDragRef.current = drag
    setDraggingIndex(index)
    setPreviewIndex(index)
    setDragShiftStep(shiftStep)
    setSlotGhost(null)
    drag.rafId = requestAnimationFrame(tickAutoScroll)
  }

  // Keyboard grab-move-drop on the drag handle (stages edits locally; requires Confirm to apply route).
  const handleKeyDown = (index: number, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (busy) return
    const current = snapshotRef.current
    const item = current.items[index]
    if (!item || item.locked || !item.editable || current.movableCount < 2 || index >= current.movableCount) return
    touchLiveOverview()

    const words = textRef.current.destinations.overviewStops
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault()
      if (!keyboardGrab) {
        setKeyboardGrab({
          startUids: editableUidsOf(current.items, current.onJob),
          currentIndex: index,
          itemKey: item.key,
          itemTitle: item.title,
        })
        announce(words.grabbed(item.title, index + 1, current.movableCount))
      } else {
        const grab = keyboardGrab
        setKeyboardGrab(null)
        announce(words.dropped(grab.itemTitle, grab.currentIndex + 1, current.movableCount))
      }
      return
    }

    if (!keyboardGrab) return

    if (event.key === 'Escape') {
      event.preventDefault()
      const grab = keyboardGrab
      const beforeRects = captureRowRects()
      setKeyboardGrab(null)
      scheduleFlip(beforeRects, { scrollKey: grab.itemKey })
      stageDraftUids(current.routeId, grab.startUids)
      announce(words.cancelled(grab.itemTitle))
      requestAnimationFrame(() => {
        handleRefs.current.get(grab.itemKey)?.focus({ preventScroll: true })
      })
      return
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const delta = event.key === 'ArrowUp' ? -1 : 1
      const targetIndex = Math.max(0, Math.min(current.movableCount - 1, keyboardGrab.currentIndex + delta))
      if (targetIndex === keyboardGrab.currentIndex) return
      const reordered = reorderOverviewStops(current.items, current.onJob, keyboardGrab.currentIndex, targetIndex)
      if (!reordered || current.routeId === null) return
      const beforeRects = captureRowRects()
      ignoringBlurRef.current = true
      scheduleFlip(beforeRects, { scrollKey: keyboardGrab.itemKey })
      stageDraftUids(current.routeId, reordered.submitUids)
      setKeyboardGrab({ ...keyboardGrab, currentIndex: targetIndex })
      announce(words.movedTo(keyboardGrab.itemTitle, targetIndex + 1, current.movableCount))
      requestAnimationFrame(() => {
        handleRefs.current.get(keyboardGrab.itemKey)?.focus({ preventScroll: true })
        ignoringBlurRef.current = false
      })
    }
  }

  const handleBlur = (index: number) => {
    if (ignoringBlurRef.current || !keyboardGrab || keyboardGrab.currentIndex !== index) return
    setKeyboardGrab(null)
  }

  const handleDelete = (index: number) => {
    if (busy || activeDragRef.current) return
    touchLiveOverview()
    const current = snapshotRef.current
    const target = current.items[index]
    const result = deleteOverviewStop(current.items, current.onJob, index)
    if (!result || !target) return
    const beforeRects = captureRowRects()
    scheduleFlip(beforeRects)
    stageDraftUids(current.routeId, result.submitUids)
    announce(textRef.current.destinations.overviewStops.removed(target.title))
  }

  const handleDiscard = () => {
    if (busy || activeDragRef.current || !hasPendingChanges) return
    touchLiveOverview()
    const beforeRects = captureRowRects()
    scheduleFlip(beforeRects, { animateRestored: true })
    setKeyboardGrab(null)
    setDraft(null)
    announce(textRef.current.destinations.overviewStops.discarded)
  }

  const handleConfirm = async () => {
    if (busy || activeDragRef.current || !draft || !hasPendingChanges) return
    touchLiveOverview()
    const submitUids = draft.uids
    const routeId = draft.routeId
    const endsRoute = !snapshotRef.current.onJob && submitUids.length === 0
    const words = textRef.current.destinations.overviewStops
    const successNotice = endsRoute ? textRef.current.destinations.done.end : words.updated

    setBusy(true)
    setKeyboardGrab(null)
    setCommitted({ routeId, uids: submitUids })
    setDraft(null)
    try {
      const answer = await setRouteStops(submitUids)
      if (answer === 'done') {
        onNotify?.(successNotice)
        announce(successNotice)
      } else {
        const beforeRects = captureRowRects()
        scheduleFlip(beforeRects, { animateRestored: true })
        setCommitted(null)
        const errorText = answerText(answer, textRef.current)
        onNotify?.(errorText)
        announce(errorText)
      }
    } finally {
      setBusy(false)
    }
  }

  if (snapshot.items.length === 0 && !hasPendingChanges) return null

  return (
    <OverviewStopsCardView
      snapshot={snapshot}
      text={text}
      busy={busy}
      draggingIndex={draggingIndex}
      dragOffsetY={0}
      previewIndex={previewIndex}
      dragShiftStep={dragShiftStep}
      slotGhost={slotGhost}
      keyboardGrabbedIndex={keyboardGrab?.currentIndex ?? null}
      statusAnnouncement={statusAnnouncement}
      hasPendingChanges={hasPendingChanges}
      pendingEndsRoute={pendingEndsRoute}
      previewSummary={previewSummary}
      modifiedKeys={modifiedKeys}
      cardRef={cardRef}
      listRef={listRef}
      setItemRef={(key, el) => {
        if (el) itemRefs.current.set(key, el)
        else itemRefs.current.delete(key)
      }}
      setHandleRef={(key, el) => {
        if (el) handleRefs.current.set(key, el)
        else handleRefs.current.delete(key)
      }}
      onAddStop={() => {
        touchLiveOverview()
        onAddStop()
      }}
      onDelete={handleDelete}
      onConfirm={handleConfirm}
      onDiscard={handleDiscard}
      onHandlePointerDown={handlePointerDown}
      onHandleKeyDown={handleKeyDown}
      onHandleBlur={handleBlur}
      onInteract={touchLiveOverview}
    />
  )
}

function answerText(answer: RouteAnswer, text: Strings): string {
  switch (answer) {
    case 'alreadyThere':
      return text.destinations.alreadyThere
    case 'full':
      return text.destinations.full
    case 'onJob':
      return text.destinations.onJob
    case 'unsupported':
      return text.destinations.unsupported
    case 'noAnswer':
      return text.destinations.noAnswer
    case 'elevated':
      return text.destinations.elevated
    case 'noSuchNode':
    case 'unexpected':
    case 'done':
      return text.destinations.failed
  }
}

function GripGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4.5 6.5h11M4.5 10h11M4.5 13.5h11" />
    </svg>
  )
}

function FlagGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6.5 21V4.2c3.6-1.9 6.6 1.6 11 0v8.6c-4.4 1.6-7.4-1.9-11 0" />
    </svg>
  )
}

function RemoveGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m6 6 8 8M14 6l-8 8" />
    </svg>
  )
}

function LockGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="4.5" y="9" width="11" height="8" rx="2" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </svg>
  )
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 4.5v11M4.5 10h11" />
    </svg>
  )
}
