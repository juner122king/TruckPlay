import type {
  JobInfo,
  JobMarketOffer,
  JobMarketSnapshot,
  PayoutBreakdown,
  RouteTargetInfo,
  Telemetry,
} from '../../../shared/host'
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
 * - 4-tier pickup depot matching (companyId+cityId -> name+cityId -> city-radius spatial & dealer fallback -> city fallback)
 * - Live road-adjusted pickup deadhead (1.25x circuity scaled to ETS2 1:19 / ATS 1:20), HOS ETA & live expiry pruning
 * - 0..100 composite Smart Dispatch scoring (net deadhead+ferry rate, hardcore proximity, volume dampener, feasibility & outbound liquidity)
 * - 3 complementary Spotlight picks (Best Overall, Best Nearby / Rate King, Top Payout) + semantic honor badges
 * - 7 bi-directional sort modes + multi-dimensional filtering & folded keyword search
 */

const ROAD_CIRCUITY_FACTOR = 1.25
/** Untagged depots (> CITY_REACH outside every city box): remote mines, quarries, farms, oilfields, ports. */
const DEPOT_UNTAGGED_SEARCH_RADIUS_M = 25_000
/** Cross-city-tagged depots in tight metro/border clusters (e.g. Ruhr, Benelux, Bay Area). */
const DEPOT_BORDER_SEARCH_RADIUS_M = 10_000
/** Cross-city-tagged outskirts depots whose distance from their tagged city center >= TAGGED_CITY_CORE_GUARD_M. */
const DEPOT_OUTSKIRTS_SEARCH_RADIUS_M = 20_000
const TAGGED_CITY_CORE_GUARD_M = 2_500
/** Effective-distance bonuses (metres) so nearby border depots aren't beaten by far untagged depots. */
const UNTAGGED_PRIORITY_BONUS_M = 1_500
const COMPANY_KIND_PRIORITY_BONUS_M = 500
const HOS_REST_STOP_MINUTES = 540
const MIN_ACTIVE_MARKET_FOR_DEADEND = 15

/** Maps ETS2 & ATS truck-dealer company slugs to `places.json` truck dealer brand names (`crates/mapdata/src/area.rs`). */
const DEALER_BRAND_BY_ID: Readonly<Record<string, readonly string[]>> = {
  daf: ['daf'],
  iveco: ['iveco'],
  man: ['man truck & bus', 'man'],
  mb: ['mercedes-benz truck & van', 'mercedes-benz', 'mercedes'],
  renault: ['renault trucks', 'renault'],
  scania: ['scania'],
  volvo: ['volvo trucks', 'volvo'],
  vlv: ['volvo trucks', 'volvo'],
  kenworth: ['kenworth'],
  kw: ['kenworth'],
  peterbilt: ['peterbilt'],
  pt: ['peterbilt'],
  westernstar: ['western star'],
  ws: ['western star'],
  mack: ['mack'],
  mk: ['mack'],
  freightliner: ['freightliner'],
  frt: ['freightliner'],
  international: ['international'],
  int: ['international'],
  ath: ['international', 'freightliner', 'western star'],
}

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
  | { kind: 'newDestination' }
  | { kind: 'activeHub'; count: number }
  | { kind: 'pickupExpiring' }

export interface ScoreBreakdown {
  /** Freight: 0..45 net deadhead rate; Quick Jobs: 0..55 pure unit haul rate */
  netRate: number
  /** Freight: 0..25 pickup proximity & low deadhead ratio; Quick Jobs: 0 (unused) */
  proximity: number
  /** Freight: 0..15 payout volume; Quick Jobs: 0..30 payout volume (both with micro-haul dampener) */
  volume: number
  /** 0..15: Freight = HOS + garage/HQ + outbound hub + exploration + urgency + expiry; Quick Jobs = HOS + urgency + cargo value + expiry */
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
  discoveredOnly: false,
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
  if (!isQuick && filter.discoveredOnly) count += 1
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
  byCompactNameAndCity: Map<string, Destination>
  byCityId: Map<string, Destination>
  byCityName: Map<string, Destination>
  depotsByCompanyId: Map<string, Destination[]>
  depotsByCompanyName: Map<string, Destination[]>
  depotsByCompactName: Map<string, Destination[]>
  dealersByCity: Map<string, Destination[]>
  dealers: Destination[]
}

export interface MatchedPickup {
  place: Destination
  matchedDepot: boolean
}

