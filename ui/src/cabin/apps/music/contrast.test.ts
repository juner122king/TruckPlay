import { describe, expect, it } from 'vitest'
import {
  _clearPixelCache,
  _pixelCacheStats,
  _touchPixelCacheEntry,
  coverLookFromColor,
  coverLookFromRgb,
  DARK,
  GLASS_LIGHT,
  goesLight,
  LIGHT,
  lightness,
  luminance,
  MAX_PIXEL_CACHE,
  SCROLL_THROTTLE_MS,
  wordsOver,
  wordsOverColor,
} from './contrast'

describe('the glass bar over light things', () => {
  it('reads colours', () => {
    expect(luminance('#000000')).toBe(0)
    expect(luminance('#fff')).toBeCloseTo(1)
    expect(luminance('rgb(11 11 13)')).toBeLessThan(0.01)
    expect(luminance('rgb(255, 255, 255)')).toBeCloseTo(1)
    expect(luminance('not a colour')).toBeNull()
  })

  it('goes dark over light covers, not over the dark page or a dark cover', () => {
    const peach = luminance('#f4c7a8')!
    const page = luminance('#0b0b0d')!
    // Light covers under half the bar or more: dark words.
    expect(goesLight(lightness([peach, peach, peach, peach, page, page, page]), false)).toBe(true)
    expect(goesLight(lightness([page, page, page, page, page, page, page]), false)).toBe(false)
    const red = luminance('#8a1c22')!
    expect(goesLight(lightness([red, red, red, red, red, red, red]), false)).toBe(false)
    expect(lightness([])).toBe(0)
  })

  it('accounts for light-mode glass opacity when evaluating dark or mid-tone backdrops', () => {
    const slate = luminance('#3b5fc0')!
    expect(goesLight(lightness([slate, slate, slate, slate]), false)).toBe(false)
    // Through light-mode 42% white glass, mid-dark covers become bright enough to require dark ink.
    expect(goesLight(lightness([slate, slate, slate, slate], GLASS_LIGHT), false)).toBe(true)
  })

  it('changes only past the other edge, never flickering between', () => {
    const between = (LIGHT + DARK) / 2
    expect(goesLight(between, false)).toBe(false)
    expect(goesLight(between, true)).toBe(true)
    expect(goesLight(LIGHT + 0.01, false)).toBe(true)
    expect(goesLight(DARK - 0.01, true)).toBe(false)
  })
})

describe('wordsOver', () => {
  // Now Playing's backdrop in the dark look: the cover under a 42% black veil.
  const veiled = { cover: 0.58, rest: [0, 0, 0] as [number, number, number] }
  const whitened = { cover: 0.55, rest: [255, 255, 255] as [number, number, number] }

  it('takes dark words over a light cover in the dark look, the backdrop as it is', () => {
    expect(wordsOver([235, 240, 245], 'dark', veiled)).toBe('light')
    expect(wordsOver([200, 220, 240], 'dark', veiled)).toBe('light')
  })

  it("keeps the look's own words where they read", () => {
    expect(wordsOver([40, 30, 60], 'dark', veiled)).toBe('dark')
    expect(wordsOver([128, 128, 128], 'dark', veiled)).toBe('dark')
    expect(wordsOver([30, 30, 30], 'light', whitened)).toBe('light')
  })
})

describe('wordsOverColor', () => {
  it('picks white text on dark cover colours and dark text on light cover colours', () => {
    expect(wordsOverColor('#1f4e8c', 'dark')).toBe('dark')
    expect(wordsOverColor('#1f4e8c', 'light')).toBe('dark')
    expect(wordsOverColor('#f2ece1', 'dark')).toBe('light')
    expect(wordsOverColor('#e8c84a', 'dark')).toBe('light')
    expect(wordsOverColor('#e8c84a', 'light')).toBe('light')
    expect(wordsOverColor('#c8361f', 'light')).toBe('dark')
  })

  it('falls back to the appearance when the colour cannot be parsed', () => {
    expect(wordsOverColor('invalid', 'dark')).toBe('dark')
    expect(wordsOverColor('invalid', 'light')).toBe('light')
  })
})

describe('coverLook (Now Playing independent of cab appearance)', () => {
  it('treats dark covers as dark (white ink) and light covers as light (dark ink)', () => {
    expect(coverLookFromRgb([18, 22, 34])).toBe('dark')
    expect(coverLookFromRgb([120, 24, 30])).toBe('dark')
    expect(coverLookFromRgb([245, 240, 232])).toBe('light')
    expect(coverLookFromRgb([210, 225, 240])).toBe('light')
    expect(coverLookFromColor('#1f4e8c')).toBe('dark')
    expect(coverLookFromColor('#f4ede1')).toBe('light')
    expect(coverLookFromColor('invalid')).toBe('dark')
  })

  it('throttles scroll backdrop sampling to at most 10 times per second', () => {
    expect(SCROLL_THROTTLE_MS).toBe(100)
  })

  it('caps the pixel and reading caches with bounded LRU eviction', () => {
    _clearPixelCache()
    for (let i = 0; i < MAX_PIXEL_CACHE + 64; i++) {
      _touchPixelCacheEntry(`https://example.invalid/art-${i}.jpg`)
    }
    const stats = _pixelCacheStats()
    expect(stats.pixels).toBe(MAX_PIXEL_CACHE)
    expect(stats.reading).toBe(MAX_PIXEL_CACHE)
    _clearPixelCache()
  })
})
