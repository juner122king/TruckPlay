import { describe, expect, it } from 'vitest'
import type { JobMarketOffer, JobMarketSnapshot, PayoutBreakdown } from '../../../shared/host'
import type { Destination } from '../../maps/places'
import { toLngLat } from '../../maps/projection'
import {
  collectPickupNodeIds,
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
  resolvePickupRouteAction,
  type RoadDistanceMetric,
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
    destDiscovered: true,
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

    // Radius filter <= 100 km includes nearby undiscovered offer by default (4 nearby), discoveredOnly keeps 3
    const nearbyOnly = run({ radiusKm: 100 })
    expect(nearbyOnly.items.every((i) => (i.pickupDistanceKm ?? Infinity) <= 100)).toBe(true)
    expect(nearbyOnly.items.length).toBe(4)
    expect(nearbyOnly.items.some((i) => i.raw.id === 'preview-undiscovered-near')).toBe(true)
    expect(run({ radiusKm: 100, discoveredOnly: true }).items.length).toBe(3)

    // Quick Jobs excludes offers where hasCompanyTruck=false OR sourceDiscovered=false, and uses lower quick payout
    const quickView = run({ mode: 'quick' })
    expect(quickView.items.every((i) => i.raw.hasCompanyTruck && i.raw.sourceDiscovered)).toBe(true)
    expect(quickView.items.some((i) => i.raw.id === 'preview-undiscovered-near')).toBe(false)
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
        discoveredOnly: true,
      }),
    ).toBe(3)
    expect(
      countActiveSheetFilters({
        ...DEFAULT_MARKET_FILTER,
        mode: 'quick',
        radiusKm: 100,
        discoveredOnly: true,
        adrOnly: true,
      }),
    ).toBe(1)
  })

  it('preserves full unit rate discrimination under Realistic Economy low rates (1.1–1.6 €/km)', () => {
    const places: Destination[] = [
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'berlin', at: toLngLat(500, 0), node: 'b-itcc' },
    ]
    const offers = [
      makeOffer({ id: 're-low', sourceCityId: 'berlin', distanceKm: 500, freight: makeBreakdown(550, 500) }),
      makeOffer({ id: 're-mid', sourceCityId: 'berlin', distanceKm: 500, freight: makeBreakdown(675, 500) }),
      makeOffer({ id: 're-high', sourceCityId: 'berlin', distanceKm: 500, freight: makeBreakdown(800, 500) }),
    ]

    const view = computeMarketView({
      snapshot: makeSnapshot(offers, 10_000),
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 600,
      fuelRangeKm: 1200,
      placeIndex: indexMarketPlaces(places),
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    const byId = new Map(view.items.map((i) => [i.raw.id, i]))
    expect(byId.get('re-low')!.score.netRate).toBeLessThanOrEqual(2)
    expect(byId.get('re-mid')!.score.netRate).toBeGreaterThanOrEqual(18)
    expect(byId.get('re-mid')!.score.netRate).toBeLessThanOrEqual(27)
    expect(byId.get('re-high')!.score.netRate).toBe(45)
  })

  it('anchors Freight normalization locally so 100 distant undiscovered offers do not inflate local rate scores', () => {
    const places: Destination[] = [
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'local', at: toLngLat(1000, 0), node: 'p-local' },
      {
        kind: 'company',
        companyId: 'tradeaux',
        name: 'TradeAux',
        cityId: 'distant',
        at: toLngLat(45_000, 0), // 855 km straight-line deadhead
        node: 'p-distant',
      },
    ]
    const localOffers = Array.from({ length: 8 }, (_, idx) => {
      const rate = 1.2 + idx * 0.15 // 1.2 .. 2.25 €/km
      return makeOffer({
        id: `local-${idx}`,
        sourceCityId: 'local',
        destCityId: 'hamburg',
        distanceKm: 500,
        freight: makeBreakdown(Math.round(rate * 500), 500),
      })
    })
    const run = (offers: JobMarketOffer[]) =>
      computeMarketView({
        snapshot: makeSnapshot(offers, 10_000),
        filter: DEFAULT_MARKET_FILTER,
        truckPos: [0, 0],
        liveGameTime: 10_000,
        nextRestStopMinutes: 600,
        fuelRangeKm: 1500,
        placeIndex: indexMarketPlaces(places),
        mapScale: 19,
        labels: undefined,
        ownedGarages: [],
        headquarters: null,
        mph: false,
        isZh: true,
      })

    const baselineMidRate = run(localOffers).items.find((i) => i.raw.id === 'local-4')!.score.netRate

    const distantNoise = Array.from({ length: 100 }, (_, idx) =>
      makeOffer({
        id: `distant-${idx}`,
        sourceCompanyId: 'tradeaux',
        sourceCompanyName: 'TradeAux',
        sourceCityId: 'distant',
        destCityId: 'berlin',
        sourceDiscovered: false,
        distanceKm: 300,
        freight: makeBreakdown(750, 300),
      }),
    )
    const pollutedView = run([...localOffers, ...distantNoise])
    const pollutedMidRate = pollutedView.items.find((i) => i.raw.id === 'local-4')!.score.netRate

    expect(pollutedMidRate).toBe(baselineMidRate)
    expect(pollutedMidRate).toBeLessThan(35)
  })

  it('includes near undiscovered origins cleanly in Freight Market while burying far deadhead traps', () => {
    // Near undiscovered: ~50 km straight-line (2632 m * 19); Far undiscovered: ~350 km (18421 m * 19)
    const places: Destination[] = [
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'near_new', at: toLngLat(2632, 0), node: 'p-near' },
      {
        kind: 'company',
        companyId: 'tradeaux',
        name: 'TradeAux',
        cityId: 'far_new',
        at: toLngLat(18_421, 0),
        node: 'p-far',
      },
    ]
    const nearUndiscovered = makeOffer({
      id: 'near-undisc',
      sourceCityId: 'near_new',
      sourceDiscovered: false,
      distanceKm: 500,
      freight: makeBreakdown(1000, 500),
    })
    const farUndiscovered = makeOffer({
      id: 'far-undisc',
      sourceCompanyId: 'tradeaux',
      sourceCompanyName: 'TradeAux',
      sourceCityId: 'far_new',
      sourceDiscovered: false,
      distanceKm: 500,
      freight: makeBreakdown(1150, 500),
    })

    const view = computeMarketView({
      snapshot: makeSnapshot([farUndiscovered, nearUndiscovered], 10_000),
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 600,
      fuelRangeKm: 1200,
      placeIndex: indexMarketPlaces(places),
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    expect(view.items.map((i) => i.raw.id)).toEqual(['near-undisc', 'far-undisc'])
    const nearItem = view.items[0]
    const farItem = view.items[1]
    expect(nearItem.score.proximity).toBeGreaterThanOrEqual(14)
    expect(farItem.score.proximity).toBe(0)
  })

  it('hides all undiscovered pickup offers in Quick Jobs mode regardless of discoveredOnly filter', () => {
    const offers = [
      makeOffer({ id: 'disc-1', sourceDiscovered: true, hasCompanyTruck: true }),
      makeOffer({ id: 'disc-2', sourceDiscovered: true, hasCompanyTruck: true }),
      makeOffer({ id: 'undisc-1', sourceDiscovered: false, hasCompanyTruck: true }),
      makeOffer({ id: 'undisc-2', sourceDiscovered: false, hasCompanyTruck: true }),
    ]
    const quickView = computeMarketView({
      snapshot: makeSnapshot(offers, 10_000),
      filter: { ...DEFAULT_MARKET_FILTER, mode: 'quick', discoveredOnly: false },
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 600,
      fuelRangeKm: 1200,
      placeIndex: indexMarketPlaces([]),
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    expect(quickView.totalInMode).toBe(2)
    expect(quickView.items.map((i) => i.raw.id).sort()).toEqual(['disc-1', 'disc-2'])
  })

  it('caps pickup-unreachable offers (1.25x circuity or mid-way HOS rest) at <= 25 and excludes from Spotlights', () => {
    const places: Destination[] = [
      // Depot A: 60 km straight -> 75 km road (85 min drive+buffer). Straight-line would fit in 78m, road 1.25x misses it.
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'city_a', at: toLngLat(3158, 0), node: 'p-a' },
      // Depot B: 72 km straight -> 90 km road (99 min drive > nextRestStop 60m -> +540m HOS rest = 639m ETA).
      { kind: 'company', companyId: 'bcp', name: 'BCP', cityId: 'city_b', at: toLngLat(3790, 0), node: 'p-b' },
      // Depot C: 10 km straight -> 12.5 km road (27 min ETA < nextRestStop 60m, easily reachable before 300m expiry).
      { kind: 'company', companyId: 'kaarfor', name: 'Kaarfor', cityId: 'city_c', at: toLngLat(526, 0), node: 'p-c' },
    ]
    const offers = [
      makeOffer({
        id: 'miss-circuity',
        sourceCompanyId: 'itcc',
        sourceCityId: 'city_a',
        expirationTime: 10_078, // 78m remaining < 85m road ETA (though > 71m straight ETA)
        freight: makeBreakdown(40_000, 500),
      }),
      makeOffer({
        id: 'miss-hos-rest',
        sourceCompanyId: 'bcp',
        sourceCityId: 'city_b',
        expirationTime: 10_300, // 300m remaining < 639m (99m drive + 540m mandatory rest)
        freight: makeBreakdown(45_000, 500),
      }),
      makeOffer({
        id: 'reachable-good',
        sourceCompanyId: 'kaarfor',
        sourceCityId: 'city_c',
        expirationTime: 10_300,
        freight: makeBreakdown(20_000, 500),
      }),
    ]

    const view = computeMarketView({
      snapshot: makeSnapshot(offers, 10_000),
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 60,
      fuelRangeKm: 1200,
      placeIndex: indexMarketPlaces(places),
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    const byId = new Map(view.items.map((i) => [i.raw.id, i]))
    expect(byId.get('miss-circuity')!.pickupUnreachable).toBe(true)
    expect(byId.get('miss-circuity')!.score.total).toBeLessThanOrEqual(25)
    expect(byId.get('miss-hos-rest')!.pickupNeedsRest).toBe(true)
    expect(byId.get('miss-hos-rest')!.pickupUnreachable).toBe(true)
    expect(byId.get('miss-hos-rest')!.score.total).toBeLessThanOrEqual(25)
    expect(byId.get('reachable-good')!.pickupUnreachable).toBe(false)
    expect(view.spotlights.bestOverall?.raw.id).toBe('reachable-good')
    expect(view.spotlights.rateKing?.raw.id).toBe('reachable-good')
    expect(view.spotlights.topPayout?.raw.id).toBe('reachable-good')
  })

  it('penalizes long ferry time overhead against equal-rate overland routes', () => {
    const places: Destination[] = [
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'berlin', at: toLngLat(500, 0), node: 'p-berlin' },
    ]
    const overland = makeOffer({
      id: 'overland',
      sourceCityId: 'berlin',
      distanceKm: 500,
      ferryTime: 0,
      ferryPrice: 0,
      freight: makeBreakdown(1000, 500),
    })
    const slowFerry = makeOffer({
      id: 'slow-ferry',
      sourceCityId: 'berlin',
      distanceKm: 500,
      ferryTime: 600, // 10 hours on ferry = +550 km opportunity cost
      ferryPrice: 0,
      freight: makeBreakdown(1000, 500),
    })

    const view = computeMarketView({
      snapshot: makeSnapshot([slowFerry, overland], 10_000),
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 900,
      fuelRangeKm: 1200,
      placeIndex: indexMarketPlaces(places),
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    const landItem = view.items.find((i) => i.raw.id === 'overland')!
    const ferryItem = view.items.find((i) => i.raw.id === 'slow-ferry')!
    expect(landItem.effectiveRatePerKm).toBeCloseTo(ferryItem.effectiveRatePerKm, 5)
    expect(landItem.scoreRatePerKm).toBeGreaterThan(ferryItem.scoreRatePerKm * 1.8)
    expect(landItem.score.netRate - ferryItem.score.netRate).toBeGreaterThan(30)
    expect(landItem.score.total).toBeGreaterThan(ferryItem.score.total + 30)
  })

  it('rewards outbound destination liquidity, penalizes dead-ends, and adds +2 for undiscovered destinations', () => {
    const places: Destination[] = [
      { kind: 'company', companyId: 'itcc', name: 'ITCC', cityId: 'origin', at: toLngLat(500, 0), node: 'p-origin' },
    ]
    // 9 unlocked offers departing from `hub_city` (>= 8 threshold) + 6 from `other_city` -> >= 15 total unlocked
    const fillerOffers: JobMarketOffer[] = [
      ...Array.from({ length: 9 }, (_, i) =>
        makeOffer({ id: `hub-out-${i}`, sourceCityId: 'hub_city', destCityId: 'origin', distanceKm: 500 }),
      ),
      ...Array.from({ length: 6 }, (_, i) =>
        makeOffer({ id: `other-out-${i}`, sourceCityId: 'other_city', destCityId: 'origin', distanceKm: 500 }),
      ),
    ]
    const toHubVisited = makeOffer({
      id: 'to-hub-visited',
      sourceCityId: 'origin',
      destCityId: 'hub_city',
      destDiscovered: true,
      distanceKm: 500,
    })
    const toHubNew = makeOffer({
      id: 'to-hub-new',
      sourceCityId: 'origin',
      destCityId: 'hub_city',
      destDiscovered: false,
      distanceKm: 500,
    })
    const toDeadEndVisited = makeOffer({
      id: 'to-deadend-visited',
      sourceCityId: 'origin',
      destCityId: 'deadend_city',
      destDiscovered: true,
      distanceKm: 500,
    })

    const view = computeMarketView({
      snapshot: makeSnapshot([...fillerOffers, toHubVisited, toHubNew, toDeadEndVisited], 10_000),
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 600,
      fuelRangeKm: 1200,
      placeIndex: indexMarketPlaces(places),
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    const byId = new Map(view.items.map((i) => [i.raw.id, i]))
    const hubVisited = byId.get('to-hub-visited')!
    const hubNew = byId.get('to-hub-new')!
    const deadEnd = byId.get('to-deadend-visited')!

    expect(hubVisited.destOutboundCount).toBe(9)
    expect(deadEnd.destOutboundCount).toBe(0)
    expect(hubVisited.score.feasibility - deadEnd.score.feasibility).toBe(4) // +2 hub vs -2 dead-end
    expect(hubNew.score.feasibility - hubVisited.score.feasibility).toBe(2) // +2 undiscovered destination
  })

  it('matches suburban untagged, cross-city border, and *_dlr dealer depots within 8km before city center fallback', () => {
    const places: Destination[] = [
      { kind: 'city', name: 'Duisburg', cityId: 'duisburg', at: toLngLat(0, 0), node: 'city-duisburg' },
      // Untagged suburban depot (4,500 m <= 8,000 m) vs distant Berlin depot (25,000 m)
      { kind: 'company', companyId: 'itcc', name: 'ITCC', at: toLngLat(4500, 0), node: 'duisburg-outskirts-itcc' },
      {
        kind: 'company',
        companyId: 'itcc',
        name: 'ITCC',
        cityId: 'berlin',
        at: toLngLat(25_000, 0),
        node: 'berlin-itcc',
      },
      // Border depot mis-tagged to neighboring city within 8,000 m
      {
        kind: 'company',
        companyId: 'kaarfor',
        name: 'Kaarfor',
        cityId: 'mulheim',
        at: toLngLat(3600, 0),
        node: 'border-kaarfor',
      },
      // Truck dealer in places.json lacks companyId and carries prefab brand name
      { kind: 'dealer', name: 'SCANIA', at: toLngLat(2200, 0), node: 'dealer-scania-duisburg' },
      // Far away company only present in Berlin (> 8,000 m from Duisburg)
      { kind: 'company', companyId: 'bcp', name: 'BCP', cityId: 'berlin', at: toLngLat(25_000, 0), node: 'berlin-bcp' },
    ]
    const index = indexMarketPlaces(places)

    const suburbanHit = matchPickupPlace(
      index,
      makeOffer({ id: 'suburb', sourceCompanyId: 'itcc', sourceCompanyName: 'ITCC', sourceCityId: 'duisburg' }),
    )
    expect(suburbanHit?.place.node).toBe('duisburg-outskirts-itcc')
    expect(suburbanHit?.matchedDepot).toBe(true)

    const borderHit = matchPickupPlace(
      index,
      makeOffer({ id: 'border', sourceCompanyId: 'kaarfor', sourceCompanyName: 'Kaarfor', sourceCityId: 'duisburg' }),
    )
    expect(borderHit?.place.node).toBe('border-kaarfor')
    expect(borderHit?.matchedDepot).toBe(true)

    const dealerHit = matchPickupPlace(
      index,
      makeOffer({
        id: 'dlr',
        sourceCompanyId: 'scania_dlr',
        sourceCompanyName: 'Scania Truck Center', // even if a Real Company mod changes display name
        sourceCityId: 'duisburg',
      }),
    )
    expect(dealerHit?.place.node).toBe('dealer-scania-duisburg')
    expect(dealerHit?.matchedDepot).toBe(true)

    const distantFallback = matchPickupPlace(
      index,
      makeOffer({ id: 'miss', sourceCompanyId: 'bcp', sourceCompanyName: 'BCP', sourceCityId: 'duisburg' }),
    )
    expect(distantFallback?.place.node).toBe('city-duisburg')
    expect(distantFallback?.matchedDepot).toBe(false)
  })

  it('matches untagged remote depots up to 25km, outskirts border depots up to 20km, and guards neighbor city cores', () => {
    const places: Destination[] = [
      { kind: 'city', name: 'Phoenix', cityId: 'phoenix', at: toLngLat(0, 0), node: 'city-phoenix' },
      { kind: 'city', name: 'Tucson', cityId: 'tucson', at: toLngLat(16_000, 0), node: 'city-tucson' },
      // Remote untagged mine 19,000 m from Phoenix (<= 25,000 m) -> should match!
      { kind: 'company', companyId: 'coast_mine', name: 'Coastline Mining', at: toLngLat(19_000, 0), node: 'phx-mine' },
      // Extremely distant untagged depot 28,000 m away (> 25,000 m) -> should fall back to city center.
      { kind: 'company', companyId: 'far_farm', name: 'Far Farm', at: toLngLat(28_000, 0), node: 'too-far-farm' },
      // Border depot at 9,200 m (<= 10,000 m) tagged to neighboring city -> matches unconditionally.
      {
        kind: 'company',
        companyId: 'wallbert',
        name: 'Wallbert',
        cityId: 'tucson',
        at: toLngLat(9_200, 0),
        node: 'border-wallbert',
      },
      // Outskirts depot at 12,500 m from Phoenix, tagged to Tucson, 3,500 m from Tucson (>= 2,500 m core guard) -> matches!
      {
        kind: 'company',
        companyId: 'bushnell',
        name: 'Bushnell Farms',
        cityId: 'tucson',
        at: toLngLat(12_500, 0),
        node: 'outskirts-bushnell',
      },
      // Downtown Tucson depot at 15,500 m from Phoenix, only 500 m from Tucson center (< 2,500 m core guard) -> rejected!
      {
        kind: 'company',
        companyId: 'voltison',
        name: 'Voltison Motors',
        cityId: 'tucson',
        at: toLngLat(15_500, 0),
        node: 'tucson-downtown-voltison',
      },
      // Effective-distance ranking: close border depot (3,600 m) beats far untagged depot (22,000 m).
      {
        kind: 'company',
        companyId: 'bitumen',
        name: 'Bitumen',
        cityId: 'tucson',
        at: toLngLat(3_600, 0),
        node: 'near-border-bitumen',
      },
      {
        kind: 'company',
        companyId: 'bitumen',
        name: 'Bitumen',
        at: toLngLat(22_000, 0),
        node: 'far-untagged-bitumen',
      },
    ]
    const index = indexMarketPlaces(places)

    const remoteMine = matchPickupPlace(
      index,
      makeOffer({
        id: 'mine',
        sourceCompanyId: 'coast_mine',
        sourceCompanyName: 'Coastline Mining',
        sourceCityId: 'phoenix',
      }),
    )
    expect(remoteMine?.place.node).toBe('phx-mine')
    expect(remoteMine?.matchedDepot).toBe(true)

    const tooFar = matchPickupPlace(
      index,
      makeOffer({ id: 'far', sourceCompanyId: 'far_farm', sourceCompanyName: 'Far Farm', sourceCityId: 'phoenix' }),
    )
    expect(tooFar?.place.node).toBe('city-phoenix')
    expect(tooFar?.matchedDepot).toBe(false)

    const borderHit = matchPickupPlace(
      index,
      makeOffer({ id: 'wb', sourceCompanyId: 'wallbert', sourceCompanyName: 'Wallbert', sourceCityId: 'phoenix' }),
    )
    expect(borderHit?.place.node).toBe('border-wallbert')
    expect(borderHit?.matchedDepot).toBe(true)

    const outskirtsHit = matchPickupPlace(
      index,
      makeOffer({
        id: 'bf',
        sourceCompanyId: 'bushnell',
        sourceCompanyName: 'Bushnell Farms',
        sourceCityId: 'phoenix',
      }),
    )
    expect(outskirtsHit?.place.node).toBe('outskirts-bushnell')
    expect(outskirtsHit?.matchedDepot).toBe(true)

    const coreGuarded = matchPickupPlace(
      index,
      makeOffer({
        id: 'vm',
        sourceCompanyId: 'voltison',
        sourceCompanyName: 'Voltison Motors',
        sourceCityId: 'phoenix',
      }),
    )
    expect(coreGuarded?.place.node).toBe('city-phoenix')
    expect(coreGuarded?.matchedDepot).toBe(false)

    const closerBorderBeatsFarUntagged = matchPickupPlace(
      index,
      makeOffer({ id: 'bt', sourceCompanyId: 'bitumen', sourceCompanyName: 'Bitumen', sourceCityId: 'phoenix' }),
    )
    expect(closerBorderBeatsFarUntagged?.place.node).toBe('near-border-bitumen')
    expect(closerBorderBeatsFarUntagged?.matchedDepot).toBe(true)
  })

  it('matches ATS truck dealers, excludes car/farm dealerships from truck dealers, and normalizes punctuation', () => {
    const places: Destination[] = [
      { kind: 'city', name: 'Phoenix', cityId: 'phoenix', at: toLngLat(0, 0), node: 'city-phoenix' },
      { kind: 'dealer', name: 'Kenworth', cityId: 'phoenix', at: toLngLat(1200, 0), node: 'dealer-kw-phoenix' },
      { kind: 'dealer', name: 'Peterbilt', at: toLngLat(4800, 0), node: 'dealer-pt-phoenix' },
      { kind: 'company', name: 'Tree-ET', cityId: 'phoenix', at: toLngLat(900, 0), node: 'comp-tree-et' },
    ]
    const index = indexMarketPlaces(places)

    // Exact-city ATS truck dealer (`kw_trk_dlr`)
    const kwHit = matchPickupPlace(
      index,
      makeOffer({
        id: 'kw',
        sourceCompanyId: 'kw_trk_dlr',
        sourceCompanyName: 'Kenworth Truck Center',
        sourceCityId: 'phoenix',
      }),
    )
    expect(kwHit?.place.node).toBe('dealer-kw-phoenix')
    expect(kwHit?.matchedDepot).toBe(true)

    // Spatial untagged ATS truck dealer (`pt_trk_dlr`)
    const ptHit = matchPickupPlace(
      index,
      makeOffer({
        id: 'pt',
        sourceCompanyId: 'pt_trk_dlr',
        sourceCompanyName: 'Peterbilt Dealer',
        sourceCityId: 'phoenix',
      }),
    )
    expect(ptHit?.place.node).toBe('dealer-pt-phoenix')
    expect(ptHit?.matchedDepot).toBe(true)

    // ATS car dealership (`ali_car_dlr`) must NOT match a truck dealer when absent from places.json
    const carDlrFallback = matchPickupPlace(
      index,
      makeOffer({
        id: 'car',
        sourceCompanyId: 'ali_car_dlr',
        sourceCompanyName: 'Kenworth Car Sales',
        sourceCityId: 'phoenix',
      }),
    )
    expect(carDlrFallback?.place.node).toBe('city-phoenix')
    expect(carDlrFallback?.matchedDepot).toBe(false)

    // Punctuation/underscore compact normalization (`tree_et` matches `Tree-ET` even if companyName differs)
    const compactHit = matchPickupPlace(
      index,
      makeOffer({
        id: 'tree',
        sourceCompanyId: 'tree_et',
        sourceCompanyName: 'Tree ET Logistics',
        sourceCityId: 'phoenix',
      }),
    )
    expect(compactHit?.place.node).toBe('comp-tree-et')
    expect(compactHit?.matchedDepot).toBe(true)
  })

  it('uses real offline road-graph distance & ETA when available while preserving straight-line distance and fallback', () => {
    // Milano garage -> Tesoro Gustoso: 1,895 m straight-line (~36 km at 1:19), but 5,474 m motorway loop (~104 km)!
    const places: Destination[] = [
      {
        kind: 'company',
        companyId: 'tesore_gust',
        name: 'Tesoro Gustoso',
        cityId: 'milano',
        at: toLngLat(1895, 0),
        node: '80f42d0aef50009',
      },
      {
        kind: 'company',
        companyId: 'ika_bohag',
        name: 'Ika Bohag',
        cityId: 'milano',
        at: toLngLat(1000, 0),
        node: '76d2ef9e9860000',
      },
    ]
    const placeIndex = indexMarketPlaces(places)
    const offers = [
      makeOffer({
        id: 'loop-detour',
        sourceCompanyId: 'tesore_gust',
        sourceCompanyName: 'Tesoro Gustoso',
        sourceCityId: 'milano',
        distanceKm: 908,
        expirationTime: 10_110, // 110m left: straight 36km (57m ETA) looks reachable, real 104km (115m ETA) is unreachable!
        freight: makeBreakdown(1531, 908),
      }),
      makeOffer({
        id: 'fallback-straight',
        sourceCompanyId: 'ika_bohag',
        sourceCompanyName: 'Ika Bohag',
        sourceCityId: 'milano',
        distanceKm: 500,
        expirationTime: 10_300,
        freight: makeBreakdown(900, 500),
      }),
    ]
    const snapshot = makeSnapshot(offers, 10_000)
    expect(collectPickupNodeIds(snapshot, placeIndex)).toEqual(['76d2ef9e9860000', '80f42d0aef50009'])

    // Supply road distance ONLY for Tesoro Gustoso (5,473.68 m ground * 19 = 104 km, 315.8 s * 19 = 6,000.2 s -> ceil 101 + 15 = 116 min ETA).
    const roadDistances = new Map<string, RoadDistanceMetric>([
      ['80f42d0aef50009', { gameLengthM: 5473.68 * 19, gameSeconds: 315.8 * 19, physLengthM: 5473.68 }],
    ])

    const allView = computeMarketView({
      snapshot,
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 600,
      fuelRangeKm: 2000,
      placeIndex,
      roadDistances,
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    const detour = allView.items.find((i) => i.raw.id === 'loop-detour')!
    expect(detour.pickupStraightDistanceKm).toBeCloseTo(36, 0)
    expect(detour.pickupRoadDistanceKm).toBeCloseTo(104, 0)
    expect(detour.pickupDistanceKm).toBeCloseTo(104, 0)
    // Real road distance is NOT multiplied by 1.25x circuity again.
    expect(detour.estPickupRoadKm).toBeCloseTo(104, 0)
    expect(detour.pickupEtaMinutes).toBe(116)
    expect(detour.pickupUnreachable).toBe(true)

    // Node missing from roadDistances seamlessly falls back to straight-line + 1.25x circuity.
    const fallback = allView.items.find((i) => i.raw.id === 'fallback-straight')!
    expect(fallback.pickupRoadDistanceKm).toBeNull()
    expect(fallback.pickupStraightDistanceKm).toBeCloseTo(19, 0)
    expect(fallback.pickupDistanceKm).toBeCloseTo(19, 0)
    expect(fallback.estPickupRoadKm).toBeCloseTo(19 * 1.25, 1)

    // Radius <= 100 km filter excludes the 104 km real-road detour even though its straight-line is 36 km.
    const within100 = computeMarketView({
      snapshot,
      filter: { ...DEFAULT_MARKET_FILTER, radiusKm: 100 },
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 600,
      fuelRangeKm: 2000,
      placeIndex,
      roadDistances,
      mapScale: 19,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })
    expect(within100.items.map((i) => i.raw.id)).toEqual(['fallback-straight'])
  })

  it('scales urban/mixed-scale pickup and straight-line distances without overstating against game GPS', () => {
    // Reproduces Milano A51 -> Cargotras: 910 m physical straight line, 2,738 m physical road via ACI SRL roundabout,
    // 12,756 m game-scaled navigation distance (highway ramp @19x + city streets @3x).
    const places: Destination[] = [
      {
        kind: 'company',
        companyId: 'cargotras',
        name: 'Cargotras',
        cityId: 'milano',
        at: toLngLat(910, 0),
        node: '76d06a452960003',
      },
      {
        kind: 'company',
        companyId: 'ika_bohag',
        name: 'Ika Bohag',
        cityId: 'milano',
        at: toLngLat(800, 0),
        node: '76d2ef9e9860000',
      },
    ]
    const placeIndex = indexMarketPlaces(places)
    const offers = [
      makeOffer({
        id: 'milan-city',
        sourceCompanyId: 'cargotras',
        sourceCompanyName: 'Cargotras',
        sourceCityId: 'milano',
        distanceKm: 1023,
        expirationTime: 11_000,
        freight: makeBreakdown(1733, 1023),
      }),
      makeOffer({
        id: 'milan-fallback',
        sourceCompanyId: 'ika_bohag',
        sourceCompanyName: 'Ika Bohag',
        sourceCityId: 'milano',
        distanceKm: 500,
        expirationTime: 11_000,
        freight: makeBreakdown(900, 500),
      }),
    ]
    const roadDistances = new Map<string, RoadDistanceMetric>([
      ['76d06a452960003', { gameLengthM: 12_756, gameSeconds: 1620, physLengthM: 2738 }],
    ])
    const view = computeMarketView({
      snapshot: makeSnapshot(offers, 10_000),
      filter: DEFAULT_MARKET_FILTER,
      truckPos: [0, 0],
      liveGameTime: 10_000,
      nextRestStopMinutes: 600,
      fuelRangeKm: 2000,
      placeIndex,
      roadDistances,
      mapScale: 19,
      localScale: 3,
      labels: undefined,
      ownedGarages: [],
      headquarters: null,
      mph: false,
      isZh: true,
    })

    const milan = view.items.find((i) => i.raw.id === 'milan-city')!
    expect(milan.pickupRoadDistanceKm).toBeCloseTo(12.756, 2)
    expect(milan.pickupStraightDistanceKm).toBeCloseTo((910 * (12_756 / 2738)) / 1000, 2)
    expect(milan.pickupStraightDistanceKm!).toBeLessThanOrEqual(milan.pickupRoadDistanceKm!)
    expect(milan.pickupEtaMinutes).toBe(42)

    // Without roadDistances while inside a 3x city, straight fallback respects localScale=3 (2.4 km, not 15.2 km).
    const fallback = view.items.find((i) => i.raw.id === 'milan-fallback')!
    expect(fallback.pickupRoadDistanceKm).toBeNull()
    expect(fallback.pickupStraightDistanceKm).toBeCloseTo(2.4, 2)
  })

  it('replaces free-roam navigation with go when navigating to pickup, and only uses addStop on a locked job', () => {
    expect(resolvePickupRouteAction(null, [])).toBe('go')
    expect(resolvePickupRouteAction({ active: false }, [{ locked: false }])).toBe('go')
    expect(resolvePickupRouteAction(null, [{ locked: false }, { locked: false }])).toBe('go')
    expect(resolvePickupRouteAction({ active: true }, [])).toBe('addStop')
    expect(resolvePickupRouteAction(null, [{ locked: false }, { locked: true }])).toBe('addStop')
  })
})