/** Fastest-path road-graph metrics from the truck to a pickup node (game-scaled metres & seconds + physical metres). */
export interface RoadDistanceMetric {
  gameLengthM: number
  gameSeconds: number
  physLengthM: number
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
  /** Effective pickup distance in km used for sorting & radius filtering (`pickupRoadDistanceKm ?? pickupStraightDistanceKm`). */
  pickupDistanceKm: number | null
  /** Real road-graph driving distance to pickup in km (`null` when offline road graph is unavailable or unreachable). */
  pickupRoadDistanceKm: number | null
  /** Game-scaled straight-line Euclidean pickup distance in km (`null` if coordinates unavailable). */
  pickupStraightDistanceKm: number | null
  /** Road-adjusted pickup deadhead estimate (`pickupRoadDistanceKm` when available, else `pickupStraightDistanceKm * 1.25`). */
  estPickupRoadKm: number | null
  /** Total payout minus ferry cost (never negative). */
  netReward: number
  /** Net reward divided by (haul distance + road-adjusted pickup deadhead distance), currency per km. */
  effectiveRatePerKm: number
  /** Scoring rate incorporating ferry time equivalent (`effectiveRatePerKm` adjusted by `(ferryTime/60)*55`). */
  scoreRatePerKm: number
  /** Remaining offer validity in game minutes (`null` if unknown). */
  remainingMinutes: number | null
  /** Estimated minutes to reach pickup depot including any required HOS rest (`null` in Quick Jobs or without coords). */
  pickupEtaMinutes: number | null
  /** Whether driving to the pickup depot requires an HOS rest stop along the way. */
  pickupNeedsRest: boolean
  /** Whether the offer will likely expire before the truck can drive to pickup (`Freight` mode only). */
  pickupUnreachable: boolean
  destIsHq: boolean
  destHasGarage: boolean
  /** Count of unlocked outbound offers departing from `destCityId` in the current snapshot. */
  destOutboundCount: number
  fitsCurrentHos: boolean
  fitsPickupFuel: boolean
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

function foldCompact(text: string): string {
  return fold(text).replace(/[^\p{L}\p{N}]+/gu, '')
}

function pushIndexedDepot(map: Map<string, Destination[]>, key: string, place: Destination): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(place)
  } else {
    map.set(key, [place])
  }
}

/** Builds O(1) lookup and spatial fallback tables over `places.json` for depot & city resolution. */
export function indexMarketPlaces(places: readonly Destination[] | null | undefined): MarketPlaceIndex {
  const byCompanyIdAndCity = new Map<string, Destination>()
  const byCompanyNameAndCity = new Map<string, Destination>()
  const byCompactNameAndCity = new Map<string, Destination>()
  const byCityId = new Map<string, Destination>()
  const byCityName = new Map<string, Destination>()
  const depotsByCompanyId = new Map<string, Destination[]>()
  const depotsByCompanyName = new Map<string, Destination[]>()
  const depotsByCompactName = new Map<string, Destination[]>()
  const dealersByCity = new Map<string, Destination[]>()
  const dealers: Destination[] = []

  if (!places || places.length === 0) {
    return {
      byCompanyIdAndCity,
      byCompanyNameAndCity,
      byCompactNameAndCity,
      byCityId,
      byCityName,
      depotsByCompanyId,
      depotsByCompanyName,
      depotsByCompactName,
      dealersByCity,
      dealers,
    }
  }

  for (const place of places) {
    const cityKey = place.cityId?.trim().toLowerCase()
    if (cityKey) {
      if (place.kind === 'city' || !byCityId.has(cityKey)) {
        byCityId.set(cityKey, place)
      }
    }
    if (place.kind === 'city') {
      for (const cityLabel of [place.name, place.localized]) {
        if (!cityLabel) continue
        const foldedCity = fold(cityLabel)
        if (foldedCity && !byCityName.has(foldedCity)) {
          byCityName.set(foldedCity, place)
        }
      }
    }

    if (place.kind !== 'company' && place.kind !== 'dealer' && place.kind !== 'fuel') {
      continue
    }

    if (place.kind === 'dealer') {
      dealers.push(place)
      if (cityKey) {
        pushIndexedDepot(dealersByCity, cityKey, place)
      }
    }

    if (place.companyId) {
      const idKey = place.companyId.trim().toLowerCase()
      pushIndexedDepot(depotsByCompanyId, idKey, place)
      if (cityKey) {
        const key = `${idKey}|${cityKey}`
        if (!byCompanyIdAndCity.has(key) || place.kind === 'company') {
          byCompanyIdAndCity.set(key, place)
        }
      }
    }

    const seenFolded = new Set<string>()
    const seenCompact = new Set<string>()
    for (const candidateName of [place.name, place.localized]) {
      if (!candidateName) continue
      const folded = fold(candidateName)
      if (folded && !seenFolded.has(folded)) {
        seenFolded.add(folded)
        pushIndexedDepot(depotsByCompanyName, folded, place)
        if (cityKey) {
          const key = `${folded}|${cityKey}`
          if (!byCompanyNameAndCity.has(key) || place.kind === 'company') {
            byCompanyNameAndCity.set(key, place)
          }
        }
      }
      const compact = foldCompact(candidateName)
      if (compact && !seenCompact.has(compact)) {
        seenCompact.add(compact)
        pushIndexedDepot(depotsByCompactName, compact, place)
        if (cityKey) {
          const key = `${compact}|${cityKey}`
          if (!byCompactNameAndCity.has(key) || place.kind === 'company') {
            byCompactNameAndCity.set(key, place)
          }
        }
      }
    }
  }

  return {
    byCompanyIdAndCity,
    byCompanyNameAndCity,
    byCompactNameAndCity,
    byCityId,
    byCityName,
    depotsByCompanyId,
    depotsByCompanyName,
    depotsByCompactName,
    dealersByCity,
    dealers,
  }
}

