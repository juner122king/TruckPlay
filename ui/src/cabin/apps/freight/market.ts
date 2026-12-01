import type { JobMarketOffer, JobMarketSnapshot, PayoutBreakdown, Telemetry } from '../../../shared/host'
import type { MapLabel } from '../../maps/mapData'
import { type Destination, fold } from '../../maps/places'
import { metresBetween, toLngLat } from '../../maps/projection'
import {
  formatCargoMass,
  formatCurrency,
  formatDuration,
  resolveLocalizedCity,
  resolveLocalizedCompany,
} from './freight'

/**
 * Smart Dispatch Freight Market Engine (Huolala / Freight Brokerage style):
 * - 3-tier pickup depot coordinate matching (companyId+cityId -> companyName+cityId -> cityId fallback)
 * - Live pickup distance (scaled to ETS2 1:19 / ATS 1:20) and live expiry pruning
 * - 0..100 composite Smart Dispatch scoring (net deadhead rate, pickup proximity, volume dampener, HOS & return-to-garage)
 * - 3 complementary Spotlight picks (Best Overall, Best Nearby, Top Payout) + semantic honor badges
 * - 7 bi-directional sort modes + multi-dimensional filtering & folded keyword search
 */

export type MarketMode = 'freight' | 'quick'

export type MarketSortBy =
  'recommended' | 'unitPrice' | 'effectiveRate' | 'totalReward' | 'distanceKm' | 'pickupDistanceKm' | 'remainingMinutes'

export type SortDirection = 'asc' | 'desc'

export type RadiusFilterKm = 'all' | 100 | 300 | 500

export type SpotlightSlot = 'bestOverall' | 'nearbyBest' | 'rateKing' | 'topPayout'

export type HonorBadge = 'bestOverall' | 'nearbyBest' | 'rateKing' | 'topPayout' | 'returnHq' | 'returnGarage'

export type RecommendReason =
  | { kind: 'nearPickup'; distanceKm: number }
  | { kind: 'highNetRate'; ratePerKm: number }
  | { kind: 'highUnitRate'; ratePerKm: number }
  | { kind: 'companyTruck' }
  | { kind: 'topPayout' }
  | { kind: 'returnHq' }
  | { kind: 'returnGarage' }
  | { kind: 'hosDirect' }
  | { kind: 'urgentBonus' }
  | { kind: 'valuableCargo' }
  | { kind: 'noFerry' }

export interface ScoreBreakdown {
  /** Freight: 0..45 net deadhead rate; Quick Jobs: 0..55 pure unit haul rate */
  netRate: number
  /** Freight: 0..25 pickup proximity & low deadhead ratio; Quick Jobs: 0 (unused) */
  proximity: number
  /** Freight: 0..15 payout volume; Quick Jobs: 0..30 payout volume (both with micro-haul dampener) */
  volume: number
  /** 0..15: Freight = HOS + garage/HQ + urgency + expiry; Quick Jobs = HOS + urgency + cargo value + expiry */
  feasibility: number
  /** 0..100 composite dispatch recommendation score */
  total: number
}

export interface MarketFilterState {
  mode: MarketMode
  sortBy: MarketSortBy
  sortDir: SortDirection
  radiusKm: RadiusFilterKm
  discoveredOnly: boolean
  urgentOnly: boolean
  valuableOnly: boolean
  fragileOnly: boolean
  adrOnly: boolean
  heavyOnly: boolean
  query: string
}

export const DEFAULT_MARKET_FILTER: MarketFilterState = {
  mode: 'freight',
  sortBy: 'recommended',
  sortDir: 'desc',
  radiusKm: 'all',
  discoveredOnly: true,
  urgentOnly: false,
  valuableOnly: false,
  fragileOnly: false,
  adrOnly: false,
  heavyOnly: false,
  query: '',
}

export function defaultDirectionForSort(sortBy: MarketSortBy): SortDirection {
  return sortBy === 'pickupDistanceKm' || sortBy === 'remainingMinutes' ? 'asc' : 'desc'
}

/** Counts non-default filter criteria (radius + attribute toggles) active in the Sort & Filter sheet. */
export function countActiveSheetFilters(filter: MarketFilterState): number {
  const isQuick = filter.mode === 'quick'
  let count = 0
  if (!isQuick && filter.radiusKm !== 'all') count += 1
  if (!filter.discoveredOnly) count += 1
  if (filter.urgentOnly) count += 1
  if (filter.valuableOnly) count += 1
  if (filter.fragileOnly) count += 1
  if (filter.adrOnly) count += 1
  if (filter.heavyOnly) count += 1
  return count
}

export interface MarketPlaceIndex {
  byCompanyIdAndCity: Map<string, Destination>
  byCompanyNameAndCity: Map<string, Destination>
  byCityId: Map<string, Destination>
}

export interface MatchedPickup {
  place: Destination
  matchedDepot: boolean
}

export interface EnrichedJobOffer {
  raw: JobMarketOffer
  payout: PayoutBreakdown
  sourceCity: string
  sourceCompany: string
  destCity: string
  destCompany: string
  cargoName: string
  cargoMassText: string
  pickupPlace: Destination | null
  matchedDepot: boolean
  /** Game-scaled straight-line pickup distance in km (`null` if coordinates unavailable). */
  pickupDistanceKm: number | null
  /** Total payout minus ferry cost (never negative). */
  netReward: number
  /** Net reward divided by (haul distance + pickup deadhead distance), currency per km. */
  effectiveRatePerKm: number
  /** Remaining offer validity in game minutes (`null` if unknown). */
  remainingMinutes: number | null
  destIsHq: boolean
  destHasGarage: boolean
  fitsCurrentHos: boolean
  fitsCurrentFuel: boolean
  score: ScoreBreakdown
  reasons: RecommendReason[]
  honorBadges: HonorBadge[]
  searchHaystack: string
}

