import { type FocusEvent, useEffect, useMemo, useRef, useState } from 'react'
import { IS_DEMO, isInHost } from '../../shared/host'
import { isPreviewMode } from '../apps/freight/freight'
import { type ActionExecutionFeedback, executeMessageAction, messageActionLabel } from '../apps/messages/actions'
import { formatPayload } from '../apps/messages/formatMessage'
import { CheckCircleGlyph, MessageActionGlyph, ThreadAvatarGlyph } from '../apps/messages/glyphs'
import { useMapData } from '../maps/mapData'
import { loadPlaces, usePlaces } from '../maps/places'
import { useClockStyle } from '../state/hooks'
import { usePhone } from '../state/phone'
import { type MessageAction, useSimulation } from '../state/simulation'
import { go, useLive } from '../state/store'
import { useText } from '../state/text'
import './notificationBanner.css'

const BANNER_TIMEOUT_MS = 4800
const CRITICAL_BANNER_TIMEOUT_MS = 6500
const ACTION_FEEDBACK_HOLD_MS = 2200

function isInlineBannerAction(action: MessageAction | undefined): action is MessageAction {
  return Boolean(action && (action.kind === 'addStop' || action.kind === 'callContact'))
}

function hasAriaNotify(): boolean {
  if (typeof document === 'undefined') return false
  return typeof (document as Document & { ariaNotify?: unknown }).ariaNotify === 'function'
}

function announceNotification(text: string, priority: 'normal' | 'high'): boolean {
  if (typeof document === 'undefined') return false
  const doc = document as Document & { ariaNotify?: (announcement: string, options?: { priority?: string }) => void }
  if (typeof doc.ariaNotify === 'function') {
    try {
      doc.ariaNotify(text, { priority })
      return true
    } catch {
      return false
    }
  }
  return false
}

/**
 * Floating iOS 26 CarPlay notification banner for high-priority events:
 * - Consumes `useSimulation.bannerQueue` sequentially so simultaneous alerts never overwrite each other.
 * - Offers 1 inline primary action button (add fuel/rest/service stop or call roadside/bank) without leaving Maps.
 * - Keeps live-region announcements outside `inert` DOM and uses `ariaNotify()` where supported.
 * - Pauses auto-dismiss while hovered, keyboard-focused, or running an inline action.
 */
