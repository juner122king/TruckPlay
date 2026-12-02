import { createContext, type CSSProperties, type RefObject, useContext, useEffect, useState } from 'react'
import { count, fill, type Words, wordsFor } from '../onboarding/words'
import { type GameInfo, gameRunning } from '../setup'
import { startedOver } from '../mapRound'
import type { MapStage } from '../useHostStatus'
import type { Banner } from './TruckScreen'

/* What the room's parts share that isn't a part: the language its words are in, a part's place in the order
   things arrive in, a headline's letters, a banner from a note, and the hooks for the game and sign-ins. */

/** The language a room's words are in, and its Back button's name. */
export const RoomText = createContext<{ locale: string; back: string }>({ locale: 'en-US', back: 'Back' })

export const n = (place: number) => ({ '--n': place }) as CSSProperties

const segmenterCache = new Map<string, Intl.Segmenter>()
const mediumDateFormatCache = new Map<string, Intl.DateTimeFormat>()
const numberFormatCache = new Map<string, Intl.NumberFormat>()

/** Cached `Intl.Segmenter` by `(locale, granularity)` so headlines and sentences don't reconstruct ICU instances per render. */
export function getSegmenter(locale: string, granularity: 'grapheme' | 'word' | 'sentence'): Intl.Segmenter {
  const key = `${locale}|${granularity}`
  let segmenter = segmenterCache.get(key)
  if (!segmenter) {
    segmenter = new Intl.Segmenter(locale, { granularity })
    segmenterCache.set(key, segmenter)
  }
  return segmenter
}

/** Cached `Intl.DateTimeFormat(locale, { dateStyle: 'medium' })`. */
export function getMediumDateFormat(locale: string): Intl.DateTimeFormat {
  let formatter = mediumDateFormatCache.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
    mediumDateFormatCache.set(locale, formatter)
  }
  return formatter
}

/** Cached `Intl.NumberFormat` by `(locale, cacheKey)`. */
export function getNumberFormat(
  locale: string,
  cacheKey = 'default',
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const key = `${locale}|${cacheKey}`
  let formatter = numberFormatCache.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options)
    numberFormatCache.set(key, formatter)
  }
  return formatter
}

/** A headline's words (each kept whole on a line) and their letters (as the language writes them: a letter
 * with its marks is one), with where each word's letters start in the whole. Words where the language has
 * them: Japanese and Chinese, without spaces, are split where a line may break. */
export function headline(title: string, locale: string): { letters: string[]; start: number }[] {
  const graphemeSegmenter = getSegmenter(locale, 'grapheme')
  const wordSegmenter = getSegmenter(locale, 'word')
  const words: { letters: string[]; start: number }[] = []
  let start = 0
  for (const { segment } of wordSegmenter.segment(title)) {
    const parts: string[] = []
    for (const part of graphemeSegmenter.segment(segment)) parts.push(part.segment)
    // Spaces and punctuation go with the word before them (no line starts with them).
    if (words.length && !/\p{L}|\p{N}/u.test(segment)) {
      words[words.length - 1].letters.push(...parts)
    } else {
      words.push({ letters: parts, start })
    }
    start += parts.length
  }
  return words
}

/** A banner on the screen from a note's words. */
export function banner(note: { title: string; text: string }, busy = false): Banner {
  return { title: note.title, detail: note.text, busy }
}

/** Normalized tilt coordinates (`-1` to `1`) for a pointer inside `box`. */
export function computeTilt(
  clientX: number,
  clientY: number,
  box: { left: number; top: number; width: number; height: number },
): { x: string; y: string } | null {
  if (box.width <= 0 || box.height <= 0) return null
  return {
    x: (((clientX - box.left) / box.width) * 2 - 1).toFixed(3),
    y: (((clientY - box.top) / box.height) * 2 - 1).toFixed(3),
  }
}

/**
 * Turns `.ts-tilt` gently towards the pointer without forcing layout or root-tree style invalidation:
 * caches `root` dimensions via `ResizeObserver`, attaches a passive `pointermove` listener throttled with
 * `requestAnimationFrame`, and writes `--tilt-x`/`--tilt-y` directly to `.ts-tilt` with zero React re-renders.
 */