export interface MarketSpotlights {
  bestOverall: EnrichedJobOffer | null
  nearbyBest: EnrichedJobOffer | null
  rateKing: EnrichedJobOffer | null
  topPayout: EnrichedJobOffer | null
}

export interface ComputedMarketView {
  /** Total non-expired offers available for the active market mode before user filters. */
  totalInMode: number
  /** Filtered, scored, and sorted offers ready for rendering. */
  items: EnrichedJobOffer[]
  /** 3 complementary hero recommendations calculated within the active filtered scope. */
  spotlights: MarketSpotlights
}

/** Builds O(1) lookup tables over `places.json` for fast depot & city resolution. */
export function indexMarketPlaces(places: readonly Destination[] | null | undefined): MarketPlaceIndex {
  const byCompanyIdAndCity = new Map<string, Destination>()
  const byCompanyNameAndCity = new Map<string, Destination>()
  const byCityId = new Map<string, Destination>()

  if (!places || places.length === 0) {
    return { byCompanyIdAndCity, byCompanyNameAndCity, byCityId }
  }

  for (const place of places) {
    const cityKey = place.cityId?.trim().toLowerCase()
    if (!cityKey) continue

    if (place.kind === 'city') {
      byCityId.set(cityKey, place)
    } else if (!byCityId.has(cityKey)) {
      byCityId.set(cityKey, place)
    }

    if (place.kind === 'company' || place.kind === 'dealer' || place.kind === 'fuel') {
      if (place.companyId) {
        const key = `${place.companyId.trim().toLowerCase()}|${cityKey}`
        if (!byCompanyIdAndCity.has(key) || place.kind === 'company') {
          byCompanyIdAndCity.set(key, place)
        }
      }
      for (const candidateName of [place.name, place.localized]) {
        if (!candidateName) continue
        const key = `${fold(candidateName)}|${cityKey}`
        if (!byCompanyNameAndCity.has(key) || place.kind === 'company') {
          byCompanyNameAndCity.set(key, place)
        }
      }
    }
  }

  return { byCompanyIdAndCity, byCompanyNameAndCity, byCityId }
}

/** Resolves the best GPS destination for an offer's pickup company (depot preferred, city center fallback). */
export function matchPickupPlace(index: MarketPlaceIndex, offer: JobMarketOffer): MatchedPickup | null {
  const cityKey = offer.sourceCityId.trim().toLowerCase()
  const companyKey = offer.sourceCompanyId.trim().toLowerCase()

  const exact = index.byCompanyIdAndCity.get(`${companyKey}|${cityKey}`)
  if (exact) return { place: exact, matchedDepot: true }

  const byName = index.byCompanyNameAndCity.get(`${fold(offer.sourceCompanyName)}|${cityKey}`)
  if (byName) return { place: byName, matchedDepot: true }

  const byIdAsName = index.byCompanyNameAndCity.get(`${fold(companyKey)}|${cityKey}`)
  if (byIdAsName) return { place: byIdAsName, matchedDepot: true }

  const cityFallback = index.byCityId.get(cityKey)
  if (cityFallback) return { place: cityFallback, matchedDepot: false }

  return null
}

export interface ComputeMarketOptions {
  snapshot: JobMarketSnapshot
  filter: MarketFilterState
  truckPos: [number, number] | null
  liveGameTime: number
  nextRestStopMinutes: number | null
  fuelRangeKm: number | null
  placeIndex: MarketPlaceIndex
  mapScale: number
  labels: readonly MapLabel[] | undefined
  ownedGarages: readonly string[]
  headquarters: string | null
  mph: boolean
  isZh: boolean
}

/**
 * Full reactive pipeline: prunes expired offers, enriches with real-time pickup distance and HOS/garage context,
 * applies active filters, runs the 0-100 Smart Dispatch scoring model, selects Hero Spotlights, and sorts.
 */
