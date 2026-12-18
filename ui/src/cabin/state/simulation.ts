import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { IS_DEMO } from '../../shared/host'
import type { Strings } from './strings'
import {
  appendMessages,
  autoReplyText,
  clockStyleFor,
  countUnread,
  countUnreadByThread,
  createInitialTracker,
  enqueueBanners,
  evaluateCompanyIngestion,
  evaluateGameplayEventIngestion,
  evaluateJobIngestion,
  evaluateTelemetryIngestion,
  evaluateTruckersMpIngestion,
  evaluateWeatherIngestion,
  formatDistance,
  formatMoney,
  formatSignedMoney,
  formatTruckModelLabel,
  jobIdentity,
  MAX_MESSAGES_TOTAL,
  nextMessageId,
  pruneLogbook,
  quickReplyText,
  type RuntimeTracker,
  toBannerItem,
} from './simulation/engine'
import { createPreviewSimulation } from './simulation/preview'
import {
  type BannerItem,
  type LogbookEntry,
  type LogbookKind,
  type MessageAction,
  type MessageActionState,
  type MessageAlertTone,
  type MessageCallTarget,
  type MessageKind,
  type MessagePayload,
  type PersistedSimulation,
  type PlannedRestNote,
  type QuickReplyId,
  type RoadsideSuggestedAction,
  type SimMessage,
  type SimulationState,
  type SuppressOptions,
  THREAD_ORDER,
  type ThreadId,
  type TrailerWearComponent,
  type TruckWearComponent,
} from './simulation/types'

export {
  autoReplyText,
  clockStyleFor,
  countUnread,
  countUnreadByThread,
  createPreviewSimulation,
  formatDistance,
  formatMoney,
  formatSignedMoney,
  formatTruckModelLabel,
  jobIdentity,
  quickReplyText,
  THREAD_ORDER,
  type BannerItem,
  type LogbookEntry,
  type LogbookKind,
  type MessageAction,
  type MessageActionState,
  type MessageAlertTone,
  type MessageCallTarget,
  type MessageKind,
  type MessagePayload,
  type PlannedRestNote,
  type QuickReplyId,
  type RoadsideSuggestedAction,
  type SimMessage,
  type SimulationState,
  type SuppressOptions,
  type ThreadId,
  type TrailerWearComponent,
  type TruckWearComponent,
}

const VALID_THREADS: ReadonlySet<string> = new Set<ThreadId>(THREAD_ORDER)

let tracker: RuntimeTracker = createInitialTracker()

export function resetSimulationTracker(): void {
  tracker = createInitialTracker()
}