/** Extracts the truck-dealer brand slug from ETS2 (`<brand>_dlr`) or ATS (`<brand>_trk_dlr`) company tokens. */
function truckDealerBrandSlug(companyKey: string): string | null {
  if (companyKey.endsWith('_car_dlr') || companyKey.endsWith('_frm_dlr')) {
    return null
  }
  if (companyKey.endsWith('_trk_dlr')) {
    return companyKey.slice(0, -8) || null
  }
  if (companyKey.endsWith('_dlr')) {
    return companyKey.slice(0, -4) || null
  }
  return null
}

function matchesDealerPlace(place: Destination, brandSlug: string, offerCompanyName: string): boolean {
  const canonicals = DEALER_BRAND_BY_ID[brandSlug] ?? []
  const needles = [...canonicals, brandSlug.length >= 3 ? brandSlug : '', fold(offerCompanyName)].filter(Boolean)
  for (const label of [place.name, place.localized]) {
    if (!label) continue
    const folded = fold(label)
    if (!folded) continue
    for (const needle of needles) {
      if (folded === needle || folded.startsWith(`${needle} `) || folded.startsWith(`${needle}-`)) {
        return true
      }
    }
  }
  return false
}

function pickBestSpatialCandidate(
  candidates: readonly Destination[],
  cityCenter: [number, number],
  cityKey: string,
  byCityId: ReadonlyMap<string, Destination>,
): Destination | null {
  let best: Destination | null = null
  let bestEffectiveDist = Infinity
  let bestRawDist = Infinity

  for (const candidate of candidates) {
    const dist = metresBetween(cityCenter, candidate.at)
    const taggedCityKey = candidate.cityId?.trim().toLowerCase() ?? ''
    const isUntagged = !taggedCityKey

    if (isUntagged) {
      if (dist > DEPOT_UNTAGGED_SEARCH_RADIUS_M) continue
    } else if (taggedCityKey !== cityKey) {
      if (dist > DEPOT_OUTSKIRTS_SEARCH_RADIUS_M) continue
      if (dist > DEPOT_BORDER_SEARCH_RADIUS_M) {
        const taggedCity = byCityId.get(taggedCityKey)
        if (taggedCity && metresBetween(taggedCity.at, candidate.at) < TAGGED_CITY_CORE_GUARD_M) {
          continue
        }
      }
    } else if (dist > DEPOT_UNTAGGED_SEARCH_RADIUS_M) {
      continue
    }

    const effectiveDist =
      dist -
      (isUntagged ? UNTAGGED_PRIORITY_BONUS_M : 0) -
      (candidate.kind === 'company' ? COMPANY_KIND_PRIORITY_BONUS_M : 0)

    if (effectiveDist < bestEffectiveDist || (effectiveDist === bestEffectiveDist && dist < bestRawDist)) {
      best = candidate
      bestEffectiveDist = effectiveDist
      bestRawDist = dist
    }
  }
  return best
}

function dedupeCandidates(lists: readonly (readonly Destination[] | undefined)[]): Destination[] {
  const out: Destination[] = []
  const seen = new Set<Destination>()
  for (const list of lists) {
    if (!list) continue
    for (const item of list) {
      if (!seen.has(item)) {
        seen.add(item)
        out.push(item)
      }
    }
  }
  return out
}