export function computeMarketView(opts: ComputeMarketOptions): ComputedMarketView {
  const {
    snapshot,
    filter,
    truckPos,
    liveGameTime,
    nextRestStopMinutes,
    fuelRangeKm,
    placeIndex,
    mapScale,
    labels,
    ownedGarages,
    headquarters,
    mph,
    isZh,
  } = opts

  const isQuick = filter.mode === 'quick'
  const nowTime = liveGameTime > 0 ? liveGameTime : snapshot.saveGameTime
  const truckLngLat = !isQuick && truckPos ? toLngLat(truckPos[0], truckPos[1]) : null
  const ownedSet = !isQuick ? new Set(ownedGarages.map((c) => c.toLowerCase())) : null
  const hqLower = !isQuick ? (headquarters?.toLowerCase() ?? null) : null
  const queryTokens = fold(filter.query.trim())
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

  let totalInMode = 0
  const filtered: EnrichedJobOffer[] = []

  for (const offer of snapshot.offers) {
    // 1. Prune expired offers against live simulator clock.
    if (nowTime > 0 && offer.expirationTime > 0 && offer.expirationTime <= nowTime) {
      continue
    }

    // 2. Select active market mode payout.
    const payout = isQuick ? (offer.quick ?? null) : offer.freight
    if (!payout) continue
    totalInMode += 1

    // 3. Attribute filters (cheap checks before distance & localization).
    if (filter.discoveredOnly && !offer.sourceDiscovered) continue
    if (filter.urgentOnly && offer.urgency < 1) continue
    if (filter.valuableOnly && !offer.valuable) continue
    if (filter.fragileOnly && !offer.fragile) continue
    if (filter.adrOnly && offer.adrClass === 0) continue
    if (filter.heavyOnly && !offer.heavy && !offer.overweight) continue

    // 4. Real-time pickup distance (Freight Market only — Quick Jobs teleport straight into employer's truck).
    const matched = isQuick ? null : matchPickupPlace(placeIndex, offer)
    const pickupDistanceKm =
      !isQuick && matched && truckLngLat ? (metresBetween(truckLngLat, matched.place.at) * mapScale) / 1000 : null

    if (!isQuick && filter.radiusKm !== 'all') {
      if (pickupDistanceKm === null || pickupDistanceKm > filter.radiusKm) continue
    }

    // 5. Localized display strings & keyword search.
    const sourceCity = resolveMarketCity(offer.sourceCityName, offer.sourceCityNative, labels, isZh)
    const destCity = resolveMarketCity(offer.destCityName, offer.destCityNative, labels, isZh)
    const sourceCompany = resolveLocalizedCompany(offer.sourceCompanyName, isZh)
    const destCompany = resolveLocalizedCompany(offer.destCompanyName, isZh)

    const searchHaystack = fold(
      `${offer.cargoName} ${offer.cargoId} ${sourceCity} ${offer.sourceCityNative} ${sourceCompany} ${offer.sourceCompanyName} ${destCity} ${offer.destCityNative} ${destCompany} ${offer.destCompanyName}`,
    )
    if (queryTokens.length > 0 && !queryTokens.every((token) => searchHaystack.includes(token))) {
      continue
    }

    // Quick Jobs: employer covers truck, fuel, ferry fees, and there is zero deadhead to pickup.
    const netReward = isQuick ? payout.totalReward : Math.max(0, payout.totalReward - offer.ferryPrice)
    const totalTripKm = isQuick
      ? Math.max(1, offer.distanceKm)
      : Math.max(1, offer.distanceKm + (pickupDistanceKm ?? 0))
    const effectiveRatePerKm = isQuick ? payout.unitPricePerKm : netReward / totalTripKm
    const remainingMinutes =
      nowTime > 0 && offer.expirationTime > 0 ? Math.max(0, offer.expirationTime - nowTime) : null

    const destCityLower = offer.destCityId.toLowerCase()
    const destIsHq = !isQuick && hqLower !== null && destCityLower === hqLower
    const destHasGarage = !isQuick && (destIsHq || (ownedSet?.has(destCityLower) ?? false))

    const estDriveMinutes = Math.round((totalTripKm / 68) * 60) + offer.ferryTime
    const fitsCurrentHos =
      nextRestStopMinutes !== null && nextRestStopMinutes > 0 && estDriveMinutes <= nextRestStopMinutes
    const fitsCurrentFuel = !isQuick && fuelRangeKm !== null && fuelRangeKm > 0 && totalTripKm <= fuelRangeKm * 0.9

    filtered.push({
      raw: offer,
      payout,
      sourceCity,
      sourceCompany,
      destCity,
      destCompany,
      cargoName: offer.cargoName,
      cargoMassText: formatCargoMass(offer.cargoMassKg, mph),
      pickupPlace: matched?.place ?? null,
      matchedDepot: matched?.matchedDepot ?? false,
      pickupDistanceKm,
      netReward,
      effectiveRatePerKm,
      remainingMinutes,
      destIsHq,
      destHasGarage,
      fitsCurrentHos,
      fitsCurrentFuel,
      score: { netRate: 0, proximity: 0, volume: 0, feasibility: 0, total: 0 },
      reasons: [],
      honorBadges: [],
      searchHaystack,
    })
  }

  // 6. Score every candidate in the active pool and elect Hero Spotlights + Honor Badges.
  const spotlights = scoreAndElectSpotlights(filtered, filter.mode)

  // 7. Apply requested sort order with stable deterministic tie-breakers.
  sortEnrichedOffers(filtered, filter.sortBy, filter.sortDir, filter.mode)

  return { totalInMode, items: filtered, spotlights }
}

function resolveMarketCity(
  localizedFromDef: string,
  nativeFromDef: string,
  labels: readonly MapLabel[] | undefined,
  isZh: boolean,
): string {
  // Prefer game locale string if already CJK when UI is Chinese, else consult freight CITY_ZH + map labels.
  if (isZh && /[\u4e00-\u9fff]/.test(localizedFromDef)) {
    return localizedFromDef
  }
  const fromFreight = resolveLocalizedCity(nativeFromDef, labels, isZh)
  if (fromFreight !== '--' && fromFreight !== nativeFromDef) {
    return fromFreight
  }
  return localizedFromDef || nativeFromDef || '--'
}

function quantile(sortedAsc: readonly number[], q: number): number {
  if (sortedAsc.length === 0) return 0
  const idx = Math.max(0, Math.min(sortedAsc.length - 1, Math.floor(q * (sortedAsc.length - 1))))
  return sortedAsc[idx]
}