export const useSimulation = create<SimulationState>()(
  persist(
    (set) => {
      const commit = (
        newMessages: SimMessage[],
        newLogs: LogbookEntry[],
        strings: Strings,
        options?: SuppressOptions,
        nowMs = Date.now(),
      ) => {
        if (newMessages.length === 0 && newLogs.length === 0) return
        const markedMessages = options?.viewingThread
          ? newMessages.map((m) => (m.thread === options.viewingThread ? { ...m, read: true } : m))
          : newMessages
        set((state) => {
          const messages = appendMessages(state.messages, markedMessages)
          const logbook = pruneLogbook(state.logbook, newLogs)
          let bannerQueue = state.bannerQueue
          if (!state.dnd && !options?.suppressBanner) {
            const incomingBanners = markedMessages
              .filter((m) => m.sender === 'them' && m.priority === 'high' && m.thread !== options?.viewingThread)
              .map((m) => toBannerItem(m, strings, nowMs))
            if (incomingBanners.length > 0) {
              bannerQueue = enqueueBanners(state.bannerQueue, incomingBanners)
            }
          }
          return { messages, logbook, bannerQueue, banner: bannerQueue[0] ?? null }
        })
      }

      return {
        messages: [],
        logbook: [],
        plannedRest: null,
        banner: null,
        bannerQueue: [],
        activeThread: 'dispatch',
        dnd: true,

        setDnd: (dnd) =>
          set((state) => ({
            dnd,
            banner: dnd ? null : state.banner,
            bannerQueue: dnd ? [] : state.bannerQueue,
          })),

        setActiveThread: (activeThread) =>
          set((state) => {
            const bannerQueue = state.bannerQueue.filter((b) => b.thread !== activeThread)
            return {
              activeThread,
              bannerQueue,
              banner: bannerQueue[0] ?? null,
              messages: state.messages.map((m) => (m.thread === activeThread && !m.read ? { ...m, read: true } : m)),
            }
          }),

        markThreadRead: (thread) =>
          set((state) => {
            const hasUnread = state.messages.some((m) => m.thread === thread && !m.read)
            const hasBanner = state.bannerQueue.some((b) => b.thread === thread)
            if (!hasUnread && !hasBanner) return state
            const bannerQueue = hasBanner ? state.bannerQueue.filter((b) => b.thread !== thread) : state.bannerQueue
            return {
              bannerQueue,
              banner: bannerQueue[0] ?? null,
              messages: hasUnread
                ? state.messages.map((m) => (m.thread === thread && !m.read ? { ...m, read: true } : m))
                : state.messages,
            }
          }),

        markAllRead: () =>
          set((state) => {
            const hasUnread = state.messages.some((m) => !m.read)
            if (!hasUnread && state.bannerQueue.length === 0) return state
            return {
              banner: null,
              bannerQueue: [],
              messages: hasUnread ? state.messages.map((m) => (m.read ? m : { ...m, read: true })) : state.messages,
            }
          }),

        dismissBanner: () =>
          set((state) => {
            if (state.bannerQueue.length === 0 && !state.banner) return state
            const bannerQueue = state.bannerQueue.slice(1)
            return { bannerQueue, banner: bannerQueue[0] ?? null }
          }),

        clearThread: (thread) =>
          set((state) => {
            const messages = state.messages.filter((m) => m.thread !== thread)
            const bannerQueue = state.bannerQueue.filter((b) => b.thread !== thread)
            return { messages, bannerQueue, banner: bannerQueue[0] ?? null }
          }),

        clearMessages: () => set({ messages: [], banner: null, bannerQueue: [] }),

        clearLogbook: () => set({ logbook: [], plannedRest: null }),

        setMessageActionState: (messageId, actionState) =>
          set((state) => {
            const idx = state.messages.findIndex((m) => m.id === messageId)
            if (idx < 0) return state
            const next = [...state.messages]
            next[idx] = { ...next[idx], actionState }
            return { messages: next }
          }),

        sendQuickReply: (thread, replyId, gameTime, strings, nowMs = Date.now()) => {
          const body = quickReplyText(replyId, strings)
          const id = nextMessageId(tracker, 'me')
          const msg: SimMessage = {
            id,
            thread,
            sender: 'me',
            body,
            gameTime,
            createdAt: nowMs,
            read: true,
            priority: 'normal',
            kind: 'quick_reply',
            alertTone: null,
            payload: { kind: 'quick_reply', replyId },
          }
          const gameDay = Math.max(0, Math.floor(gameTime / 1440))
          set((state) => {
            const messages = appendMessages(state.messages, [msg])
            if (replyId === 'plan_rest') {
              const plannedRest: PlannedRestNote = {
                gameDay,
                gameTime,
                note: body,
                createdAt: nowMs,
              }
              const logEntry: LogbookEntry = {
                id: nextMessageId(tracker, 'rest'),
                kind: 'rest_note',
                gameDay,
                gameTime,
                note: body,
              }
              return {
                messages,
                plannedRest,
                logbook: pruneLogbook(state.logbook, [logEntry]),
              }
            }
            return { messages }
          })
          return id
        },

        appendAutoReply: (thread, replyId, gameTime, strings, nowMs = Date.now()) => {
          const body = autoReplyText(replyId, strings)
          if (!body) return
          const msg: SimMessage = {
            id: nextMessageId(tracker, 'ack'),
            thread,
            sender: 'them',
            body,
            gameTime,
            createdAt: nowMs,
            read: true,
            priority: 'normal',
            kind: 'auto_ack',
            alertTone: null,
            payload: { kind: 'auto_ack', replyId },
          }
          set((state) => ({ messages: appendMessages(state.messages, [msg]) }))
        },

        ingestJob: (job, telemetry, clockShift, clockStyle, strings, options, nowMs = Date.now()) => {
          const newMessages = evaluateJobIngestion(tracker, job, telemetry, clockShift, clockStyle, strings, nowMs)
          commit(newMessages, [], strings, options, nowMs)
        },

        ingestTelemetry: (telemetry, job, clockShift, mph, strings, options, nowMs = Date.now()) => {
          const { messages, logs } = evaluateTelemetryIngestion(
            tracker,
            telemetry,
            job,
            clockShift,
            mph,
            strings,
            nowMs,
          )
          if (messages || logs) {
            commit(messages ?? [], logs ?? [], strings, options, nowMs)
          }
        },

        ingestWeather: (weather, telemetry, clockShift, strings, options, nowMs = Date.now()) => {
          const newMessages = evaluateWeatherIngestion(tracker, weather, telemetry, clockShift, strings, nowMs)
          commit(newMessages, [], strings, options, nowMs)
        },

        ingestGameplayEvent: (event, currentJob, telemetry, clockShift, mph, strings, options, nowMs = Date.now()) => {
          const { messages, logs } = evaluateGameplayEventIngestion(
            tracker,
            event,
            currentJob,
            telemetry,
            clockShift,
            mph,
            strings,
            nowMs,
          )
          commit(messages, logs, strings, options, nowMs)
        },

        ingestCompany: (company, telemetry, clockShift, mph, strings, options, nowMs = Date.now()) => {
          const newMessages = evaluateCompanyIngestion(tracker, company, telemetry, clockShift, mph, strings, nowMs)
          commit(newMessages, [], strings, options, nowMs)
        },

        ingestTruckersMp: (on, nearbyCount, telemetry, clockShift, strings, options, nowMs = Date.now()) => {
          const newMessages = evaluateTruckersMpIngestion(
            tracker,
            on,
            nearbyCount,
            telemetry,
            clockShift,
            strings,
            nowMs,
          )
          commit(newMessages, [], strings, options, nowMs)
        },
      }
    },
    {
      name: IS_DEMO ? 'westplay.simulation.demo' : 'westplay.simulation',
      // 2: Do Not Disturb defaults to enabled so new and upgraded installs start silent until toggled off.
      // 3: Structured message payloads, company channel, and persisted actionState (backward compatible with v2 plain text).
      version: 3,
      migrate: (stored, version) => {
        const kept = (stored ?? {}) as Partial<PersistedSimulation>
        if (version < 2) return { ...kept, dnd: true }
        return kept
      },
      storage: createJSONStorage(() => localStorage),
      partialize: (state): PersistedSimulation => ({
        messages: state.messages,
        logbook: state.logbook,
        plannedRest: state.plannedRest,
        activeThread: state.activeThread,
        dnd: state.dnd,
      }),
      merge: (stored, current) => ({
        ...current,
        ...sanitizeSimulation(stored as Partial<PersistedSimulation> | undefined),
      }),
    },
  ),
)

