import { describe, expect, it } from 'vitest'
import type { JobMarketOffer, JobMarketSnapshot, PayoutBreakdown } from '../../../shared/host'
import type { Destination } from '../../maps/places'
import { toLngLat } from '../../maps/projection'
import {
  computeMarketView,
  countActiveSheetFilters,
  createPreviewJobMarket,
  DEFAULT_MARKET_FILTER,
  defaultDirectionForSort,
  formatMarketDistance,
  formatMarketRate,
  formatRadiusChip,
  indexMarketPlaces,
  type MarketFilterState,
  matchPickupPlace,
} from './market'

function makeBreakdown(total: number, distKm: number): PayoutBreakdown {
  return {
    fixedRevenue: 600,
    baseRevenue: Math.max(0, total - 600),
    levelBonus: 0,
    skillBonus: 0,
    urgencyBonus: 0,
    totalReward: total,
    unitPricePerKm: Math.round((total / Math.max(1, distKm)) * 10) / 10,
  }
}

function makeOffer(overrides: Partial<JobMarketOffer> & { id: string }): JobMarketOffer {
  const distanceKm = overrides.distanceKm ?? 500
  const freight = overrides.freight ?? makeBreakdown(20_000, distanceKm)
  return {
    sourceCompanyId: 'itcc',
    sourceCompanyName: 'ITCC',
    sourceCityId: 'berlin',
    sourceCityName: '柏林',
    sourceCityNative: 'Berlin',
    destCompanyId: 'eurogoodies',
    destCompanyName: 'EuroGoodies',
    destCityId: 'hamburg',
    destCityName: '汉堡',
    destCityNative: 'Hamburg',
    cargoId: 'medical_eq',
    cargoName: '医疗设备',
    cargoMassKg: 10_000,
    unitsCount: 25,
    distanceKm,
    urgency: 0,
    expirationTime: 20_000,
    ferryTime: 0,
    ferryPrice: 0,
    adrClass: 0,
    fragile: false,
    valuable: false,
    heavy: false,
    overweight: false,
    isArticulated: false,
    hasCompanyTruck: true,
    companyTruck: 'scania_4x2',
    trailerDefinition: null,
    sourceDiscovered: true,
    skillUnlocked: true,
    estimated: false,
    freight,
    quick: makeBreakdown(Math.round(freight.totalReward * 0.72), distanceKm),
    ...overrides,
  }
}

function makeSnapshot(offers: JobMarketOffer[], saveGameTime = 10_000): JobMarketSnapshot {
  return {
    saveTimestampMs: 1_700_000_000_000,
    saveGameTime,
    saveSlot: 'quicksave',
    quickSaveBound: true,
    quickSaveKeyLabel: 'F5',
    playerLevel: 20,
    skills: {
      experiencePoints: 50_000,
      adr: 63,
      longDist: 6,
      heavy: 5,
      fragile: 4,
      urgent: 4,
      mechanical: 3,
    },
    offers,
  }
}