function scoreAndElectSpotlights(items: EnrichedJobOffer[], mode: MarketMode): MarketSpotlights {
  if (items.length === 0) {
    return { bestOverall: null, nearbyBest: null, rateKing: null, topPayout: null }
  }

  const isQuick = mode === 'quick'
  const eligible = items.filter((item) => item.raw.skillUnlocked)
  const refPool = eligible.length > 0 ? eligible : items

  // For Quick Jobs, exclude <80 km fixed-fee micro-hauls from the rate upper anchor so 1 km jobs don't skew scores.
  const rateRefPool = isQuick
    ? (() => {
        const nonMicro = refPool.filter((i) => i.raw.distanceKm >= 80)
        return nonMicro.length > 0 ? nonMicro : refPool
      })()
    : refPool

  const rates = rateRefPool.map((i) => i.effectiveRatePerKm).sort((a, b) => a - b)
  const logPays = refPool.map((i) => Math.log1p(Math.max(0, i.netReward))).sort((a, b) => a - b)

  const rateLow = quantile(rates, 0.1)
  const rateHigh = Math.max(rateLow + 1, quantile(rates, 0.96))
  const payLow = quantile(logPays, 0.1)
  const payHigh = Math.max(payLow + 0.2, quantile(logPays, 0.96))

  for (const item of items) {
    const rateNorm = clamp01((item.effectiveRatePerKm - rateLow) / (rateHigh - rateLow))
    const payNorm = clamp01((Math.log1p(Math.max(0, item.netReward)) - payLow) / (payHigh - payLow))
    const microDampener = item.raw.distanceKm < 120 ? (item.raw.distanceKm / 120) ** 0.7 : 1

    let netRate: number
    let proximity: number
    let volume: number
    let feasibility: number

    if (isQuick) {
      // Quick Jobs: 100% position- & deadhead-independent (55 unit rate + 30 volume + 15 HOS/schedule/value).
      const rateMicroDampener = item.raw.distanceKm < 80 ? 0.55 + 0.45 * (item.raw.distanceKm / 80) : 1
      netRate = Math.round(rateNorm * rateMicroDampener * 55)
      proximity = 0
      volume = Math.round(30 * payNorm * microDampener)

      let feas = 5
      if (item.fitsCurrentHos) feas += 4
      if (item.raw.skillUnlocked) {
        if (item.raw.urgency === 2) feas += 3
        else if (item.raw.urgency === 1) feas += 2
      }
      if (item.raw.valuable || item.raw.fragile || item.raw.adrClass > 0) feas += 2
      if (item.remainingMinutes !== null) {
        if (item.remainingMinutes < 30) feas -= 5
        else if (item.remainingMinutes >= 90) feas += 1
      } else {
        feas += 1
      }
      feasibility = Math.max(0, Math.min(15, Math.round(feas)))
    } else {
      // Freight Market: 45 net deadhead rate + 25 pickup proximity + 15 volume + 15 HOS/garage/expiry.
      netRate = Math.round(rateNorm * 45)

      proximity = 15
      if (item.pickupDistanceKm !== null) {
        const pickup = item.pickupDistanceKm
        const nearFactor = Math.exp(-pickup / 190)
        const deadheadRatio = pickup / Math.max(1, item.raw.distanceKm + pickup)
        const effFactor = Math.max(0, 1 - deadheadRatio * 1.6)
        proximity = Math.round(25 * (0.62 * nearFactor + 0.38 * effFactor))
      }

      volume = Math.round(15 * payNorm * microDampener)

      let feas = 6
      if (item.fitsCurrentHos) feas += 3
      if (item.destIsHq) feas += 3
      else if (item.destHasGarage) feas += 2
      if (item.raw.urgency >= 1 && item.raw.skillUnlocked) feas += 2
      if (item.raw.ferryPrice === 0) feas += 1

      if (item.remainingMinutes !== null && item.pickupDistanceKm !== null) {
        const pickupEtaMins = Math.ceil((item.pickupDistanceKm / 65) * 60) + 15
        if (item.remainingMinutes < pickupEtaMins) {
          feas -= 12
        } else if (item.remainingMinutes < pickupEtaMins + 45) {
          feas -= 4
        }
      }
      feasibility = Math.max(0, Math.min(15, Math.round(feas)))
    }

    let total = Math.max(1, Math.min(100, netRate + proximity + volume + feasibility))
    if (!item.raw.skillUnlocked) {
      total = Math.min(total, 35)
    }

    item.score = { netRate, proximity, volume, feasibility, total }
    item.reasons = buildReasons(item, mode)
  }

  // Elect 3 complementary unlocked Spotlight picks (deduplicated where possible).
  const unlocked = items.filter((item) => item.raw.skillUnlocked)
  if (unlocked.length === 0) {
    return { bestOverall: null, nearbyBest: null, rateKing: null, topPayout: null }
  }

  const byScore = [...unlocked].sort(
    (a, b) =>
      b.score.total - a.score.total ||
      b.effectiveRatePerKm - a.effectiveRatePerKm ||
      b.netReward - a.netReward ||
      a.raw.id.localeCompare(b.raw.id),
  )
  const bestOverall = byScore[0] ?? null

  // Nearby Best: Freight Market only (Quick Jobs teleport to employer's truck).
  let nearbyBest: EnrichedJobOffer | null = null
  if (!isQuick) {
    const withDist = unlocked.filter((i) => i.pickupDistanceKm !== null)
    let nearbyPool = withDist.filter((i) => (i.pickupDistanceKm ?? Infinity) <= 160)
    if (nearbyPool.length === 0 && withDist.length > 0) {
      const distSorted = [...withDist].sort(
        (a, b) => (a.pickupDistanceKm ?? Infinity) - (b.pickupDistanceKm ?? Infinity),
      )
      nearbyPool = distSorted.slice(0, Math.max(1, Math.ceil(distSorted.length * 0.25)))
    }
    const nearbySorted = [...nearbyPool].sort(
      (a, b) =>
        b.score.total - a.score.total ||
        (a.pickupDistanceKm ?? Infinity) - (b.pickupDistanceKm ?? Infinity) ||
        b.effectiveRatePerKm - a.effectiveRatePerKm,
    )
    nearbyBest = nearbySorted.find((c) => c.raw.id !== bestOverall?.raw.id) ?? nearbySorted[0] ?? null
  }

  // Rate King: highest unit/net rate (in Quick Jobs prefer >= 100 km hauls to avoid 1 km fixed-fee outliers).
  const rateKingPool = isQuick
    ? (() => {
        const realHauls = unlocked.filter((i) => i.raw.distanceKm >= 100)
        return realHauls.length > 0 ? realHauls : unlocked
      })()
    : unlocked
  const rateKingSorted = [...rateKingPool].sort(
    (a, b) => b.effectiveRatePerKm - a.effectiveRatePerKm || b.netReward - a.netReward,
  )
  const rateKing = isQuick
    ? (rateKingSorted.find((c) => c.raw.id !== bestOverall?.raw.id) ?? rateKingSorted[0] ?? null)
    : (rateKingSorted[0] ?? null)

  // Top Payout: highest payout among solid-rate loads.
  const minNetRateForTopPay = isQuick ? 22 : 18
  const highPayPool = unlocked.filter((i) => i.score.netRate >= minNetRateForTopPay)
  const payPool = highPayPool.length > 0 ? highPayPool : unlocked
  const paySorted = [...payPool].sort(
    (a, b) => b.netReward - a.netReward || b.effectiveRatePerKm - a.effectiveRatePerKm,
  )
  const secondSlotId = isQuick ? rateKing?.raw.id : nearbyBest?.raw.id
  const topPayout =
    paySorted.find((c) => c.raw.id !== bestOverall?.raw.id && c.raw.id !== secondSlotId) ??
    paySorted.find((c) => c.raw.id !== bestOverall?.raw.id) ??
    paySorted[0] ??
    null

  for (const item of items) {
    const badges: HonorBadge[] = []
    if (bestOverall && item.raw.id === bestOverall.raw.id) badges.push('bestOverall')
    if (nearbyBest && item.raw.id === nearbyBest.raw.id && item.raw.id !== bestOverall?.raw.id) {
      badges.push('nearbyBest')
    }
    if (rateKing && item.raw.id === rateKing.raw.id && item.raw.id !== bestOverall?.raw.id) {
      badges.push('rateKing')
    }
    if (topPayout && item.raw.id === topPayout.raw.id && item.raw.id !== bestOverall?.raw.id) {
      badges.push('topPayout')
    }
    if (!isQuick) {
      if (item.destIsHq) badges.push('returnHq')
      else if (item.destHasGarage) badges.push('returnGarage')
    }
    item.honorBadges = badges.slice(0, 2)
  }

  return { bestOverall, nearbyBest, rateKing, topPayout }
}