export function NotificationBanner() {
  const bannerQueue = useSimulation((state) => state.bannerQueue)
  const banner = bannerQueue[0] ?? null
  const remainingCount = Math.max(0, bannerQueue.length - 1)
  const dnd = useSimulation((state) => state.dnd)
  const dismissBanner = useSimulation((state) => state.dismissBanner)
  const setActiveThread = useSimulation((state) => state.setActiveThread)
  const incomingCall = usePhone((state) => state.incomingCall)

  const inlineAction = banner && isInlineBannerAction(banner.action) ? banner.action : null
  const map = useMapData()
  const places = usePlaces(inlineAction?.kind === 'addStop')
  const labels = map?.labels
  const mph = useLive((state) => state.mph)
  const clockStyle = useClockStyle()
  const text = useText()
  const isZh = text.locale.toLowerCase().startsWith('zh')

  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [inlineState, setInlineState] = useState<{ bannerId: string; feedback: ActionExecutionFeedback } | null>(null)
  const lastAnnouncedIdRef = useRef<string | null>(null)
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nativeAriaNotify = hasAriaNotify()

  const shown = Boolean(banner && !dnd && !incomingCall)
  const activeFeedback = banner && inlineState?.bannerId === banner.id ? inlineState.feedback : null
  const busy = activeFeedback?.status === 'loading'
  const paused = hovered || focused || busy

  const resolvedBody = useMemo(() => {
    if (!banner) return ''
    if (!banner.payload) return banner.body
    return (
      formatPayload(banner.payload, {
        strings: text,
        mph,
        clockStyle,
        isZh,
        labels,
      }).body || banner.body
    )
  }, [banner, text, mph, clockStyle, isZh, labels])

  const announcementText =
    shown && banner
      ? `${banner.title}: ${resolvedBody}${inlineAction ? `. ${text.messages.actionsAvailableHint}` : ''}`
      : ''
  const announcementAssertive = Boolean(shown && banner && banner.alertTone === 'critical')

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current)
    }
  }, [])

  // Announce newly shown banners via native ariaNotify() when available (live-region DOM handles fallback).
  useEffect(() => {
    if (!shown || !banner || !nativeAriaNotify) {
      lastAnnouncedIdRef.current = null
      return
    }
    if (lastAnnouncedIdRef.current === banner.id) return
    lastAnnouncedIdRef.current = banner.id
    announceNotification(announcementText, announcementAssertive ? 'high' : 'normal')
  }, [shown, banner, nativeAriaNotify, announcementText, announcementAssertive])

  useEffect(() => {
    if (!shown || paused || !banner) return
    if (activeFeedback?.status === 'ok') return
    const timeout = banner.alertTone === 'critical' ? CRITICAL_BANNER_TIMEOUT_MS : BANNER_TIMEOUT_MS
    const timer = setTimeout(() => {
      setHovered(false)
      setFocused(false)
      dismissBanner()
    }, timeout)
    return () => clearTimeout(timer)
  }, [shown, paused, banner, activeFeedback?.status, dismissBanner])

  const openThread = () => {
    if (!banner) return
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setHovered(false)
    setFocused(false)
    setInlineState(null)
    setActiveThread(banner.thread)
    dismissBanner()
    go({ type: 'openApp', app: 'messages' })
  }

  const handleClose = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setHovered(false)
    setFocused(false)
    setInlineState(null)
    dismissBanner()
  }

  const handleInlineAction = async () => {
    if (!banner || !inlineAction || busy) return
    const currentId = banner.id
    if (inlineAction.kind === 'addStop') {
      setInlineState({
        bannerId: currentId,
        feedback: { status: 'loading', text: text.messages.actions.addingStop },
      })
    }
    const usingPreview = isPreviewMode(isInHost(), IS_DEMO, typeof location !== 'undefined' ? location.search : '')
    const resolvedPlaces =
      inlineAction.kind === 'addStop' && places === undefined && map?.places ? await loadPlaces(map.places) : places
    const result = await executeMessageAction(inlineAction, {
      places: resolvedPlaces,
      labels,
      strings: text,
      mph,
      isZh,
      usingPreview,
      messageId: currentId,
      persistToStore: true,
    })

    if (inlineAction.kind === 'callContact') {
      setInlineState(null)
      dismissBanner()
      return
    }

    setInlineState({ bannerId: currentId, feedback: result })
    if (result.status === 'ok') {
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current)
      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null
        setInlineState(null)
        dismissBanner()
      }, ACTION_FEEDBACK_HOLD_MS)
    }
  }

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setFocused(false)
    }
  }

  const tone = banner?.alertTone ?? 'info'

  return (
    <>
      {!nativeAriaNotify && (
        <div
          className="notify-sr-announcer"
          aria-live={announcementAssertive ? 'assertive' : 'polite'}
          aria-atomic="true"
        >
          {announcementText}
        </div>
      )}

      <div
        className={shown ? 'notify-banner-slot shown' : 'notify-banner-slot'}
        role="region"
        aria-label={text.messages.bannerRegion}
        inert={!shown}
      >
        {banner && (
          <div
            className={`notify-banner glass${tone === 'critical' ? ' is-critical' : ''}`}
            data-thread={banner.thread}
            data-tone={tone}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={handleBlur}
          >
            <button type="button" className="notify-banner-main" onClick={openThread}>
              <span className={`notify-banner-icon tone-${banner.thread}`} aria-hidden="true">
                <ThreadAvatarGlyph thread={banner.thread} size={19} />
              </span>
              <span className="notify-banner-text">
                <span className="notify-banner-head">
                  <span className="notify-banner-title">{banner.title}</span>
                  {remainingCount > 0 && (
                    <span className="notify-banner-queue">· {text.messages.queueCount(remainingCount)}</span>
                  )}
                </span>
                <span className={`notify-banner-body${activeFeedback ? ` status-${activeFeedback.status}` : ''}`}>
                  {activeFeedback ? activeFeedback.text : resolvedBody}
                </span>
              </span>
            </button>

            {inlineAction && (
              <button
                type="button"
                className={`notify-banner-action${activeFeedback?.status === 'ok' ? ' done' : ''}${
                  inlineAction.kind === 'callContact' ? ' call' : ''
                }`}
                disabled={busy || activeFeedback?.status === 'ok'}
                onClick={() => void handleInlineAction()}
              >
                {activeFeedback?.status === 'ok' ? (
                  <CheckCircleGlyph size={15} />
                ) : (
                  <MessageActionGlyph action={inlineAction} size={15} />
                )}
                <span>
                  {activeFeedback?.status === 'ok'
                    ? text.messages.actions.stopAddedLabel
                    : messageActionLabel(inlineAction, text, true)}
                </span>
              </button>
            )}

            <button type="button" className="notify-banner-close" aria-label={text.close} onClick={handleClose}>
              <svg
                viewBox="0 0 20 20"
                width="15"
                height="15"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.3"
                aria-hidden="true"
              >
                <path d="m5 5 10 10M15 5 5 15" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </>
  )
}
