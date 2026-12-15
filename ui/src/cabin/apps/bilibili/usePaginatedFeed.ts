import { type UIEvent, useCallback, useEffect, useRef, useState } from 'react'
import type { BilibiliAnswers } from '../../../shared/host'
import { ask } from './bilibili'
import type { BilibiliQuestion } from '../../../shared/host'

export type FeedStatus = 'loading' | 'done' | 'failed'

const MAX_FEED_ITEMS = 200

interface UsePaginatedFeedOptions<T> {
  /** Build the host query for `page` (1-indexed). */
  question: (page: number) => BilibiliQuestion
  /** Extract list items from the host answer. */
  extract: (answer: BilibiliAnswers) => T[] | undefined
  /** Unique key per item for cross-page deduplication. */
  getKey: (item: T) => string | number
  /** Key identifying the current feed query; changing it resets list and reloads from page 1. */
  resetKey: string
  /** Optional refresh counter; incrementing smoothly scrolls back to top. */
  refreshKey?: number
  /** Optional callback for side data returned alongside items (e.g. channel metadata, following live rooms). */
  onAnswer?: (answer: BilibiliAnswers, page: number) => void
}

/**
 * Shared paginated feed loader with stale-request cancellation, cross-page deduplication,
 * refresh-to-top, and unified near-end scroll triggering.
 */
export function usePaginatedFeed<T>({
  question,
  extract,
  getKey,
  resetKey,
  refreshKey = 0,
  onAnswer,
}: UsePaginatedFeedOptions<T>) {
  const feedKey = `${resetKey}:${refreshKey}`
  const [state, setState] = useState<{
    key: string
    items: T[]
    page: number
    hasMore: boolean
    status: FeedStatus
  }>({ key: feedKey, items: [], page: 1, hasMore: true, status: 'loading' })

  if (state.key !== feedKey) {
    setState({ key: feedKey, items: [], page: 1, hasMore: true, status: 'loading' })
  }

  const reqSeq = useRef(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const handlersRef = useRef({ question, extract, getKey, onAnswer })

  useEffect(() => {
    handlersRef.current = { question, extract, getKey, onAnswer }
  }, [question, extract, getKey, onAnswer])

  const fetchPage = useCallback(
    (nextPage: number) => {
      const reqId = ++reqSeq.current
      setState((prev) => ({ ...prev, key: feedKey, status: 'loading' }))
      ask(handlersRef.current.question(nextPage)).then((answer) => {
        if (reqId !== reqSeq.current) return
        if (answer.failed) {
          setState((prev) => ({ ...prev, status: 'failed' }))
          return
        }
        handlersRef.current.onAnswer?.(answer, nextPage)
        const incoming = handlersRef.current.extract(answer)
        setState((prev) => {
          let nextItems = prev.items
          if (incoming) {
            if (nextPage === 1) {
              nextItems = incoming.slice(0, MAX_FEED_ITEMS)
            } else {
              const seen = new Set(prev.items.map((item) => handlersRef.current.getKey(item)))
              const added = incoming.filter((item) => !seen.has(handlersRef.current.getKey(item)))
              nextItems = [...prev.items, ...added].slice(0, MAX_FEED_ITEMS)
            }
          }
          return {
            key: feedKey,
            items: nextItems,
            page: nextPage,
            hasMore: Boolean(answer.hasMore) && nextItems.length < MAX_FEED_ITEMS,
            status: 'done',
          }
        })
      })
    },
    [feedKey],
  )

  useEffect(() => {
    let cancelled = false
    const reqId = ++reqSeq.current
    if (refreshKey > 0) {
      scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    } else {
      scrollRef.current?.scrollTo({ top: 0, behavior: 'instant' })
    }
    ask(handlersRef.current.question(1)).then((answer) => {
      if (cancelled || reqId !== reqSeq.current) return
      if (answer.failed) {
        setState((prev) => ({ ...prev, key: feedKey, status: 'failed' }))
        return
      }
      handlersRef.current.onAnswer?.(answer, 1)
      const incoming = handlersRef.current.extract(answer)
      const nextItems = (incoming ?? []).slice(0, MAX_FEED_ITEMS)
      setState({
        key: feedKey,
        items: nextItems,
        page: 1,
        hasMore: Boolean(answer.hasMore) && nextItems.length < MAX_FEED_ITEMS,
        status: 'done',
      })
    })
    return () => {
      cancelled = true
    }
  }, [feedKey, refreshKey])

  const onScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      if (!state.hasMore || state.status !== 'done') return
      const el = event.currentTarget
      if (el.scrollTop + el.clientHeight > el.scrollHeight - el.clientHeight * 0.8) {
        fetchPage(state.page + 1)
      }
    },
    [state.hasMore, state.status, state.page, fetchPage],
  )

  const retry = useCallback(() => {
    fetchPage(state.items.length > 0 ? state.page + 1 : 1)
  }, [fetchPage, state.items.length, state.page])

  const reload = useCallback(() => {
    fetchPage(1)
  }, [fetchPage])

  return {
    items: state.items,
    page: state.page,
    hasMore: state.hasMore,
    status: state.status,
    scrollRef,
    onScroll,
    retry,
    reload,
  }
}