function buildReasons(item: EnrichedJobOffer, mode: MarketMode): RecommendReason[] {
  const out: RecommendReason[] = []
  if (mode === 'quick') {
    if (item.score.netRate >= 38) {
      out.push({ kind: 'highUnitRate', ratePerKm: item.payout.unitPricePerKm })
    }
    if (item.score.volume >= 22) {
      out.push({ kind: 'topPayout' })
    }
    if (item.fitsCurrentHos) {
      out.push({ kind: 'hosDirect' })
    }
    if (item.raw.urgency >= 1) {
      out.push({ kind: 'urgentBonus' })
    } else if (item.raw.valuable) {
      out.push({ kind: 'valuableCargo' })
    }
    if (out.length < 2) {
      out.push({ kind: 'companyTruck' })
    }
    return out.slice(0, 3)
  }

  if (item.pickupDistanceKm !== null && item.pickupDistanceKm <= 90) {
    out.push({ kind: 'nearPickup', distanceKm: item.pickupDistanceKm })
  }
  if (item.score.netRate >= 34) {
    out.push({ kind: 'highNetRate', ratePerKm: item.effectiveRatePerKm })
  }
  if (item.destIsHq) {
    out.push({ kind: 'returnHq' })
  } else if (item.destHasGarage) {
    out.push({ kind: 'returnGarage' })
  }
  if (item.fitsCurrentHos) {
    out.push({ kind: 'hosDirect' })
  }
  if (item.raw.urgency >= 1) {
    out.push({ kind: 'urgentBonus' })
  } else if (item.raw.valuable) {
    out.push({ kind: 'valuableCargo' })
  }
  if (item.score.volume >= 12) {
    out.push({ kind: 'topPayout' })
  }
  if (item.raw.ferryPrice === 0 && item.raw.distanceKm >= 350 && out.length < 3) {
    out.push({ kind: 'noFerry' })
  }
  return out.slice(0, 3)
}