export function useTilt(root: RefObject<HTMLElement | null>, disabled = false): void {
  useEffect(() => {
    const el = root.current
    if (!el || disabled) return
    let box = { left: 0, top: 0, width: 0, height: 0 }
    let tiltEl: HTMLElement | null = null
    let pending: { x: number; y: number } | null = null
    let raf = 0

    const measure = () => {
      const rect = el.getBoundingClientRect()
      box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    }
    measure()

    const flush = () => {
      raf = 0
      const point = pending
      pending = null
      if (!point) return
      if (!tiltEl || !tiltEl.isConnected) {
        tiltEl = el.querySelector<HTMLElement>('.ts-tilt')
      }
      if (!tiltEl) return
      const values = computeTilt(point.x, point.y, box)
      if (!values) return
      tiltEl.style.setProperty('--tilt-x', values.x)
      tiltEl.style.setProperty('--tilt-y', values.y)
    }

    const onPointerMove = (event: PointerEvent) => {
      pending = { x: event.clientX, y: event.clientY }
      if (!raf) raf = requestAnimationFrame(flush)
    }

    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(el)
    window.addEventListener('resize', measure)
    el.addEventListener('pointermove', onPointerMove, { passive: true })
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      el.removeEventListener('pointermove', onPointerMove)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [root, disabled])
}

/** Whether the game is running, looked at every couple of seconds while the window is visible. */
export function useGameRunning(enabled = true): boolean | null {
  const [running, setRunning] = useState<boolean | null>(null)
  useEffect(() => {
    if (!enabled) return
    let active = true
    let timer: number | undefined
    const look = () => {
      if (document.visibilityState === 'hidden') return
      gameRunning().then((now) => active && setRunning(now))
    }
    const sync = () => {
      if (document.visibilityState === 'hidden') {
        if (timer !== undefined) {
          window.clearInterval(timer)
          timer = undefined
        }
        return
      }
      look()
      if (timer === undefined) {
        timer = window.setInterval(look, 2000)
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', sync)
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [enabled])
  return running
}

/** How long a sign-out has to be done before its button can be pressed again (it failed, or took too long). */
export const SIGN_OUT_WAIT = 20000

/**
 * A sign-out under way: it takes a while (the service's page loads again, signed out), so its button shows
 * it's working, and can't be pressed again, until the service says it's signed out, or `SIGN_OUT_WAIT`
 * passes (then it can be tried again).
 */
export function useSignOut(signedIn: boolean, signOut: () => Promise<void>): { signingOut: boolean; start(): void } {
  const [signingOut, setSigningOut] = useState(false)
  // Signed out: done.
  if (signingOut && !signedIn) setSigningOut(false)
  useEffect(() => {
    if (!signingOut) return
    const timer = window.setTimeout(() => setSigningOut(false), SIGN_OUT_WAIT)
    return () => window.clearTimeout(timer)
  }, [signingOut])
  return {
    signingOut,
    start: () => {
      setSigningOut(true)
      signOut().catch(() => setSigningOut(false))
    },
  }
}

/** The onboarding's words, and their language's game code (`tr_tr`). */
export const WordsContext = createContext<{ words: Words; code: string }>({ words: wordsFor('en_us'), code: 'en_us' })

export function useWords(): Words {
  return useContext(WordsContext).words
}

/** How far (0 to 1) the shown progress may glide past the builder's last word. */
const GLIDE_AHEAD = 0.03

/** Each stage's end, as the builder shares a build out (crates/mapdata/src/export.rs `share`: `READING`, `TILES`,
 * `SAVING`), and about how long it takes (the base map, normal effort, 2026-11-12). */
export const MAP_STAGES: { stage: MapStage; ends: number; seconds: number }[] = [
  { stage: 'reading', ends: 0.03, seconds: 12 },
  { stage: 'drawing', ends: 0.881, seconds: 290 },
  { stage: 'tiles', ends: 0.996, seconds: 40 },
  { stage: 'saving', ends: 1, seconds: 1 },
]

/**
 * How far the build is, to show: the builder says where each stage starts, and between those the share
 * glides on at the pace a stage takes, slowing as it goes; it never reaches the next stage before the
 * builder does. `build` names the build shown: another one starts again from where it is (the maps made one
 * after another), as the same one does when the builder's word goes back (it started over: `startedOver`).
 */
export function useGlidingProgress(done: number | null, stage: MapStage | null, build: string | null = null): number {
  const [shown, setShown] = useState(done ?? 0)
  const [following, setFollowing] = useState(build)
  const [last, setLast] = useState(done)
  if (build !== following) {
    setFollowing(build)
    setShown(done ?? 0)
  }
  if (done !== last) {
    setLast(done)
    if (startedOver(last, done)) setShown(done ?? 0)
  }
  useEffect(() => {
    if (done === null || stage === null) return
    const { ends, seconds } = MAP_STAGES.find((known) => known.stage === stage) ?? MAP_STAGES[0]
    // Toward the stage's end, but never more than a few points past what the builder last said (a long
    // stretch between its words had it race far ahead, 2026-10-21).
    const ceiling = Math.min(done + GLIDE_AHEAD, done + (ends - done) * 0.94)
    // Each 200 ms, a share of what's left: 95% of the way in about the stage's time.
    const rate = 1 - Math.exp(-0.2 / (seconds / 3))
    let timer: number | undefined
    const tick = () => {
      setShown((now) => {
        const base = Math.max(now, done)
        const left = ceiling - base
        if (left <= 1e-6) return base === now ? now : base
        return base + left * rate
      })
    }
    const sync = () => {
      if (document.visibilityState === 'hidden') {
        if (timer !== undefined) {
          window.clearInterval(timer)
          timer = undefined
        }
        return
      }
      if (timer === undefined) {
        timer = window.setInterval(tick, 200)
      }
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [done, stage])
  return Math.max(shown, done ?? 0)
}

export function gameSummary(words: Words, game: GameInfo): string {
  const { summary } = words
  const version = game.version ? fill(summary.version, { version: game.version }) : summary.versionUnknown
  return `${version} · ${summary[game.foundBy]} · ${count(words, summary.dlcs, game.dlcs)}`
}

/** An error from setup, in the player's language if it's one setup names (`notTheGame`…). */
export function explain(words: Words, error: unknown): string {
  const text = String(error)
  const known: Record<string, string> = {
    notTheGame: words.game.notTheGame,
    gameGone: words.game.gameGone,
    noPlugin: words.install.noPlugin,
    noDocuments: words.install.noDocuments,
  }
  return known[text] ?? text
}