function sanitizeSimulation(stored: Partial<PersistedSimulation> | undefined): Partial<PersistedSimulation> {
  if (!stored) return {}
  const out: Partial<PersistedSimulation> = {}
  if (Array.isArray(stored.messages)) {
    out.messages = stored.messages
      .filter(
        (m): m is SimMessage =>
          Boolean(m) &&
          typeof m.id === 'string' &&
          typeof m.body === 'string' &&
          VALID_THREADS.has(m.thread) &&
          (m.sender === 'them' || m.sender === 'me'),
      )
      .slice(-MAX_MESSAGES_TOTAL)
  }
  if (Array.isArray(stored.logbook)) {
    out.logbook = stored.logbook.filter(
      (e): e is LogbookEntry =>
        Boolean(e) && typeof e.id === 'string' && typeof e.gameDay === 'number' && typeof e.kind === 'string',
    )
  }
  if (
    stored.plannedRest &&
    typeof stored.plannedRest.gameDay === 'number' &&
    typeof stored.plannedRest.note === 'string'
  ) {
    out.plannedRest = stored.plannedRest
  }
  if (typeof stored.activeThread === 'string' && VALID_THREADS.has(stored.activeThread)) {
    out.activeThread = stored.activeThread as ThreadId
  }
  if (typeof stored.dnd === 'boolean') {
    out.dnd = stored.dnd
  }
  return out
}

/** Shared React hook selector for the Messages unread badge. */
export function useMessagesUnreadCount(): number {
  return useSimulation((state) => countUnread(state.messages))
}