function sortEnrichedOffers(
  items: EnrichedJobOffer[],
  sortBy: MarketSortBy,
  sortDir: SortDirection,
  mode: MarketMode,
): void {
  const effectiveSortBy: MarketSortBy =
    mode === 'quick'
      ? sortBy === 'pickupDistanceKm'
        ? 'recommended'
        : sortBy === 'effectiveRate'
          ? 'unitPrice'
          : sortBy
      : sortBy
  const dir = sortDir === 'asc' ? 1 : -1
  items.sort((a, b) => {
    // Always keep unknown pickup distances at the bottom when sorting by pickupDistanceKm.
    if (effectiveSortBy === 'pickupDistanceKm') {
      const aKnown = a.pickupDistanceKm !== null
      const bKnown = b.pickupDistanceKm !== null
      if (aKnown !== bKnown) return aKnown ? -1 : 1
    }
    if (effectiveSortBy === 'remainingMinutes') {
      const aKnown = a.remainingMinutes !== null
      const bKnown = b.remainingMinutes !== null
      if (aKnown !== bKnown) return aKnown ? -1 : 1
    }

    const diff = metricOf(a, effectiveSortBy) - metricOf(b, effectiveSortBy)
    if (Math.abs(diff) > 1e-6) {
      return diff * dir
    }
    // Stable secondary order: score desc -> net rate desc -> total reward desc -> id asc.
    return (
      b.score.total - a.score.total ||
      b.effectiveRatePerKm - a.effectiveRatePerKm ||
      b.netReward - a.netReward ||
      a.raw.id.localeCompare(b.raw.id)
    )
  })
}

