import { type UIEvent, useCallback, useEffect, useRef, useState } from 'react'
import type { BilibiliAnswers, BilibiliQuestion } from '../../../shared/host'
import { ask } from './bridge'

export type FeedStatus = 'loading' | 'done' | 'failed'

const MAX_FEED_ITEMS = 120
const MAX_CACHE_ENTRIES = 24
const CACHE_TTL_MS = 3 * 60 * 1000

interface CachedFeed<T> {
  items: T[]
  page: number
  hasMore: boolean
  refreshKey: number
  cachedAt: number
  lastAnswer?: BilibiliAnswers
}

const feedCache = new Map<string, CachedFeed<unknown>>()

export function clearFeedCache(): void {
  feedCache.clear()
}

function readCache<T>(resetKey: string, refreshKey: number): CachedFeed<T> | null {
  const entry = feedCache.get(resetKey) as CachedFeed<T> | undefined
  if (!entry) return null
  if (entry.refreshKey !== refreshKey) return null
  if (Date.now() - entry.cachedAt > CACHE_TTL_MS) {
    feedCache.delete(resetKey)
    return null
  }
  // Touch LRU order
  feedCache.delete(resetKey)
  feedCache.set(resetKey, entry)
  return entry
}

function writeCache<T>(resetKey: string, entry: CachedFeed<T>): void {
  feedCache.delete(resetKey)
  feedCache.set(resetKey, entry)
  while (feedCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = feedCache.keys().next().value
    if (oldestKey !== undefined) feedCache.delete(oldestKey)
    else break
  }
}

interface UsePaginatedFeedOptions<T> {
  /** Build the host query for `page` (1-indexed). */
  question: (page: number) => BilibiliQuestion
  /** Extract list items from the host answer. */
  extract: (answer: BilibiliAnswers) => T[] | undefined
  /** Unique key per item for cross-page deduplication. */
  getKey: (item: T) => string | number
  /** Key identifying the current feed query; changing it resets list and reloads or restores from cache. */
  resetKey: string
  /** Optional refresh counter; incrementing bypasses cache and smoothly scrolls back to top. */
  refreshKey?: number
  /** Optional callback for side data returned alongside items (e.g. channel metadata, folders, following live rooms). */
  onAnswer?: (answer: BilibiliAnswers, page: number) => void
  /** Set false to disable in-memory reuse across mounts/sub-tab switches (default true). */
  cacheable?: boolean
}

interface FeedState<T> {
  key: string
  items: T[]
  page: number
  hasMore: boolean
  status: FeedStatus
}

function initialStateFor<T>(resetKey: string, refreshKey: number, cacheable: boolean): FeedState<T> {
  const feedKey = `${resetKey}:${refreshKey}`
  const cached = cacheable ? readCache<T>(resetKey, refreshKey) : null
  if (cached) {
    return {
      key: feedKey,
      items: cached.items,
      page: cached.page,
      hasMore: cached.hasMore,
      status: 'done',
    }
  }
  return { key: feedKey, items: [], page: 1, hasMore: true, status: 'loading' }
}

/**
 * Shared paginated feed loader with LRU sub-tab memory caching, stale-request cancellation,
 * cross-page deduplication, refresh-to-top, and unified near-end scroll triggering.
 */
