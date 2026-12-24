import { beforeEach, describe, expect, it } from 'vitest'
import type { Destination } from '../../maps/places'
import {
  computeFleetCapacity,
  computeOfferDiscount,
  createPreviewUsedTruckCompany,
  DEFAULT_USED_FILTER,
  evaluateAiDriverFit,
  filterAndSortUsedTrucks,
  findMatchingDealer,
  formatCompactDuration,
  resolveOfferStars,
  useUsedTrucks,
} from './usedTrucks'

describe('usedTrucks helpers & store', () => {
  beforeEach(() => {
    useUsedTrucks.setState({ watchlist: {}, compareIds: [], pendingTab: null, pendingOfferId: null })
  })

  it('computes fleet garage capacity across status tiers', () => {
    const company = createPreviewUsedTruckCompany(false)
    // Berlin status 3 (5 bays, 4 occupied) + Hamburg status 2 (3 bays, 3 occupied)
    expect(computeFleetCapacity(company)).toEqual({
      totalSlots: 8,
      occupiedSlots: 7,
      freeSlots: 1,
      garageCount: 2,
    })
  })

  it('calculates relative discount vs new reference price only when cheaper', () => {
    const company = createPreviewUsedTruckCompany(false)
    const scania = company.usedTrucks[0]
    expect(computeOfferDiscount(scania)).toEqual({
      referencePrice: 178_500,
      savings: 89_100,
      percent: 50,
    })
    const modTruck = company.usedTrucks.find((o) => o.id === 'offer.mod.kw900')!
    expect(computeOfferDiscount(modTruck)).toBeNull()
  })

  it('evaluates AI driver suitability and condition stars', () => {
    const company = createPreviewUsedTruckCompany(false)
    const scania = company.usedTrucks.find((o) => o.id === 'offer.scania.s730')!
    const man = company.usedTrucks.find((o) => o.id === 'offer.man.tgx')!
    const iveco = company.usedTrucks.find((o) => o.id === 'offer.iveco.hiway')!
    expect(evaluateAiDriverFit(scania)).toBe('suitable')
    expect(evaluateAiDriverFit(man)).toBe('caution')
    expect(evaluateAiDriverFit(iveco)).toBe('unsuitable')
    expect(
      resolveOfferStars({ id: 'x', model: 'daf.2021', price: 80000, odometerKm: 50000, wear: 0.05 }),
    ).toBeGreaterThanOrEqual(4)
  })

  it('filters and sorts offers by condition, affordability, brand, and watchlist', () => {
    const company = createPreviewUsedTruckCompany(false)
    const affordable = filterAndSortUsedTrucks(
      company.usedTrucks,
      { ...DEFAULT_USED_FILTER, affordableOnly: true, sortBy: 'price' },
      { balance: 96_500, watchlist: {}, currentGameTime: 3780 },
    )
    expect(affordable.every((o) => o.price <= 96_500)).toBe(true)
    expect(affordable[0].price).toBeLessThanOrEqual(affordable[affordable.length - 1].price)

    const fourPlus = filterAndSortUsedTrucks(
      company.usedTrucks,
      { ...DEFAULT_USED_FILTER, minCondition: '4plus' },
      { balance: 96_500, watchlist: {}, currentGameTime: 3780 },
    )
    expect(fourPlus.every((o) => resolveOfferStars(o) >= 4)).toBe(true)

    const target = company.usedTrucks[1]
    useUsedTrucks.getState().toggleWatch(target)
    const watched = filterAndSortUsedTrucks(
      company.usedTrucks,
      { ...DEFAULT_USED_FILTER, watchlistOnly: true },
      { balance: 96_500, watchlist: useUsedTrucks.getState().watchlist, currentGameTime: 3780 },
    )
    expect(watched.map((o) => o.id)).toEqual([target.id])
  })

  it('matches closest dealer of the same brand and falls back to nearest overall', () => {
    const company = createPreviewUsedTruckCompany(false)
    const scania = company.usedTrucks.find((o) => o.id === 'offer.scania.s730')!
    const places: Destination[] = [
      { kind: 'dealer', name: 'DAF', at: [1.0, 1.0], node: 'n-daf' },
      { kind: 'dealer', name: 'SCANIA', at: [2.0, 2.0], node: 'n-scania' },
    ]
    const matched = findMatchingDealer(places, scania, [0.9, 0.9])
    expect(matched?.matchedBrand).toBe(true)
    expect(matched?.place.node).toBe('n-scania')

    const modTruck = company.usedTrucks.find((o) => o.id === 'offer.mod.kw900')!
    const fallback = findMatchingDealer(places, modTruck, [0.9, 0.9])
    expect(fallback?.matchedBrand).toBe(false)
    expect(fallback?.place.node).toBe('n-daf')
  })

  it('caps compare list at 2 and supports one-shot deep-link navigation', () => {
    const store = useUsedTrucks.getState()
    store.toggleCompare('a')
    store.toggleCompare('b')
    store.toggleCompare('c')
    expect(useUsedTrucks.getState().compareIds).toEqual(['b', 'c'])

    store.setPendingNavigation('used', 'offer.scania.s730')
    expect(useUsedTrucks.getState().consumePendingNavigation()).toEqual({
      tab: 'used',
      offerId: 'offer.scania.s730',
    })
    expect(useUsedTrucks.getState().consumePendingNavigation()).toEqual({
      tab: null,
      offerId: null,
    })
  })

  it('formats remaining offer durations concisely without noisy zero segments', () => {
    expect(formatCompactDuration(1440, false)).toBe('1d')
    expect(formatCompactDuration(2160, false)).toBe('1d 12h')
    expect(formatCompactDuration(900, false)).toBe('15h')
    expect(formatCompactDuration(230, false)).toBe('3h 50m')
    expect(formatCompactDuration(1440, true)).toBe('1天')
    expect(formatCompactDuration(2160, true)).toBe('1天12小时')
  })
})