function metricOf(item: EnrichedJobOffer, sortBy: MarketSortBy): number {
  switch (sortBy) {
    case 'recommended':
      return item.score.total
    case 'unitPrice':
      return item.payout.unitPricePerKm
    case 'effectiveRate':
      return item.effectiveRatePerKm
    case 'totalReward':
      return item.payout.totalReward
    case 'distanceKm':
      return item.raw.distanceKm
    case 'pickupDistanceKm':
      return item.pickupDistanceKm ?? Number.POSITIVE_INFINITY
    case 'remainingMinutes':
      return item.remainingMinutes ?? Number.POSITIVE_INFINITY
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

/** Formats a distance in km into `km` or `mi` according to profile units. */
export function formatMarketDistance(km: number | null, mph: boolean): string {
  if (km === null || !Number.isFinite(km)) return '--'
  if (mph) {
    const miles = km * 0.621371
    return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles).toLocaleString()} mi`
  }
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`
}

/** Formats a per-km unit price into `€/km` (metric) or `$/mi` (imperial). */
export function formatMarketRate(ratePerKm: number, mph: boolean): string {
  if (!Number.isFinite(ratePerKm) || ratePerKm <= 0) return '--'
  if (mph) {
    const perMi = ratePerKm / 0.621371
    return `$${perMi.toFixed(1)}/mi`
  }
  return `${ratePerKm.toFixed(1)} €/km`
}

/** Formats a radius chip label for metric or imperial display. */
export function formatRadiusChip(radiusKm: RadiusFilterKm, allLabel: string, mph: boolean): string {
  if (radiusKm === 'all') return allLabel
  if (mph) {
    const mi = Math.round((radiusKm * 0.621371) / 10) * 10
    return `≤${mi} mi`
  }
  return `≤${radiusKm} km`
}

/** Sample Freight Market dataset for `?preview` / `?demo` browser testing. */
export function createPreviewJobMarket(isZh: boolean): {
  snapshot: JobMarketSnapshot
  places: Destination[]
  telemetry: Pick<Telemetry, 'x' | 'z' | 'gameTime' | 'nextRestStop' | 'fuelRange'>
  ownedGarages: string[]
  headquarters: string
} {
  // Truck located near Duisburg (0, 0) on preview map (scale 19).
  const places: Destination[] = [
    {
      kind: 'company',
      companyId: 'itcc',
      name: 'ITCC',
      city: isZh ? '杜伊斯堡' : 'Duisburg',
      cityId: 'duisburg',
      at: toLngLat(850, 420),
      node: '1001',
    },
    {
      kind: 'company',
      companyId: 'eurogoodies',
      name: 'EuroGoodies',
      city: isZh ? '杜塞尔多夫' : 'Düsseldorf',
      cityId: 'dusseldorf',
      at: toLngLat(2200, 1400),
      node: '1002',
    },
    {
      kind: 'company',
      companyId: 'transinet',
      name: 'Transinet',
      city: isZh ? '科隆' : 'Cologne',
      cityId: 'cologne',
      at: toLngLat(3600, 2900),
      node: '1003',
    },
    {
      kind: 'company',
      companyId: 'kaarfor',
      name: 'Kaarfor',
      city: isZh ? '阿姆斯特丹' : 'Amsterdam',
      cityId: 'amsterdam',
      at: toLngLat(-6200, -4800),
      node: '1004',
    },
    {
      kind: 'company',
      companyId: 'bcp',
      name: 'BCP',
      city: isZh ? '汉堡' : 'Hamburg',
      cityId: 'hamburg',
      at: toLngLat(12800, -11200),
      node: '1005',
    },
    {
      kind: 'company',
      companyId: 'tradeaux',
      name: 'TradeAux',
      city: isZh ? '加来' : 'Calais',
      cityId: 'calais',
      at: toLngLat(-18500, 4100),
      node: '1006',
    },
    {
      kind: 'company',
      companyId: 'sanbuilders',
      name: 'Sanbuilders',
      city: isZh ? '柏林' : 'Berlin',
      cityId: 'berlin',
      at: toLngLat(21000, -4000),
      node: '1007',
    },
  ]

  const makeOffer = (partial: Omit<JobMarketOffer, 'quick'> & { quickRatio?: number | null }): JobMarketOffer => {
    const { quickRatio = 0.74, ...rest } = partial
    const quick: PayoutBreakdown | null =
      rest.hasCompanyTruck && quickRatio !== null
        ? {
            fixedRevenue: 350,
            baseRevenue: Math.round(rest.freight.baseRevenue * quickRatio),
            levelBonus: Math.round(rest.freight.levelBonus * quickRatio),
            skillBonus: Math.round(rest.freight.skillBonus * quickRatio),
            urgencyBonus: Math.round(rest.freight.urgencyBonus * quickRatio),
            totalReward: Math.round(rest.freight.totalReward * quickRatio),
            unitPricePerKm: Math.round(rest.freight.unitPricePerKm * quickRatio * 10) / 10,
          }
        : null
    return { ...rest, quick }
  }

  const offers: JobMarketOffer[] = [
    // #1 Best Overall: very close pickup (~18 km), high net rate, heads to HQ Berlin, fits HOS!
    makeOffer({
      id: 'preview-best-overall',
      sourceCompanyId: 'itcc',
      sourceCompanyName: 'ITCC',
      sourceCityId: 'duisburg',
      sourceCityName: isZh ? '杜伊斯堡' : 'Duisburg',
      sourceCityNative: 'Duisburg',
      destCompanyId: 'eurogoodies',
      destCompanyName: 'EuroGoodies',
      destCityId: 'berlin',
      destCityName: isZh ? '柏林' : 'Berlin',
      destCityNative: 'Berlin',
      cargoId: 'medical_vaccines',
      cargoName: isZh ? '精密医疗疫苗' : 'Medical Vaccines',
      cargoMassKg: 6400,
      unitsCount: 28,
      distanceKm: 536,
      urgency: 2,
      expirationTime: 18480,
      ferryTime: 0,
      ferryPrice: 0,
      adrClass: 0,
      fragile: true,
      valuable: true,
      heavy: false,
      overweight: false,
      isArticulated: false,
      hasCompanyTruck: true,
      companyTruck: 'scania_s_2016_4x2',
      trailerDefinition: 'trailer_def.scs.box.single_3.reefer',
      sourceDiscovered: true,
      skillUnlocked: true,
      estimated: false,
      freight: {
        fixedRevenue: 600,
        baseRevenue: 19600,
        levelBonus: 5880,
        skillBonus: 9800,
        urgencyBonus: 5880,
        totalReward: 41760,
        unitPricePerKm: 77.9,
      },
    }),
    // #2 Best Nearby: Düsseldorf (~49 km), solid ADR quick turnaround
    makeOffer({
      id: 'preview-nearby-adr',
      sourceCompanyId: 'eurogoodies',
      sourceCompanyName: 'EuroGoodies',
      sourceCityId: 'dusseldorf',
      sourceCityName: isZh ? '杜塞尔多夫' : 'Düsseldorf',
      sourceCityNative: 'Düsseldorf',
      destCompanyId: 'kaarfor',
      destCompanyName: 'Kaarfor',
      destCityId: 'amsterdam',
      destCityName: isZh ? '阿姆斯特丹' : 'Amsterdam',
      destCityNative: 'Amsterdam',
      cargoId: 'dynamite',
      cargoName: isZh ? '工业雷管 (ADR)' : 'Dynamite (ADR)',
      cargoMassKg: 14200,
      unitsCount: 30,
      distanceKm: 248,
      urgency: 1,
      expirationTime: 18120,
      ferryTime: 0,
      ferryPrice: 0,
      adrClass: 1,
      fragile: false,
      valuable: true,
      heavy: false,
      overweight: false,
      isArticulated: false,
      hasCompanyTruck: true,
      companyTruck: 'daf_2021_xg_4x2',
      trailerDefinition: 'trailer_def.scs.box.single_3.dryvan',
      sourceDiscovered: true,
      skillUnlocked: true,
      estimated: false,
      freight: {
        fixedRevenue: 600,
        baseRevenue: 9800,
        levelBonus: 2940,
        skillBonus: 3920,
        urgencyBonus: 1960,
        totalReward: 19220,
        unitPricePerKm: 77.5,
      },
    }),
    // #3 Top Payout: Huge long haul from Cologne (~88 km away) to Madrid
    makeOffer({
      id: 'preview-top-payout',
      sourceCompanyId: 'transinet',
      sourceCompanyName: 'Transinet',
      sourceCityId: 'cologne',
      sourceCityName: isZh ? '科隆' : 'Cologne',
      sourceCityNative: 'Cologne',
      destCompanyId: 'sanbuilders',
      destCompanyName: 'Sanbuilders',
      destCityId: 'madrid',
      destCityName: isZh ? '马德里' : 'Madrid',
      destCityNative: 'Madrid',
      cargoId: 'helicopter',
      cargoName: isZh ? '轻型直升机机身' : 'Helicopter Airframe',
      cargoMassKg: 26500,
      unitsCount: 1,
      distanceKm: 1680,
      urgency: 1,
      expirationTime: 19200,
      ferryTime: 0,
      ferryPrice: 0,
      adrClass: 0,
      fragile: true,
      valuable: true,
      heavy: true,
      overweight: true,
      isArticulated: false,
      hasCompanyTruck: true,
      companyTruck: 'volvo_fh16_2024_6x4',
      trailerDefinition: 'trailer_def.scs.lowloader.single_4',
      sourceDiscovered: true,
      skillUnlocked: true,
      estimated: false,
      freight: {
        fixedRevenue: 600,
        baseRevenue: 54000,
        levelBonus: 16200,
        skillBonus: 24300,
        urgencyBonus: 10800,
        totalReward: 105900,
        unitPricePerKm: 63.0,
      },
    }),
    // High nominal rate but far away + ferry cost -> demonstrates smart deadhead penalty
    makeOffer({
      id: 'preview-ferry-far',
      sourceCompanyId: 'tradeaux',
      sourceCompanyName: 'TradeAux',
      sourceCityId: 'calais',
      sourceCityName: isZh ? '加来' : 'Calais',
      sourceCityNative: 'Calais',
      destCompanyId: 'kaarfor',
      destCompanyName: 'Kaarfor',
      destCityId: 'london',
      destCityName: isZh ? '伦敦' : 'London',
      destCityNative: 'London',
      cargoId: 'electronics',
      cargoName: isZh ? '服务器机柜' : 'Server Racks',
      cargoMassKg: 11800,
      unitsCount: 22,
      distanceKm: 215,
      urgency: 2,
      expirationTime: 17960,
      ferryTime: 75,
      ferryPrice: 1200,
      adrClass: 0,
      fragile: true,
      valuable: true,
      heavy: false,
      overweight: false,
      isArticulated: false,
      hasCompanyTruck: false,
      companyTruck: null,
      trailerDefinition: 'trailer_def.scs.box.single_3.dryvan',
      sourceDiscovered: true,
      skillUnlocked: true,
      estimated: false,
      freight: {
        fixedRevenue: 600,
        baseRevenue: 8400,
        levelBonus: 2520,
        skillBonus: 3780,
        urgencyBonus: 2520,
        totalReward: 17820,
        unitPricePerKm: 82.9,
      },
    }),
    // Standard regional haul from Amsterdam (~149 km)
    makeOffer({
      id: 'preview-amsterdam-std',
      sourceCompanyId: 'kaarfor',
      sourceCompanyName: 'Kaarfor',
      sourceCityId: 'amsterdam',
      sourceCityName: isZh ? '阿姆斯特丹' : 'Amsterdam',
      sourceCityNative: 'Amsterdam',
      destCompanyId: 'bcp',
      destCompanyName: 'BCP',
      destCityId: 'hamburg',
      destCityName: isZh ? '汉堡' : 'Hamburg',
      destCityNative: 'Hamburg',
      cargoId: 'fresh_flowers',
      cargoName: isZh ? '冷链鲜切花' : 'Fresh Cut Flowers',
      cargoMassKg: 9200,
      unitsCount: 24,
      distanceKm: 462,
      urgency: 0,
      expirationTime: 18600,
      ferryTime: 0,
      ferryPrice: 0,
      adrClass: 0,
      fragile: true,
      valuable: false,
      heavy: false,
      overweight: false,
      isArticulated: false,
      hasCompanyTruck: true,
      companyTruck: 'mercedes_actros_2014_4x2',
      trailerDefinition: 'trailer_def.scs.box.single_3.reefer',
      sourceDiscovered: true,
      skillUnlocked: true,
      estimated: false,
      freight: {
        fixedRevenue: 600,
        baseRevenue: 11200,
        levelBonus: 3360,
        skillBonus: 3920,
        urgencyBonus: 0,
        totalReward: 19080,
        unitPricePerKm: 41.3,
      },
    }),
    // Skill-locked ADR corrosive haul (demonstrates exclusion from Hero Spotlight)
    makeOffer({
      id: 'preview-locked-adr',
      sourceCompanyId: 'bcp',
      sourceCompanyName: 'BCP',
      sourceCityId: 'hamburg',
      sourceCityName: isZh ? '汉堡' : 'Hamburg',
      sourceCityNative: 'Hamburg',
      destCompanyId: 'itcc',
      destCompanyName: 'ITCC',
      destCityId: 'munich',
      destCityName: isZh ? '慕尼黑' : 'Munich',
      destCityNative: 'Munich',
      cargoId: 'sulfuric',
      cargoName: isZh ? '浓硫酸槽罐' : 'Sulfuric Acid',
      cargoMassKg: 21500,
      unitsCount: 95,
      distanceKm: 785,
      urgency: 2,
      expirationTime: 18900,
      ferryTime: 0,
      ferryPrice: 0,
      adrClass: 8,
      fragile: false,
      valuable: true,
      heavy: false,
      overweight: false,
      isArticulated: true,
      hasCompanyTruck: false,
      companyTruck: null,
      trailerDefinition: 'trailer_def.scs.chem.double',
      sourceDiscovered: true,
      skillUnlocked: false,
      estimated: false,
      freight: {
        fixedRevenue: 600,
        baseRevenue: 34200,
        levelBonus: 10260,
        skillBonus: 15390,
        urgencyBonus: 10260,
        totalReward: 70710,
        unitPricePerKm: 90.1,
      },
    }),
  ]

  return {
    snapshot: {
      saveTimestampMs: Date.now() - 12_000,
      saveGameTime: 17_640,
      saveSlot: 'quicksave',
      quickSaveBound: true,
      quickSaveKeyLabel: 'Scroll Lock',
      playerLevel: 20,
      skills: {
        experiencePoints: 52_400,
        adr: 31,
        longDist: 6,
        heavy: 5,
        fragile: 4,
        urgent: 4,
        mechanical: 3,
      },
      offers,
    },
    places,
    telemetry: {
      x: 0,
      z: 0,
      gameTime: 17_640,
      nextRestStop: 540,
      fuelRange: 1120,
    },
    ownedGarages: ['berlin', 'amsterdam'],
    headquarters: 'berlin',
  }
}

export { formatCurrency, formatDuration }