/** Resolves the best GPS destination for an offer's pickup company (exact depot -> tiered spatial fallback -> city center). */
export function matchPickupPlace(index: MarketPlaceIndex, offer: JobMarketOffer): MatchedPickup | null {
  const cityKey = offer.sourceCityId.trim().toLowerCase()
  const companyKey = offer.sourceCompanyId.trim().toLowerCase()

  const exact = index.byCompanyIdAndCity.get(`${companyKey}|${cityKey}`)
  if (exact) return { place: exact, matchedDepot: true }

  const foldedOfferCompany = fold(offer.sourceCompanyName)
  const foldedCompanyKey = fold(companyKey)
  const byName = index.byCompanyNameAndCity.get(`${foldedOfferCompany}|${cityKey}`)
  if (byName) return { place: byName, matchedDepot: true }

  const byIdAsName = index.byCompanyNameAndCity.get(`${foldedCompanyKey}|${cityKey}`)
  if (byIdAsName) return { place: byIdAsName, matchedDepot: true }

  const compactOfferCompany = foldCompact(offer.sourceCompanyName)
  const compactCompanyKey = foldCompact(companyKey)
  if (compactOfferCompany) {
    const byCompactName = index.byCompactNameAndCity.get(`${compactOfferCompany}|${cityKey}`)
    if (byCompactName) return { place: byCompactName, matchedDepot: true }
  }
  if (compactCompanyKey && compactCompanyKey !== compactOfferCompany) {
    const byCompactId = index.byCompactNameAndCity.get(`${compactCompanyKey}|${cityKey}`)
    if (byCompactId) return { place: byCompactId, matchedDepot: true }
  }

  const brandSlug = truckDealerBrandSlug(companyKey)
  if (brandSlug) {
    const cityDealers = index.dealersByCity.get(cityKey)
    if (cityDealers) {
      const exactDealer = cityDealers.find((d) => matchesDealerPlace(d, brandSlug, offer.sourceCompanyName))
      if (exactDealer) return { place: exactDealer, matchedDepot: true }
    }
  }

  const cityPlace =
    index.byCityId.get(cityKey) ??
    index.byCityName.get(fold(offer.sourceCityNative)) ??
    index.byCityName.get(fold(offer.sourceCityName))

  if (cityPlace) {
    const idCandidates = index.depotsByCompanyId.get(companyKey)
    if (idCandidates) {
      const hit = pickBestSpatialCandidate(idCandidates, cityPlace.at, cityKey, index.byCityId)
      if (hit) return { place: hit, matchedDepot: true }
    }

    const nameCandidates = dedupeCandidates([
      index.depotsByCompanyName.get(foldedOfferCompany),
      foldedCompanyKey !== foldedOfferCompany ? index.depotsByCompanyName.get(foldedCompanyKey) : undefined,
      compactOfferCompany ? index.depotsByCompactName.get(compactOfferCompany) : undefined,
      compactCompanyKey && compactCompanyKey !== compactOfferCompany
        ? index.depotsByCompactName.get(compactCompanyKey)
        : undefined,
    ])
    if (nameCandidates.length > 0) {
      const hit = pickBestSpatialCandidate(nameCandidates, cityPlace.at, cityKey, index.byCityId)
      if (hit) return { place: hit, matchedDepot: true }
    }

    if (brandSlug && index.dealers.length > 0) {
      const dealerCandidates = index.dealers.filter((d) => matchesDealerPlace(d, brandSlug, offer.sourceCompanyName))
      const hit = pickBestSpatialCandidate(dealerCandidates, cityPlace.at, cityKey, index.byCityId)
      if (hit) return { place: hit, matchedDepot: true }
    }

    return { place: cityPlace, matchedDepot: false }
  }

  return null
}

/** Collects sorted, deduplicated lowercase hex pickup node UIDs across all offers in `snapshot`. */
export function collectPickupNodeIds(snapshot: JobMarketSnapshot, placeIndex: MarketPlaceIndex): string[] {
  const unique = new Set<string>()
  for (const offer of snapshot.offers) {
    const matched = matchPickupPlace(placeIndex, offer)
    const node = matched?.place.node?.trim().toLowerCase()
    if (node) unique.add(node)
  }
  return [...unique].sort()
}

