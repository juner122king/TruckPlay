import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { cabClock, IS_DEMO, isInHost } from '../../../shared/host'
import { useMapData } from '../../maps/mapData'
import { usePlaces } from '../../maps/places'
import { useClockStyle } from '../../state/hooks'
import { createPreviewCompany } from '../../state/phone'
import {
  autoReplyText,
  countUnread,
  createPreviewSimulation,
  type MessageAction,
  type MessageActionState,
  type QuickReplyId,
  type SimMessage,
  type ThreadId,
  useSimulation,
} from '../../state/simulation'
import { go, useLive } from '../../state/store'
import { useText } from '../../state/text'
import { createPreviewData, isPreviewMode } from '../freight/freight'
import { type ActionExecutionFeedback, executeMessageAction } from './actions'
import { ConversationHeader } from './ConversationHeader'
import type { MessageFormatContext } from './formatMessage'
import { ChevronDownGlyph, MessageBubbleGlyph, ThreadAvatarGlyph } from './glyphs'
import { MessageBubble } from './MessageBubble'
import {
  buildContextQuickReplies,
  buildThreadLiveStatus,
  buildThreadSummaries,
  groupThreadMessages,
  quickReplyLabel,
  quickReplyStopCategory,
} from './messages'
import { QuickReplyBar } from './QuickReplyBar'
import { ThreadSidebar } from './ThreadSidebar'
import './messages.css'

const AUTO_REPLY_DELAY_MS = 650

function quickReplyAction(replyId: QuickReplyId): MessageAction | null {
  const stopCat = quickReplyStopCategory(replyId)
  if (stopCat) return { kind: 'addStop', stopType: stopCat }
  switch (replyId) {
    case 'call_shipper':
      return { kind: 'callContact', target: 'receiver' }
    case 'call_roadside':
      return { kind: 'callContact', target: 'roadside', suggestedAction: 'roadsideTowToService' }
    case 'call_bank':
      return { kind: 'callContact', target: 'bank' }
    case 'open_used_trucks':
      return { kind: 'openApp', app: 'freight', freightTab: 'used' }
    case 'view_logbook':
      return { kind: 'openApp', app: 'calendar' }
    default:
      return null
  }
}

/**
 * CarPlay Messages App (iOS 26 Liquid Glass):
 * - 5 channels (Dispatch, Fleet, Traffic, conditional Company & Finance, conditional Convoy).
 * - Hybrid glanceable summary cards + grouped iMessage bubbles, dynamic localization/units from typed payloads,
 *   persisted route-stop states, cross-app actions (Maps/Phone/Freight/Calendar), and context-aware quick replies.
 */