describe('Freight Market smart dispatch engine', () => {
  it('matches pickup places via 3-tier priority (companyId -> name+city -> city fallback)', () => {
    const places: Destination[] = [
      { kind: 'city', name: 'Berlin', cityId: 'berlin', at: toLngLat(100, 100), node: 'city-berlin' },
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'berlin', at: toLngLat(120, 120), node: 'comp-itcc' },
      { kind: 'company', name: 'EuroGoodies', cityId: 'hamburg', at: toLngLat(500, 500), node: 'comp-eg' },
      { kind: 'city', name: 'Munich', cityId: 'munich', at: toLngLat(900, 900), node: 'city-munich' },
    ]
    const index = indexMarketPlaces(places)

    const exact = matchPickupPlace(index, makeOffer({ id: '1', sourceCompanyId: 'itcc', sourceCityId: 'berlin' }))
    expect(exact?.place.node).toBe('comp-itcc')
    expect(exact?.matchedDepot).toBe(true)

    // Legacy places.json without companyId matches by folded name + cityId
    const byName = matchPickupPlace(
      index,
      makeOffer({ id: '2', sourceCompanyId: 'eurogoodies', sourceCompanyName: 'EuroGoodies', sourceCityId: 'hamburg' }),
    )
    expect(byName?.place.node).toBe('comp-eg')
    expect(byName?.matchedDepot).toBe(true)

    // Unknown depot falls back to city center node
    const fallback = matchPickupPlace(
      index,
      makeOffer({ id: '3', sourceCompanyId: 'unknown_mod', sourceCompanyName: 'ModCo', sourceCityId: 'munich' }),
    )
    expect(fallback?.place.node).toBe('city-munich')
    expect(fallback?.matchedDepot).toBe(false)
  })

  it('prunes expired offers in real time and penalizes far deadhead + ferry overhead in Smart Score', () => {
    const places: Destination[] = [
      // Close pickup: 1000m ground * scale 19 = 19 km away
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'duisburg', at: toLngLat(1000, 0), node: 'near' },
      // Far pickup: 25000m ground * scale 19 = 475 km away
      {
        kind: 'company',
        companyId: 'tradeaux',
        name: 'TradeAux',
        cityId: 'calais',
        at: toLngLat(25_000, 0),
        node: 'far',
      },
    ]

    const nearGreat = makeOffer({
      id: 'near-great',
      sourceCompanyId: 'itcc',
      sourceCityId: 'duisburg',
      destCityId: 'berlin',
      distanceKm: 520,
      freight: makeBreakdown(38_000, 520), // ~73.1 €/km listed, ~70.5 €/km net
      urgency: 1,
      valuable: true,
    })
    const farNominalHigh = makeOffer({
      id: 'far-nominal-high',
      sourceCompanyId: 'tradeaux',
      sourceCompanyName: 'TradeAux',
      sourceCityId: 'calais',
      distanceKm: 300,
      ferryPrice: 1500,
      freight: makeBreakdown(24_000, 300), // 80 €/km listed, but 475km deadhead + ferry -> ~29 €/km net!
    })
    const tinyHop = makeOffer({
      id: 'tiny-hop',
      sourceCompanyId: 'itcc',
      sourceCityId: 'duisburg',
      distanceKm: 25,
      freight: makeBreakdown(2_100, 25), // 84 €/km nominal due to fixed fee, tiny total pay
    })
    const skillLockedMega = makeOffer({
      id: 'locked-mega',
      sourceCompanyId: 'itcc',
      sourceCityId: 'duisburg',
      distanceKm: 700,
      freight: makeBreakdown(95_000, 700),
      skillUnlocked: false,
    })
    const expiredOffer = makeOffer({
      id: 'expired',
      sourceCompanyId: 'itcc',
      sourceCityId: 'duisburg',
      expirationTime: 10_400, // already expired at liveGameTime = 10_500
    })

    const view = computeMarketView({
      snapshot: makeSnapshot([nearGreat, farNominalHigh, tinyHop, skillLockedMega, expiredOffer], 10_000),
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_500,
      nextRestStopMinutes: 600,
      fuelRangeKm: 1200,
      placeIndex: indexMarketPlaces(places),
      mapScale: 19,
      labels: undefined,
      ownedGarages: ['berlin'],
      headquarters: 'berlin',
      mph: false,
      isZh: true,
    })

    expect(view.totalInMode).toBe(4) // expired offer removed
    expect(view.items.some((i) => i.raw.id === 'expired')).toBe(false)

    // Best Overall must be `near-great` — beating far deadhead, tiny hop, and locked mega offer!
    expect(view.spotlights.bestOverall?.raw.id).toBe('near-great')
    expect(view.items[0].raw.id).toBe('near-great')
    expect(view.items[0].honorBadges).toContain('bestOverall')
    expect(view.items[0].destIsHq).toBe(true)
    expect(view.items[0].fitsCurrentHos).toBe(true)
    expect(view.items[0].reasons.length).toBeGreaterThan(0)

    // Locked offer is capped <= 35 score and excluded from all Spotlight slots
    const locked = view.items.find((i) => i.raw.id === 'locked-mega')!
    expect(locked.score.total).toBeLessThanOrEqual(35)
    expect(view.spotlights.bestOverall?.raw.id).not.toBe('locked-mega')
    expect(view.spotlights.nearbyBest?.raw.id).not.toBe('locked-mega')
    expect(view.spotlights.topPayout?.raw.id).not.toBe('locked-mega')
  })

  it('supports sorting by unitPrice, totalReward, distanceKm, pickupDistanceKm, and switching Quick Jobs mode', () => {
    const preview = createPreviewJobMarket(true)
    const placeIndex = indexMarketPlaces(preview.places)
    const run = (patch: Partial<MarketFilterState>) =>
      computeMarketView({
        snapshot: preview.snapshot,
        filter: { ...DEFAULT_MARKET_FILTER, ...patch },
        truckPos: [preview.telemetry.x, preview.telemetry.z],
        liveGameTime: preview.telemetry.gameTime,
        nextRestStopMinutes: preview.telemetry.nextRestStop ?? null,
        fuelRangeKm: preview.telemetry.fuelRange ?? null,
        placeIndex,
        mapScale: 19,
        labels: undefined,
        ownedGarages: preview.ownedGarages,
        headquarters: preview.headquarters,
        mph: false,
        isZh: true,
      })

    const byTotal = run({ sortBy: 'totalReward', sortDir: 'desc' })
    expect(byTotal.items[0].raw.id).toBe('preview-top-payout')

    const byHaulAsc = run({ sortBy: 'distanceKm', sortDir: 'asc' })
    expect(byHaulAsc.items[0].raw.distanceKm).toBeLessThanOrEqual(byHaulAsc.items[1].raw.distanceKm)

    const byPickup = run({ sortBy: 'pickupDistanceKm', sortDir: 'asc' })
    expect(byPickup.items[0].raw.id).toBe('preview-best-overall')

    // Radius filter <= 100 km excludes far cities (Amsterdam ~149km, Hamburg ~323km, Calais ~360km)
    const nearbyOnly = run({ radiusKm: 100 })
    expect(nearbyOnly.items.every((i) => (i.pickupDistanceKm ?? Infinity) <= 100)).toBe(true)
    expect(nearbyOnly.items.length).toBe(3)

    // Quick Jobs excludes offers where hasCompanyTruck=false and uses lower quick payout
    const quickView = run({ mode: 'quick' })
    expect(quickView.items.every((i) => i.raw.hasCompanyTruck)).toBe(true)
    const quickBest = quickView.items.find((i) => i.raw.id === 'preview-best-overall')!
    expect(quickBest.payout.totalReward).toBeLessThan(quickBest.raw.freight.totalReward)

    // Keyword search works in both Chinese and English
    const searchZh = run({ query: '直升机' })
    expect(searchZh.items.map((i) => i.raw.id)).toEqual(['preview-top-payout'])
    const searchEn = run({ query: 'calais' })
    expect(searchEn.items.map((i) => i.raw.id)).toEqual(['preview-ferry-far'])
  })

  it('ignores truck position, deadhead, radius filter, garage return, fuel, and ferry fees in Quick Jobs mode', () => {
    const preview = createPreviewJobMarket(true)
    const placeIndex = indexMarketPlaces(preview.places)

    const atOrigin = computeMarketView({
      snapshot: preview.snapshot,
      filter: { ...DEFAULT_MARKET_FILTER, mode: 'quick', radiusKm: 100 },
      truckPos: [0, 0],
      liveGameTime: preview.telemetry.gameTime,
      nextRestStopMinutes: preview.telemetry.nextRestStop ?? null,
      fuelRangeKm: 150,
      placeIndex,
      mapScale: 19,
      labels: undefined,
      ownedGarages: preview.ownedGarages,
      headquarters: preview.headquarters,
      mph: false,
      isZh: true,
    })

    const farAway = computeMarketView({
      snapshot: preview.snapshot,
      filter: { ...DEFAULT_MARKET_FILTER, mode: 'quick', radiusKm: 'all' },
      truckPos: [95000, -82000],
      liveGameTime: preview.telemetry.gameTime,
      nextRestStopMinutes: preview.telemetry.nextRestStop ?? null,
      fuelRangeKm: 5000,
      placeIndex,
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    // Exact same offers, order, and scores regardless of truck position, radius filter, fuel, or garages
    expect(atOrigin.items.map((i) => [i.raw.id, i.score.total])).toEqual(
      farAway.items.map((i) => [i.raw.id, i.score.total]),
    )
    expect(atOrigin.items.length).toBeGreaterThan(3)

    // No deadhead, no pickup distance, no ferry deduction, no garage/fuel flags, no proximity score
    for (const item of atOrigin.items) {
      expect(item.pickupDistanceKm).toBeNull()
      expect(item.pickupPlace).toBeNull()
      expect(item.score.proximity).toBe(0)
      expect(item.netReward).toBe(item.payout.totalReward)
      expect(item.effectiveRatePerKm).toBe(item.payout.unitPricePerKm)
      expect(item.destIsHq).toBe(false)
      expect(item.destHasGarage).toBe(false)
      expect(item.fitsCurrentFuel).toBe(false)
      expect(item.honorBadges).not.toContain('nearbyBest')
      expect(item.honorBadges).not.toContain('returnHq')
      expect(item.honorBadges).not.toContain('returnGarage')
      expect(
        item.reasons.some(
          (r) =>
            r.kind === 'nearPickup' || r.kind === 'highNetRate' || r.kind === 'returnHq' || r.kind === 'returnGarage',
        ),
      ).toBe(false)
    }

    // Spotlights use bestOverall / rateKing / topPayout and never nearbyBest
    expect(atOrigin.spotlights.bestOverall).not.toBeNull()
    expect(atOrigin.spotlights.nearbyBest).toBeNull()
    expect(atOrigin.spotlights.rateKing).not.toBeNull()
    expect(atOrigin.spotlights.topPayout).not.toBeNull()
  })

  it('formats distances, unit rates, radius chips, and default sort directions cleanly for km and mi', () => {
    expect(defaultDirectionForSort('pickupDistanceKm')).toBe('asc')
    expect(defaultDirectionForSort('remainingMinutes')).toBe('asc')
    expect(defaultDirectionForSort('recommended')).toBe('desc')
    expect(defaultDirectionForSort('unitPrice')).toBe('desc')

    expect(formatMarketDistance(8.4, false)).toBe('8.4 km')
    expect(formatMarketDistance(320.6, false)).toBe('321 km')
    expect(formatMarketDistance(100, true)).toBe('62 mi')
    expect(formatMarketDistance(null, false)).toBe('--')

    expect(formatMarketRate(42.5, false)).toBe('42.5 €/km')
    expect(formatMarketRate(42.5, true)).toMatch(/^\$68\.\d\/mi$/)
    expect(formatRadiusChip(300, 'All', false)).toBe('≤300 km')
    expect(formatRadiusChip(300, 'All', true)).toBe('≤190 mi')
    expect(formatRadiusChip('all', '全图', false)).toBe('全图')

    expect(countActiveSheetFilters(DEFAULT_MARKET_FILTER)).toBe(0)
    expect(
      countActiveSheetFilters({
        ...DEFAULT_MARKET_FILTER,
        radiusKm: 300,
        urgentOnly: true,
        discoveredOnly: false,
      }),
    ).toBe(3)
    expect(
      countActiveSheetFilters({
        ...DEFAULT_MARKET_FILTER,
        mode: 'quick',
        radiusKm: 100,
        adrOnly: true,
      }),
    ).toBe(1)
  })
})