export interface ComputeMarketOptions {
  snapshot: JobMarketSnapshot
  filter: MarketFilterState
  truckPos: [number, number] | null
  liveGameTime: number
  nextRestStopMinutes: number | null
  fuelRangeKm: number | null
  placeIndex: MarketPlaceIndex
  /** Optional batch road-graph distances keyed by lowercase hex map node UID (`askRoadDistances`). */
  roadDistances?: ReadonlyMap<string, RoadDistanceMetric> | null
  mapScale: number
  /** Current area scale (`telemetry.localScale`, ~3 in cities/depots, 15..20 on highways), used for local straight fallback. */
  localScale?: number | null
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
    roadDistances,
    mapScale,
    localScale = null,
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
  const validFuelRangeKm = !isQuick && fuelRangeKm !== null && fuelRangeKm > 0 ? fuelRangeKm : null
  const hasFuelRange = validFuelRangeKm !== null
  const queryTokens = fold(filter.query.trim())
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

  // Pre-pass: prune expired / mode-incompatible offers and index city outbound liquidity across the active map.
  const activeOffers: Array<{ offer: JobMarketOffer; payout: PayoutBreakdown }> = []
  const outboundByCity = new Map<string, number>()
  let totalUnlockedInMode = 0

  for (const offer of snapshot.offers) {
    if (nowTime > 0 && offer.expirationTime > 0 && offer.expirationTime <= nowTime) {
      continue
    }
    if (isQuick && !offer.sourceDiscovered) {
      continue
    }
    const payout = isQuick ? (offer.quick ?? null) : offer.freight
    if (!payout) continue
    activeOffers.push({ offer, payout })

    if (offer.skillUnlocked) {
      totalUnlockedInMode += 1
      const srcCityLower = offer.sourceCityId.trim().toLowerCase()
      outboundByCity.set(srcCityLower, (outboundByCity.get(srcCityLower) ?? 0) + 1)
    }
  }

  const totalInMode = activeOffers.length
  const filtered: EnrichedJobOffer[] = []