export function MessagesApp() {
  const idPrefix = useId()
  const text = useText()
  const isZh = text.locale.toLowerCase().startsWith('zh')
  const clockStyle = useClockStyle()
  const places = usePlaces()
  const labels = useMapData()?.labels

  const telKey = useLive(
    useShallow((state) => {
      const t = state.telemetry
      if (!t) return null
      return {
        gameTime: t.gameTime,
        mpOffset: t.multiplayerTimeOffset,
        engine: t.engineEnabled,
        airWarn: t.brakeAirPressureWarning,
        airEmerg: t.brakeAirPressureEmergency,
        oilWarn: t.oilPressureWarning,
        waterWarn: t.waterTemperatureWarning,
        batWarn: t.batteryVoltageWarning,
        adblueWarn: t.adblueWarning,
        fuelRange: Math.round(t.fuelRange / 5) * 5,
      }
    }),
  )
  const rawTelemetry = useMemo(() => (telKey ? useLive.getState().telemetry : null), [telKey])
  const clockShift = useLive((state) => state.clockShift)
  const mph = useLive((state) => state.mph)
  const rawJob = useLive((state) => state.job)
  const rawCompany = useLive((state) => state.company)
  const truckersmp = useLive((state) => state.truckersmp)
  const nearbyCount = useLive((state) => state.nearby?.players.length ?? 0)

  const {
    storeMessages,
    activeThread,
    dnd,
    banner,
    setDnd,
    setActiveThread,
    markThreadRead,
    markAllRead,
    dismissBanner,
    clearThread,
    clearMessages,
    sendQuickReply,
    appendAutoReply,
  } = useSimulation(
    useShallow((state) => ({
      storeMessages: state.messages,
      activeThread: state.activeThread,
      dnd: state.dnd,
      banner: state.banner,
      setDnd: state.setDnd,
      setActiveThread: state.setActiveThread,
      markThreadRead: state.markThreadRead,
      markAllRead: state.markAllRead,
      dismissBanner: state.dismissBanner,
      clearThread: state.clearThread,
      clearMessages: state.clearMessages,
      sendQuickReply: state.sendQuickReply,
      appendAutoReply: state.appendAutoReply,
    })),
  )

  const preview = isPreviewMode(isInHost(), IS_DEMO, typeof location !== 'undefined' ? location.search : '')
  const previewSeed = useMemo(() => (preview ? createPreviewSimulation(text, mph) : null), [preview, text, mph])
  const previewFreight = useMemo(() => (preview ? createPreviewData(isZh) : null), [preview, isZh])
  const previewCompany = useMemo(() => (preview ? createPreviewCompany(isZh) : null), [preview, isZh])
  const [previewExtra, setPreviewExtra] = useState<SimMessage[]>([])
  const [previewClearedThreads, setPreviewClearedThreads] = useState<Set<ThreadId>>(() => new Set())
  const [previewClearedAll, setPreviewClearedAll] = useState(false)
  const [previewRead, setPreviewRead] = useState<Set<ThreadId>>(() => new Set([activeThread]))
  const [previewActionStates, setPreviewActionStates] = useState<Record<string, MessageActionState>>({})

  const usingPreview = preview && storeMessages.length === 0 && previewSeed !== null
  const telemetry = rawTelemetry ?? (usingPreview ? (previewFreight?.telemetry ?? null) : null)
  const job = rawJob?.active ? rawJob : usingPreview ? (previewFreight?.job ?? null) : null
  const company = rawCompany ?? (usingPreview ? previewCompany : null)

  const messages = useMemo(() => {
    if (!usingPreview || !previewSeed) return storeMessages
    const base = previewClearedAll ? [] : previewSeed.messages.filter((m) => !previewClearedThreads.has(m.thread))
    return [...base, ...previewExtra].map((m) => {
      const read = previewRead.has(m.thread) ? true : m.read
      const actionState = previewActionStates[m.id] ?? m.actionState
      if (read === m.read && actionState === m.actionState) return m
      return { ...m, read, actionState }
    })
  }, [
    usingPreview,
    previewSeed,
    previewClearedAll,
    previewClearedThreads,
    previewExtra,
    previewRead,
    previewActionStates,
    storeMessages,
  ])

  const [narrowDetailOpen, setNarrowDetailOpen] = useState(true)
  const [confirmClear, setConfirmClear] = useState(false)
  const [actionFeedback, setActionFeedback] = useState<Record<string, ActionExecutionFeedback>>({})
  const [scrolledState, setScrolledState] = useState<{ thread: ThreadId; seenCount: number } | null>(null)

  const streamRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const pendingTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const [threadEnteredAt, setThreadEnteredAt] = useState(() => Date.now())

  const currentGameTime = rawTelemetry ? cabClock(rawTelemetry, clockShift) : usingPreview ? 3780 : null

  const formatCtx = useMemo<MessageFormatContext>(
    () => ({ strings: text, mph, clockStyle, isZh, labels }),
    [text, mph, clockStyle, isZh, labels],
  )

  const companyActive = Boolean(company)
  const summaries = useMemo(
    () => buildThreadSummaries(messages, truckersmp, text, companyActive, formatCtx),
    [messages, truckersmp, text, companyActive, formatCtx],
  )

  const resolvedThread: ThreadId = summaries.some((s) => s.id === activeThread)
    ? activeThread
    : (summaries[0]?.id ?? 'dispatch')

  const threadMessages = useMemo(() => messages.filter((m) => m.thread === resolvedThread), [messages, resolvedThread])
  const totalUnread = useMemo(() => countUnread(messages), [messages])

  const streamEntries = useMemo(
    () => groupThreadMessages(threadMessages, currentGameTime, text.days, clockStyle, text.messages.today),
    [threadMessages, currentGameTime, text.days, clockStyle, text.messages.today],
  )

  const latestIncoming = useMemo(() => {
    for (let i = threadMessages.length - 1; i >= 0; i--) {
      if (threadMessages[i].sender === 'them') return threadMessages[i]
    }
    return null
  }, [threadMessages])

  const quickReplies = useMemo(
    () => buildContextQuickReplies(resolvedThread, { job, telemetry, company, latestIncoming }),
    [resolvedThread, job, telemetry, company, latestIncoming],
  )

  const liveStatus = useMemo(
    () =>
      buildThreadLiveStatus(
        resolvedThread,
        {
          job,
          telemetry,
          company,
          mph,
          truckersmp,
          nearbyCount,
          threadMessageCount: threadMessages.length,
          isZh,
          labels,
        },
        text,
      ),
    [resolvedThread, job, telemetry, company, mph, truckersmp, nearbyCount, threadMessages.length, isZh, labels, text],
  )

  const prevThreadRef = useRef<ThreadId>(resolvedThread)
  const lastSender = threadMessages[threadMessages.length - 1]?.sender

  useEffect(() => {
    return () => {
      for (const t of pendingTimersRef.current) clearTimeout(t)
      pendingTimersRef.current = []
    }
  }, [])

  useEffect(() => {
    if (usingPreview) return
    markThreadRead(resolvedThread)
    if (banner?.thread === resolvedThread) {
      dismissBanner()
    }
  }, [resolvedThread, threadMessages.length, usingPreview, markThreadRead, dismissBanner, banner?.thread])

  useEffect(() => {
    const el = streamRef.current
    const threadChanged = prevThreadRef.current !== resolvedThread
    prevThreadRef.current = resolvedThread
    if (!el) return
    if (threadChanged) {
      nearBottomRef.current = true
      el.scrollTop = el.scrollHeight
      return
    }
    if (nearBottomRef.current || lastSender === 'me') {
      const prefersReduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (typeof el.scrollTo === 'function' && !prefersReduced) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      } else {
        el.scrollTop = el.scrollHeight
      }
    }
  }, [resolvedThread, threadMessages.length, lastSender])

  useEffect(() => {
    if (!confirmClear) return
    const timer = setTimeout(() => setConfirmClear(false), 5500)
    return () => clearTimeout(timer)
  }, [confirmClear])

  const selectThread = useCallback(
    (thread: ThreadId) => {
      nearBottomRef.current = true
      setThreadEnteredAt(Date.now())
      setScrolledState(null)
      setConfirmClear(false)
      setActiveThread(thread)
      setNarrowDetailOpen(true)
      if (usingPreview) {
        setPreviewRead((prev) => new Set(prev).add(thread))
      }
    },
    [setActiveThread, usingPreview],
  )

  const handleToggleDnd = useCallback(() => {
    setDnd(!dnd)
  }, [dnd, setDnd])

  const handleMarkAllRead = useCallback(() => {
    if (usingPreview) {
      setPreviewRead(new Set(summaries.map((s) => s.id)))
    } else {
      markAllRead()
    }
  }, [usingPreview, summaries, markAllRead])

  const handleClearThread = useCallback(() => {
    if (usingPreview) {
      setPreviewClearedThreads((prev) => new Set(prev).add(resolvedThread))
      setPreviewExtra((prev) => prev.filter((m) => m.thread !== resolvedThread))
    } else {
      clearThread(resolvedThread)
    }
    setConfirmClear(false)
    setScrolledState(null)
  }, [usingPreview, resolvedThread, clearThread])

  const handleClearAll = useCallback(() => {
    for (const t of pendingTimersRef.current) clearTimeout(t)
    pendingTimersRef.current = []
    if (usingPreview) {
      setPreviewClearedAll(true)
      setPreviewExtra([])
    } else {
      clearMessages()
    }
    setConfirmClear(false)
    setScrolledState(null)
  }, [usingPreview, clearMessages])

  const handleOpenMap = useCallback(() => {
    go({ type: 'openApp', app: 'maps' })
  }, [])

  const handleStreamScroll = () => {
    const el = streamRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    if (distFromBottom <= 48) {
      nearBottomRef.current = true
      if (scrolledState !== null) setScrolledState(null)
    } else if (distFromBottom > 96) {
      nearBottomRef.current = false
      if (!scrolledState || scrolledState.thread !== resolvedThread) {
        setScrolledState({ thread: resolvedThread, seenCount: threadMessages.length })
      }
    }
  }

  const jumpToLatest = () => {
    nearBottomRef.current = true
    setScrolledState(null)
    const el = streamRef.current
    if (!el) return
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (typeof el.scrollTo === 'function' && !prefersReduced) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } else {
      el.scrollTop = el.scrollHeight
    }
  }

  const runAction = useCallback(
    async (feedbackKey: string, action: MessageAction, messageId?: string) => {
      if (action.kind === 'addStop') {
        setActionFeedback((prev) => ({
          ...prev,
          [feedbackKey]: { status: 'loading', text: text.messages.actions.addingStop },
        }))
      }
      const res = await executeMessageAction(action, {
        places,
        labels,
        strings: text,
        mph,
        isZh,
        usingPreview,
        messageId,
        persistToStore: !usingPreview,
      })
      if (action.kind === 'addStop') {
        setActionFeedback((prev) => ({ ...prev, [feedbackKey]: res }))
        if (usingPreview && messageId && res.actionState) {
          setPreviewActionStates((prev) => ({ ...prev, [messageId]: res.actionState! }))
        }
      }
    },
    [places, labels, text, mph, isZh, usingPreview],
  )

  const handleBubbleAction = useCallback(
    (messageId: string, action: MessageAction) => {
      void runAction(messageId, action, messageId)
    },
    [runAction],
  )

  const handleQuickReply = useCallback(
    (replyId: QuickReplyId) => {
      nearBottomRef.current = true
      setScrolledState(null)
      const stamp = currentGameTime ?? 0
      const linkedAction = quickReplyAction(replyId)

      // Direct jump/call shortcuts execute immediately without cluttering chat with empty bubbles
      if (linkedAction && linkedAction.kind !== 'addStop') {
        void runAction(`reply-${resolvedThread}-${replyId}`, linkedAction)
        return
      }

      if (usingPreview) {
        const now = Date.now()
        setPreviewExtra((prev) => [
          ...prev,
          {
            id: `preview-me-${now}`,
            thread: resolvedThread,
            sender: 'me',
            body: quickReplyLabel(replyId, text),
            gameTime: stamp,
            createdAt: now,
            read: true,
            priority: 'normal',
            kind: 'quick_reply',
            alertTone: null,
            payload: { kind: 'quick_reply', replyId },
          },
        ])
      } else {
        sendQuickReply(resolvedThread, replyId, stamp, text)
      }

      if (linkedAction) {
        void runAction(`reply-${resolvedThread}-${replyId}`, linkedAction)
        return
      }

      const replyPreview = autoReplyText(replyId, text)
      if (replyPreview) {
        const targetThread = resolvedThread
        const timer = setTimeout(() => {
          pendingTimersRef.current = pendingTimersRef.current.filter((t) => t !== timer)
          if (usingPreview) {
            const ackNow = Date.now()
            setPreviewExtra((prev) => [
              ...prev,
              {
                id: `preview-ack-${ackNow}`,
                thread: targetThread,
                sender: 'them',
                body: replyPreview,
                gameTime: stamp,
                createdAt: ackNow,
                read: true,
                priority: 'normal',
                kind: 'auto_ack',
                alertTone: null,
                payload: { kind: 'auto_ack', replyId },
              },
            ])
          } else {
            appendAutoReply(targetThread, replyId, stamp, text)
          }
        }, AUTO_REPLY_DELAY_MS)
        pendingTimersRef.current.push(timer)
      }
    },
    [currentGameTime, resolvedThread, usingPreview, text, sendQuickReply, appendAutoReply, runAction],
  )

  const activeMeta = text.messages.threads[resolvedThread]
  const quickReplyFeedback = quickReplies
    .map((id) => actionFeedback[`reply-${resolvedThread}-${id}`])
    .find((item) => item !== undefined)

  const canClear = storeMessages.length > 0 || (usingPreview && messages.length > 0)
  const canClearThread = threadMessages.length > 0
  const isScrolledUp = scrolledState?.thread === resolvedThread && threadMessages.length > 0
  const unseenBelow = isScrolledUp ? Math.max(0, threadMessages.length - scrolledState.seenCount) : 0

  return (
    <section
      className={`app-panel messages-app${narrowDetailOpen ? ' show-detail' : ''}`}
      data-thread={resolvedThread}
      aria-label={text.apps.messages}
    >
      <div className="msg-layout">
        <ThreadSidebar
          idPrefix={idPrefix}
          summaries={summaries}
          resolvedThread={resolvedThread}
          currentGameTime={currentGameTime}
          clockStyle={clockStyle}
          dnd={dnd}
          totalUnread={totalUnread}
          usingPreview={usingPreview}
          canClear={canClear}
          canClearThread={canClearThread}
          confirmClear={confirmClear}
          strings={text}
          onSelectThread={selectThread}
          onToggleDnd={handleToggleDnd}
          onMarkAllRead={handleMarkAllRead}
          onRequestClear={() => setConfirmClear(true)}
          onClearThread={handleClearThread}
          onClearAll={handleClearAll}
          onCancelClear={() => setConfirmClear(false)}
        />

        <div
          id={`${idPrefix}-panel`}
          className="msg-detail"
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-${resolvedThread}`}
        >
          <ConversationHeader
            thread={resolvedThread}
            name={activeMeta.name}
            role={activeMeta.role}
            backLabel={text.messages.back}
            liveStatus={liveStatus}
            onBack={() => setNarrowDetailOpen(false)}
          />

          <div ref={streamRef} className="msg-stream" onScroll={handleStreamScroll}>
            {messages.length === 0 ? (
              <div className="msg-empty">
                <div className="msg-empty-icon">
                  <MessageBubbleGlyph size={38} />
                </div>
                <h3 className="msg-empty-title">{text.messages.emptyTitle}</h3>
                <p className="msg-empty-desc">{text.messages.emptyDesc}</p>
              </div>
            ) : threadMessages.length === 0 ? (
              <div className="msg-empty">
                <span className={`msg-avatar large tone-${resolvedThread}`} aria-hidden="true">
                  <ThreadAvatarGlyph thread={resolvedThread} size={30} />
                </span>
                <h3 className="msg-empty-title">{activeMeta.name}</h3>
                <p className="msg-empty-desc">{text.messages.emptyByThread[resolvedThread]}</p>
              </div>
            ) : (
              <div className="msg-bubbles">
                {streamEntries.map((entry) => {
                  if (entry.kind === 'divider') {
                    return (
                      <div key={entry.id} className="msg-time-divider">
                        <span>{entry.label}</span>
                      </div>
                    )
                  }
                  return (
                    <MessageBubble
                      key={entry.message.id}
                      message={entry.message}
                      groupPos={entry.groupPos}
                      alertTone={entry.alertTone}
                      isFresh={entry.message.createdAt > threadEnteredAt}
                      formatCtx={formatCtx}
                      feedback={actionFeedback[entry.message.id]}
                      onRunAction={handleBubbleAction}
                      onOpenMap={handleOpenMap}
                    />
                  )
                })}
              </div>
            )}
          </div>

          {isScrolledUp && (
            <div className="msg-jump-wrap">
              <button type="button" className="msg-jump-btn glass" onClick={jumpToLatest}>
                <ChevronDownGlyph size={15} />
                <span>{unseenBelow > 0 ? text.messages.newMessages(unseenBelow) : text.messages.jumpToLatest}</span>
              </button>
            </div>
          )}

          <QuickReplyBar
            quickReplies={quickReplies}
            feedback={quickReplyFeedback}
            strings={text}
            onQuickReply={handleQuickReply}
            onOpenMap={handleOpenMap}
          />
        </div>
      </div>
    </section>
  )
}
