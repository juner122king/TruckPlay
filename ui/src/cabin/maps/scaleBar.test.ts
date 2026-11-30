import { describe, expect, it } from 'vitest'
import { computeScaleBar } from './scaleBar'

describe('computeScaleBar', () => {
  it('picks readable metric scale steps that fit within the target pixel width', () => {
    const highway = computeScaleBar(15.5, false)
    expect(highway.label).toBe('100m')
    expect(highway.widthPx).toBeGreaterThanOrEqual(42)
    expect(highway.widthPx).toBeLessThanOrEqual(104)

    const regional = computeScaleBar(12, false)
    expect(regional.label).toBe('1km')
    expect(regional.widthPx).toBeGreaterThanOrEqual(42)
    expect(regional.widthPx).toBeLessThanOrEqual(104)

    const closeup = computeScaleBar(18.5, false)
    expect(closeup.label).toBe('20m')
    expect(closeup.widthPx).toBeGreaterThanOrEqual(42)
    expect(closeup.widthPx).toBeLessThanOrEqual(104)
  })

  it('picks readable imperial scale steps when profile uses miles', () => {
    const city = computeScaleBar(16, true)
    expect(city.label).toMatch(/ft$/)
    expect(city.widthPx).toBeGreaterThanOrEqual(42)
    expect(city.widthPx).toBeLessThanOrEqual(104)

    const wide = computeScaleBar(11, true)
    expect(wide.label).toMatch(/mi$/)
    expect(wide.widthPx).toBeGreaterThanOrEqual(42)
    expect(wide.widthPx).toBeLessThanOrEqual(104)
  })

  it('handles non-finite zoom values gracefully', () => {
    const fallback = computeScaleBar(Number.NaN, false)
    expect(fallback.label).toBe('200m')
    expect(fallback.widthPx).toBeGreaterThanOrEqual(42)
  })
})