  for (const { offer, payout } of activeOffers) {
    // Attribute filters (cheap checks before distance & localization).
    if (!isQuick && filter.discoveredOnly && !offer.sourceDiscovered) continue
    if (filter.urgentOnly && offer.urgency < 1) continue
    if (filter.valuableOnly && !offer.valuable) continue
    if (filter.fragileOnly && !offer.fragile) continue
    if (filter.adrOnly && offer.adrClass === 0) continue
    if (filter.heavyOnly && !offer.heavy && !offer.overweight) continue

    // Real-time pickup distance (Freight Market only — Quick Jobs teleport straight into employer's truck).
    const matched = isQuick ? null : matchPickupPlace(placeIndex, offer)
    const straightPhysM = !isQuick && matched && truckLngLat ? metresBetween(truckLngLat, matched.place.at) : null
    const roadMetric =
      !isQuick && matched && roadDistances ? (roadDistances.get(matched.place.node.trim().toLowerCase()) ?? null) : null
    const pickupRoadDistanceKm =
      roadMetric && Number.isFinite(roadMetric.gameLengthM) && roadMetric.gameLengthM >= 0
        ? roadMetric.gameLengthM / 1000
        : null
    let pickupStraightDistanceKm: number | null = null
    if (straightPhysM !== null) {
      if (pickupRoadDistanceKm !== null) {
        const effectiveScale =
          roadMetric && Number.isFinite(roadMetric.physLengthM) && roadMetric.physLengthM > 1
            ? roadMetric.gameLengthM / roadMetric.physLengthM
            : mapScale
        pickupStraightDistanceKm = Math.min(pickupRoadDistanceKm, (straightPhysM * effectiveScale) / 1000)
      } else {
        const fallbackScale =
          localScale !== null &&
          Number.isFinite(localScale) &&
          localScale > 0 &&
          localScale <= 5 &&
          straightPhysM <= 2500
            ? localScale
            : mapScale
        pickupStraightDistanceKm = (straightPhysM * fallbackScale) / 1000
      }
    }
    const pickupDistanceKm = pickupRoadDistanceKm ?? pickupStraightDistanceKm

    if (!isQuick && filter.radiusKm !== 'all') {
      if (pickupDistanceKm === null || pickupDistanceKm > filter.radiusKm) continue
    }

    // Localized display strings & keyword search.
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

    // Hardcore deadhead & ferry economics: prefer exact offline road-graph distance/time, else 1.25x straight circuity.
    const estPickupRoadKm = !isQuick
      ? (pickupRoadDistanceKm ??
        (pickupStraightDistanceKm !== null ? pickupStraightDistanceKm * ROAD_CIRCUITY_FACTOR : null))
      : null
    const deadheadRoadKm = isQuick ? 0 : (estPickupRoadKm ?? 0)
    const netReward = isQuick ? payout.totalReward : Math.max(0, payout.totalReward - offer.ferryPrice)
    const totalTripKm = isQuick ? Math.max(1, offer.distanceKm) : Math.max(1, offer.distanceKm + deadheadRoadKm)
    const effectiveRatePerKm = isQuick ? payout.unitPricePerKm : netReward / totalTripKm
    const ferryEquivKm = isQuick ? 0 : (offer.ferryTime / 60) * 55
    const scoreRatePerKm = isQuick ? payout.unitPricePerKm : netReward / Math.max(1, totalTripKm + ferryEquivKm)
    const remainingMinutes =
      nowTime > 0 && offer.expirationTime > 0 ? Math.max(0, offer.expirationTime - nowTime) : null

    let pickupEtaMinutes: number | null = null
    let pickupNeedsRest = false
    let pickupUnreachable = false
    if (!isQuick && estPickupRoadKm !== null) {
      const driveMins =
        roadMetric && Number.isFinite(roadMetric.gameSeconds) && roadMetric.gameSeconds >= 0
          ? Math.ceil(roadMetric.gameSeconds / 60) + 15
          : Math.ceil((estPickupRoadKm / 65) * 60) + 15
      pickupNeedsRest = nextRestStopMinutes !== null && nextRestStopMinutes > 0 && driveMins > nextRestStopMinutes
      pickupEtaMinutes = driveMins + (pickupNeedsRest ? HOS_REST_STOP_MINUTES : 0)
      pickupUnreachable = remainingMinutes !== null && remainingMinutes < pickupEtaMinutes
    }

    const destCityLower = offer.destCityId.trim().toLowerCase()
    const destIsHq = !isQuick && hqLower !== null && destCityLower === hqLower
    const destHasGarage = !isQuick && (destIsHq || (ownedSet?.has(destCityLower) ?? false))
    const destOutboundCount = outboundByCity.get(destCityLower) ?? 0

    const estDriveMinutes = Math.round((totalTripKm / 68) * 60) + offer.ferryTime
    const fitsCurrentHos =
      nextRestStopMinutes !== null && nextRestStopMinutes > 0 && estDriveMinutes <= nextRestStopMinutes
    const fitsPickupFuel = validFuelRangeKm !== null && deadheadRoadKm <= validFuelRangeKm * 0.85
    const fitsCurrentFuel = validFuelRangeKm !== null && totalTripKm <= validFuelRangeKm * 0.9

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
      pickupRoadDistanceKm,
      pickupStraightDistanceKm,
      estPickupRoadKm,
      netReward,
      effectiveRatePerKm,
      scoreRatePerKm,
      remainingMinutes,
      pickupEtaMinutes,
      pickupNeedsRest,
      pickupUnreachable,
      destIsHq,
      destHasGarage,
      destOutboundCount,
      fitsCurrentHos,
      fitsPickupFuel,
      fitsCurrentFuel,
      score: { netRate: 0, proximity: 0, volume: 0, feasibility: 0, total: 0 },
      reasons: [],
      honorBadges: [],
      searchHaystack,
    })
  }

  // Score every candidate in the active pool and elect Hero Spotlights + Honor Badges.
  const spotlights = scoreAndElectSpotlights(filtered, filter.mode, totalUnlockedInMode, hasFuelRange)

  // Apply requested sort order with stable deterministic tie-breakers.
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
  if (sortedAsc.length === 1) return sortedAsc[0]
  const pos = Math.max(0, Math.min(sortedAsc.length - 1, q * (sortedAsc.length - 1)))
  const lo = Math.floor(pos)
  const hi = Math.min(sortedAsc.length - 1, lo + 1)
  const frac = pos - lo
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac
}

/** Selects a clean local rate benchmark pool so distant low-deadhead-efficiency tails don't inflate nearby offers. */
function computeFreightRateAnchorPool(refPool: readonly EnrichedJobOffer[]): readonly EnrichedJobOffer[] {
  const withRoadDist = refPool.filter((item) => item.estPickupRoadKm !== null)
  if (withRoadDist.length === 0) return refPool

  const local = withRoadDist.filter((item) => (item.estPickupRoadKm ?? Infinity) <= 260)
  if (local.length >= 8) return local

  const targetCount = Math.min(withRoadDist.length, Math.max(8, Math.ceil(refPool.length * 0.2)))
  return [...withRoadDist]
    .sort((a, b) => (a.estPickupRoadKm ?? Infinity) - (b.estPickupRoadKm ?? Infinity))
    .slice(0, targetCount)
}