export function usePaginatedFeed<T>({
  question,
  extract,
  getKey,
  resetKey,
  refreshKey = 0,
  onAnswer,
  cacheable = true,
}: UsePaginatedFeedOptions<T>) {
  const feedKey = `${resetKey}:${refreshKey}`
  const [state, setState] = useState<FeedState<T>>(() => initialStateFor<T>(resetKey, refreshKey, cacheable))

  const reqSeq = useRef(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const handlersRef = useRef({ question, extract, getKey, onAnswer })

  useEffect(() => {
    handlersRef.current = { question, extract, getKey, onAnswer }
  }, [question, extract, getKey, onAnswer])

  const activeState: FeedState<T> = state.key === feedKey ? state : initialStateFor<T>(resetKey, refreshKey, cacheable)

  const fetchPage = useCallback(
    (nextPage: number) => {
      const reqId = ++reqSeq.current
      setState((prev) => ({
        ...(prev.key === feedKey ? prev : { key: feedKey, items: [], page: 1, hasMore: true }),
        key: feedKey,
        status: 'loading',
      }))
      ask(handlersRef.current.question(nextPage)).then((answer) => {
        if (reqId !== reqSeq.current) return
        if (answer.failed) {
          setState((prev) => ({
            ...(prev.key === feedKey ? prev : { key: feedKey, items: [], page: 1, hasMore: true }),
            key: feedKey,
            status: 'failed',
          }))
          return
        }
        handlersRef.current.onAnswer?.(answer, nextPage)
        const incoming = handlersRef.current.extract(answer)
        setState((prev) => {
          const baseItems = prev.key === feedKey ? prev.items : []
          let nextItems = baseItems
          if (incoming) {
            if (nextPage === 1) {
              nextItems = incoming.slice(0, MAX_FEED_ITEMS)
            } else {
              const seen = new Set(baseItems.map((item) => handlersRef.current.getKey(item)))
              const added = incoming.filter((item) => !seen.has(handlersRef.current.getKey(item)))
              nextItems = [...baseItems, ...added].slice(0, MAX_FEED_ITEMS)
            }
          }
          const nextHasMore = Boolean(answer.hasMore) && nextItems.length < MAX_FEED_ITEMS
          if (cacheable) {
            writeCache(resetKey, {
              items: nextItems,
              page: nextPage,
              hasMore: nextHasMore,
              refreshKey,
              cachedAt: Date.now(),
              lastAnswer: nextPage === 1 ? answer : readCache<T>(resetKey, refreshKey)?.lastAnswer,
            })
          }
          return {
            key: feedKey,
            items: nextItems,
            page: nextPage,
            hasMore: nextHasMore,
            status: 'done',
          }
        })
      })
    },
    [cacheable, feedKey, refreshKey, resetKey],
  )

  useEffect(() => {
    let cancelled = false
    const reqId = ++reqSeq.current
    const cached = cacheable ? readCache<T>(resetKey, refreshKey) : null
    if (cached) {
      setState({
        key: feedKey,
        items: cached.items,
        page: cached.page,
        hasMore: cached.hasMore,
        status: 'done',
      })
      if (cached.lastAnswer) {
        handlersRef.current.onAnswer?.(cached.lastAnswer, 1)
      }
      return
    }

    setState({ key: feedKey, items: [], page: 1, hasMore: true, status: 'loading' })
    if (refreshKey > 0) {
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    } else {
      scrollRef.current?.scrollTo({ top: 0, behavior: 'instant' })
    }

    ask(handlersRef.current.question(1)).then((answer) => {
      if (cancelled || reqId !== reqSeq.current) return
      if (answer.failed) {
        setState({ key: feedKey, items: [], page: 1, hasMore: true, status: 'failed' })
        return
      }
      handlersRef.current.onAnswer?.(answer, 1)
      const incoming = handlersRef.current.extract(answer)
      const nextItems = (incoming ?? []).slice(0, MAX_FEED_ITEMS)
      const nextHasMore = Boolean(answer.hasMore) && nextItems.length < MAX_FEED_ITEMS
      if (cacheable) {
        writeCache(resetKey, {
          items: nextItems,
          page: 1,
          hasMore: nextHasMore,
          refreshKey,
          cachedAt: Date.now(),
          lastAnswer: answer,
        })
      }
      setState({
        key: feedKey,
        items: nextItems,
        page: 1,
        hasMore: nextHasMore,
        status: 'done',
      })
    })
    return () => {
      cancelled = true
    }
  }, [cacheable, feedKey, refreshKey, resetKey])

  const onScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      if (!activeState.hasMore || activeState.status !== 'done') return
      const el = event.currentTarget
      if (el.scrollTop + el.clientHeight > el.scrollHeight - el.clientHeight * 0.8) {
        fetchPage(activeState.page + 1)
      }
    },
    [activeState.hasMore, activeState.status, activeState.page, fetchPage],
  )

  const retry = useCallback(() => {
    fetchPage(activeState.items.length > 0 ? activeState.page + 1 : 1)
  }, [fetchPage, activeState.items.length, activeState.page])

  const reload = useCallback(() => {
    feedCache.delete(resetKey)
    fetchPage(1)
  }, [fetchPage, resetKey])

  return {
    items: activeState.items,
    page: activeState.page,
    hasMore: activeState.hasMore,
    status: activeState.status,
    scrollRef,
    onScroll,
    retry,
    reload,
  }
}