function computeFreightFeasibility(item: EnrichedJobOffer, totalUnlockedInMode: number, hasFuelRange: boolean): number {
  let feas = 5
  if (item.fitsCurrentHos) feas += 3
  if (item.fitsCurrentFuel) feas += 1
  if (hasFuelRange && !item.fitsPickupFuel) feas -= 2
  if (item.destIsHq) feas += 2
  else if (item.destHasGarage) feas += 1

  if (item.destOutboundCount >= 8) feas += 2
  else if (item.destOutboundCount >= 4) feas += 1
  else if (item.destOutboundCount <= 1 && totalUnlockedInMode >= MIN_ACTIVE_MARKET_FOR_DEADEND) feas -= 2

  if (item.raw.destDiscovered === false) feas += 2
  if (item.raw.urgency >= 1 && item.raw.skillUnlocked) feas += 2
  if (item.raw.ferryPrice === 0) feas += 1
  if (!item.raw.sourceDiscovered && !item.matchedDepot) feas -= 1

  if (item.remainingMinutes !== null && item.pickupEtaMinutes !== null && !item.pickupUnreachable) {
    if (item.remainingMinutes < item.pickupEtaMinutes + 45) {
      feas -= 4
    }
  }
  return Math.max(0, Math.min(15, Math.round(feas)))
}

function scoreAndElectSpotlights(
  items: EnrichedJobOffer[],
  mode: MarketMode,
  totalUnlockedInMode: number,
  hasFuelRange: boolean,
): MarketSpotlights {
  if (items.length === 0) {
    return { bestOverall: null, nearbyBest: null, rateKing: null, topPayout: null }
  }

  const isQuick = mode === 'quick'
  const eligible = items.filter((item) => item.raw.skillUnlocked)
  const actionable = items.filter((item) => item.raw.skillUnlocked && (isQuick || !item.pickupUnreachable))
  const refPool = actionable.length > 0 ? actionable : eligible.length > 0 ? eligible : items

  // For Quick Jobs exclude <80 km micro-hauls; for Freight anchor locally so map-wide tails don't skew scores.
  const rateRefPool = isQuick
    ? (() => {
        const nonMicro = refPool.filter((i) => i.raw.distanceKm >= 80)
        return nonMicro.length > 0 ? nonMicro : refPool
      })()
    : computeFreightRateAnchorPool(refPool)

  const rates = rateRefPool.map((i) => i.scoreRatePerKm).sort((a, b) => a - b)
  const logPays = refPool.map((i) => Math.log1p(Math.max(0, i.netReward))).sort((a, b) => a - b)

  const rateLow = quantile(rates, 0.1)
  const rateHigh = Math.max(rateLow + Math.max(0.05, Math.abs(rateLow) * 0.05), quantile(rates, 0.96))
  const payLow = quantile(logPays, 0.1)
  const payHigh = Math.max(payLow + 0.2, quantile(logPays, 0.96))

  for (const item of items) {
    const rateNorm = clamp01((item.scoreRatePerKm - rateLow) / (rateHigh - rateLow))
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
      // Freight Market: 45 net deadhead+ferry rate + 25 hardcore proximity + 15 volume + 15 feasibility.
      netRate = Math.round(rateNorm * 45)

      proximity = 10
      if (item.estPickupRoadKm !== null) {
        const pickup = item.estPickupRoadKm
        const nearFactor = Math.exp(-pickup / 90)
        const deadheadRatio = pickup / Math.max(1, item.raw.distanceKm + pickup)
        const effFactor = Math.max(0, 1 - deadheadRatio * 2.8)
        proximity = Math.round(25 * (0.6 * nearFactor + 0.4 * effFactor))
      }

      volume = Math.round(15 * payNorm * microDampener)
      feasibility = computeFreightFeasibility(item, totalUnlockedInMode, hasFuelRange)
    }

    let total = Math.max(1, Math.min(100, netRate + proximity + volume + feasibility))
    if (!item.raw.skillUnlocked) {
      total = Math.min(total, 35)
    }
    if (!isQuick && item.pickupUnreachable) {
      total = Math.min(total, 25)
    }

    item.score = { netRate, proximity, volume, feasibility, total }
    item.reasons = buildReasons(item, mode)
  }

  // Elect 3 complementary unlocked & reachable Spotlight picks (deduplicated where possible).
  const unlocked = items.filter((item) => item.raw.skillUnlocked && (isQuick || !item.pickupUnreachable))
  if (unlocked.length === 0) {
    return { bestOverall: null, nearbyBest: null, rateKing: null, topPayout: null }
  }

  const byScore = [...unlocked].sort(
    (a, b) =>
      b.score.total - a.score.total ||
      b.scoreRatePerKm - a.scoreRatePerKm ||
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
        b.scoreRatePerKm - a.scoreRatePerKm,
    )
    nearbyBest = nearbySorted.find((c) => c.raw.id !== bestOverall?.raw.id) ?? nearbySorted[0] ?? null
  }

  // Rate King: highest scoring rate (in Quick Jobs prefer >= 100 km hauls to avoid 1 km fixed-fee outliers).
  const rateKingPool = isQuick
    ? (() => {
        const realHauls = unlocked.filter((i) => i.raw.distanceKm >= 100)
        return realHauls.length > 0 ? realHauls : unlocked
      })()
    : unlocked
  const rateKingSorted = [...rateKingPool].sort(
    (a, b) =>
      b.scoreRatePerKm - a.scoreRatePerKm || b.effectiveRatePerKm - a.effectiveRatePerKm || b.netReward - a.netReward,
  )
  const rateKing = isQuick
    ? (rateKingSorted.find((c) => c.raw.id !== bestOverall?.raw.id) ?? rateKingSorted[0] ?? null)
    : (rateKingSorted[0] ?? null)

  // Top Payout: highest payout among solid-rate loads.
  const minNetRateForTopPay = isQuick ? 22 : 18
  const highPayPool = unlocked.filter((i) => i.score.netRate >= minNetRateForTopPay)
  const payPool = highPayPool.length > 0 ? highPayPool : unlocked
  const paySorted = [...payPool].sort((a, b) => b.netReward - a.netReward || b.scoreRatePerKm - a.scoreRatePerKm)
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

  if (item.pickupUnreachable) {
    return [{ kind: 'pickupExpiring' }]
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
  if (item.raw.destDiscovered === false) {
    out.push({ kind: 'newDestination' })
  }
  if (item.destOutboundCount >= 8) {
    out.push({ kind: 'activeHub', count: item.destOutboundCount })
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
    {
      kind: 'company',
      companyId: 'posped',
      name: 'Posped',
      city: isZh ? '埃森' : 'Essen',
      cityId: 'essen',
      at: toLngLat(1400, -900),
      node: '1008',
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
      destDiscovered: true,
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
      destDiscovered: true,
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
    // Near undiscovered origin (~32 km): eligible in Freight Market for driving to depot, hidden in Quick Jobs
    makeOffer({
      id: 'preview-undiscovered-near',
      sourceCompanyId: 'posped',
      sourceCompanyName: 'Posped',
      sourceCityId: 'essen',
      sourceCityName: isZh ? '埃森' : 'Essen',
      sourceCityNative: 'Essen',
      destCompanyId: 'transinet',
      destCompanyName: 'Transinet',
      destCityId: 'frankfurt',
      destCityName: isZh ? '法兰克福' : 'Frankfurt',
      destCityNative: 'Frankfurt',
      cargoId: 'solar_panels',
      cargoName: isZh ? '光伏电池板' : 'Solar Panels',
      cargoMassKg: 12400,
      unitsCount: 22,
      distanceKm: 265,
      urgency: 1,
      expirationTime: 18360,
      ferryTime: 0,
      ferryPrice: 0,
      adrClass: 0,
      fragile: true,
      valuable: false,
      heavy: false,
      overweight: false,
      isArticulated: false,
      hasCompanyTruck: true,
      companyTruck: 'man_tgx_2020_4x2',
      trailerDefinition: 'trailer_def.scs.curtain.single_3',
      sourceDiscovered: false,
      destDiscovered: false,
      skillUnlocked: true,
      estimated: false,
      freight: {
        fixedRevenue: 600,
        baseRevenue: 9400,
        levelBonus: 2820,
        skillBonus: 2820,
        urgencyBonus: 1880,
        totalReward: 17520,
        unitPricePerKm: 66.1,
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
      destDiscovered: false,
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
      destDiscovered: false,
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
      destDiscovered: true,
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
      destDiscovered: false,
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

/**
 * Chooses the GPS route action when navigating to a Freight Market pickup depot:
 * - Only when an active job locks the game's GPS destination (`job.active` or a locked navigator target)
 *   must we keep the destination and append the depot with `'addStop'`.
 * - In free-roam — even if a previous GPS route or waypoints already exist — navigating to a pickup depot
 *   replaces/refreshes the active navigation with `'go'`.
 */
export function resolvePickupRouteAction(
  job: Pick<JobInfo, 'active'> | null | undefined,
  routeTargets?: readonly Pick<RouteTargetInfo, 'locked'>[] | null,
): 'go' | 'addStop' {
  const hasLockedJob = Boolean(job?.active || routeTargets?.some((target) => target.locked))
  return hasLockedJob ? 'addStop' : 'go'
}

export { formatCurrency, formatDuration }
