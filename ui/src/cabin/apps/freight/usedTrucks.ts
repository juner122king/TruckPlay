import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type {
  CompanySnapshot,
  PartWear,
  TruckWearBreakdown,
  UsedTruckOffer,
} from '../../../shared/host'
import { type Destination, nearestOfKind } from '../../maps/places'

export type UsedTruckSortBy = 'stars' | 'price' | 'odometer' | 'permanentWear' | 'discount' | 'expiring'

export type UsedTruckConditionFilter = 'all' | '4plus' | '3plus' | 'lowPerm'

export type FreightDeepLinkTab = 'dispatch' | 'inspection' | 'hos' | 'used'

export interface UsedTruckFilterState {
  minCondition: UsedTruckConditionFilter
  brand: string
  affordableOnly: boolean
  watchlistOnly: boolean
  sortBy: UsedTruckSortBy
}

export const DEFAULT_USED_FILTER: UsedTruckFilterState = {
  minCondition: 'all',
  brand: 'all',
  affordableOnly: false,
  watchlistOnly: false,
  sortBy: 'stars',
}

export interface WatchlistEntry {
  id: string
  model: string
  displayName: string
  price: number
  lastSeenAt: number
  expirationTime?: number | null
  expiringAlerted?: boolean
  removedAlerted?: boolean
}

interface UsedTrucksState {
  watchlist: Record<string, WatchlistEntry>
  compareIds: string[]
  pendingTab: FreightDeepLinkTab | null
  pendingOfferId: string | null
  toggleWatch: (offer: UsedTruckOffer, nowMs?: number) => void
  markWatchAlerted: (id: string, kind: 'expiring' | 'removed') => void
  removeWatch: (id: string) => void
  toggleCompare: (id: string) => void
  clearCompare: () => void
  setPendingNavigation: (tab: FreightDeepLinkTab, offerId?: string | null) => void
  consumePendingNavigation: () => { tab: FreightDeepLinkTab | null; offerId: string | null }
}

export const useUsedTrucks = create<UsedTrucksState>()(
  persist(
    (set, get) => ({
      watchlist: {},
      compareIds: [],
      pendingTab: null,
      pendingOfferId: null,

      toggleWatch: (offer, nowMs = Date.now()) =>
        set((state) => {
          const next = { ...state.watchlist }
          if (next[offer.id]) {
            delete next[offer.id]
          } else {
            next[offer.id] = {
              id: offer.id,
              model: offer.model,
              displayName: resolveOfferTitle(offer),
              price: offer.price,
              lastSeenAt: nowMs,
              expirationTime: offer.expirationTime ?? null,
            }
          }
          return { watchlist: next }
        }),

      markWatchAlerted: (id, kind) =>
        set((state) => {
          const existing = state.watchlist[id]
          if (!existing) return state
          if (kind === 'expiring' && existing.expiringAlerted) return state
          if (kind === 'removed' && existing.removedAlerted) return state
          return {
            watchlist: {
              ...state.watchlist,
              [id]: {
                ...existing,
                expiringAlerted: kind === 'expiring' ? true : existing.expiringAlerted,
                removedAlerted: kind === 'removed' ? true : existing.removedAlerted,
              },
            },
          }
        }),

      removeWatch: (id) =>
        set((state) => {
          if (!state.watchlist[id]) return state
          const next = { ...state.watchlist }
          delete next[id]
          return { watchlist: next }
        }),

      toggleCompare: (id) =>
        set((state) => {
          if (state.compareIds.includes(id)) {
            return { compareIds: state.compareIds.filter((x) => x !== id) }
          }
          if (state.compareIds.length >= 2) {
            return { compareIds: [state.compareIds[1], id] }
          }
          return { compareIds: [...state.compareIds, id] }
        }),

      clearCompare: () => set({ compareIds: [] }),

      setPendingNavigation: (tab, offerId = null) =>
        set({ pendingTab: tab, pendingOfferId: offerId ?? null }),

      consumePendingNavigation: () => {
        const { pendingTab, pendingOfferId } = get()
        if (pendingTab === null && pendingOfferId === null) {
          return { tab: null, offerId: null }
        }
        set({ pendingTab: null, pendingOfferId: null })
        return { tab: pendingTab, offerId: pendingOfferId }
      },
    }),
    {
      name: 'westplay.usedTrucks',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        watchlist: state.watchlist,
      }),
    },
  ),
)

const BRAND_UPPER = new Set([
  'daf',
  'man',
  'iveco',
  'volvo',
  'scania',
  'renault',
  'mercedes',
  'mack',
  'kenworth',
  'peterbilt',
  'freightliner',
  'westernstar',
  'international',
])

const BRAND_ALIASES: Record<string, string[]> = {
  mb: ['mercedes', 'mercedes-benz', 'mb'],
  mercedes: ['mercedes', 'mercedes-benz', 'mb'],
  daf: ['daf'],
  man: ['man'],
  scania: ['scania'],
  volvo: ['volvo'],
  renault: ['renault'],
  iveco: ['iveco'],
  kenworth: ['kenworth', 'kw'],
  peterbilt: ['peterbilt'],
  freightliner: ['freightliner'],
  westernstar: ['western star', 'westernstar'],
  international: ['international'],
  mack: ['mack'],
}

export function formatUsedModelFallback(model: string): string {
  const stripped = model.replace(/^vehicle\./, '')
  const parts = stripped.split(/[._]+/).filter(Boolean)
  if (parts.length === 0) return model
  return parts
    .map((p, idx) => {
      const lower = p.toLowerCase()
      if (idx === 0 && (lower === 'daf' || lower === 'man')) return lower.toUpperCase()
      if (idx === 0 && BRAND_UPPER.has(lower)) return lower.charAt(0).toUpperCase() + lower.slice(1)
      if (/^[a-z]{1,2}\d*$/i.test(p)) return p.toUpperCase()
      return p.charAt(0).toUpperCase() + p.slice(1)
    })
    .join(' ')
}

export function resolveOfferBrand(offer: UsedTruckOffer): { id: string; label: string } {
  const rawId = (offer.spec?.brandId || offer.model.split('.')[0] || 'other').toLowerCase()
  const label = offer.spec?.brandName?.trim() || formatUsedModelFallback(rawId)
  return { id: rawId, label }
}

export function resolveOfferTitle(offer: UsedTruckOffer): string {
  const specName = offer.spec?.displayName?.trim()
  if (specName) return specName
  return formatUsedModelFallback(offer.model)
}

export function normalizeBreakdown(offer: UsedTruckOffer): TruckWearBreakdown {
  if (offer.wearBreakdown) {
    return offer.wearBreakdown
  }
  const fallback: PartWear = {
    damage: Math.max(0, Math.min(1, Number.isFinite(offer.wear) ? offer.wear : 0)),
    permanent: Math.max(0, Math.min(1, Number.isFinite(offer.permanentWear) ? (offer.permanentWear ?? 0) : 0)),
  }
  return {
    engine: { ...fallback },
    transmission: { ...fallback },
    cabin: { ...fallback },
    chassis: { ...fallback },
    wheels: { ...fallback },
  }
}

export function partTotalWear(part: PartWear): number {
  return Math.max(0, Math.min(1, part.damage + part.permanent))
}

export function resolveOfferPermanentWear(offer: UsedTruckOffer): number {
  const bd = normalizeBreakdown(offer)
  const maxPart = Math.max(
    bd.engine.permanent,
    bd.transmission.permanent,
    bd.cabin.permanent,
    bd.chassis.permanent,
    bd.wheels.permanent,
  )
  return Math.max(0, Math.min(1, Math.max(maxPart, offer.permanentWear ?? 0)))
}

export function resolveOfferStars(offer: UsedTruckOffer): number {
  if (typeof offer.stars === 'number' && offer.stars >= 1 && offer.stars <= 5) {
    return Math.round(offer.stars)
  }
  const bd = normalizeBreakdown(offer)
  const avgTotal =
    (partTotalWear(bd.engine) +
      partTotalWear(bd.transmission) +
      partTotalWear(bd.cabin) +
      partTotalWear(bd.chassis) +
      partTotalWear(bd.wheels)) /
    5
  const avgPerm =
    (bd.engine.permanent +
      bd.transmission.permanent +
      bd.cabin.permanent +
      bd.chassis.permanent +
      bd.wheels.permanent) /
    5
  const penalty = avgTotal * 2.2 + avgPerm * 3.0 + Math.min(1.4, offer.odometerKm / 500_000)
  return Math.max(1, Math.min(5, Math.round(5 - penalty)))
}

export interface DiscountInfo {
  referencePrice: number
  savings: number
  percent: number
}

export function computeOfferDiscount(offer: UsedTruckOffer): DiscountInfo | null {
  const ref = offer.spec?.referencePrice
  if (typeof ref !== 'number' || !Number.isFinite(ref) || ref <= offer.price || ref <= 0) {
    return null
  }
  const savings = ref - offer.price
  const percent = Math.round((savings / ref) * 100)
  if (percent <= 0) return null
  return { referencePrice: ref, savings, percent }
}

export interface FleetCapacity {
  totalSlots: number
  occupiedSlots: number
  freeSlots: number
  garageCount: number
}

function garageSlotsForStatus(status: number): number {
  if (status >= 3) return 5
  if (status === 2) return 3
  if (status === 1) return 1
  return 0
}

export function computeFleetCapacity(company: CompanySnapshot | null): FleetCapacity {
  const garages = company?.garages ?? []
  let totalSlots = 0
  let occupiedSlots = 0
  for (const g of garages) {
    totalSlots += garageSlotsForStatus(g.status)
    occupiedSlots += Math.max(0, g.vehicleCount)
  }
  return {
    totalSlots,
    occupiedSlots,
    freeSlots: Math.max(0, totalSlots - occupiedSlots),
    garageCount: garages.length,
  }
}

export type AiDriverFit = 'suitable' | 'caution' | 'unsuitable'

/** ETS2/ATS AI drivers refuse heavily damaged / low-star trucks with high permanent wear. */
export function evaluateAiDriverFit(offer: UsedTruckOffer): AiDriverFit {
  const stars = resolveOfferStars(offer)
  const perm = resolveOfferPermanentWear(offer)
  if (stars <= 2 || perm >= 0.3) return 'unsuitable'
  if (stars === 3 || perm >= 0.16) return 'caution'
  return 'suitable'
}

export function remainingOfferMinutes(offer: UsedTruckOffer, currentGameTime: number | null): number | null {
  if (!offer.expirationTime || currentGameTime === null || !Number.isFinite(currentGameTime)) {
    return null
  }
  return offer.expirationTime - currentGameTime
}

/** Formats remaining game minutes concisely without noisy trailing `0h 0m` segments. */
export function formatCompactDuration(totalMinutes: number, isZh: boolean): string {
  const m = Math.max(0, Math.round(totalMinutes))
  const days = Math.floor(m / 1440)
  const hours = Math.floor((m % 1440) / 60)
  const mins = m % 60
  if (days > 0) {
    if (hours > 0) return isZh ? `${days}天${hours}小时` : `${days}d ${hours}h`
    return isZh ? `${days}天` : `${days}d`
  }
  if (hours > 0) {
    if (mins > 0) return isZh ? `${hours}小时${mins}分` : `${hours}h ${mins}m`
    return isZh ? `${hours}小时` : `${hours}h`
  }
  return isZh ? `${Math.max(1, mins)}分钟` : `${Math.max(1, mins)}m`
}

/** Finds the closest dealer matching `offer`'s brand first, falling back to the nearest dealer of any brand. */
export function findMatchingDealer(
  places: readonly Destination[] | null | undefined,
  offer: UsedTruckOffer | null,
  from: [number, number],
): { place: Destination; matchedBrand: boolean } | null {
  if (!places || places.length === 0) return null
  if (offer) {
    const { id, label } = resolveOfferBrand(offer)
    const aliases = BRAND_ALIASES[id] ?? [id, label.toLowerCase()]
    const brandDealers = places.filter((p) => {
      if (p.kind !== 'dealer' || !p.name) return false
      const nameLower = p.name.toLowerCase()
      return aliases.some((a) => a.length > 0 && nameLower.includes(a))
    })
    if (brandDealers.length > 0) {
      const closestBrand = nearestOfKind(brandDealers, 'dealer', from, 1)[0]
      if (closestBrand) return { place: closestBrand, matchedBrand: true }
    }
  }
  const fallback = nearestOfKind(places, 'dealer', from, 1)[0]
  return fallback ? { place: fallback, matchedBrand: false } : null
}

export function collectUsedBrands(offers: readonly UsedTruckOffer[]): { id: string; label: string; count: number }[] {
  const map = new Map<string, { id: string; label: string; count: number }>()
  for (const offer of offers) {
    const b = resolveOfferBrand(offer)
    const cur = map.get(b.id)
    if (cur) {
      cur.count += 1
    } else {
      map.set(b.id, { id: b.id, label: b.label, count: 1 })
    }
  }
  return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label))
}

export function filterAndSortUsedTrucks(
  offers: readonly UsedTruckOffer[],
  filter: UsedTruckFilterState,
  ctx: {
    balance: number | null
    watchlist: Readonly<Record<string, WatchlistEntry>>
    currentGameTime: number | null
  },
): UsedTruckOffer[] {
  const filtered = offers.filter((offer) => {
    const stars = resolveOfferStars(offer)
    const perm = resolveOfferPermanentWear(offer)
    if (filter.minCondition === '4plus' && stars < 4) return false
    if (filter.minCondition === '3plus' && stars < 3) return false
    if (filter.minCondition === 'lowPerm' && perm > 0.12) return false
    if (filter.brand !== 'all' && resolveOfferBrand(offer).id !== filter.brand) return false
    if (filter.affordableOnly && ctx.balance !== null && offer.price > ctx.balance) return false
    if (filter.watchlistOnly && !ctx.watchlist[offer.id]) return false
    return true
  })

  return [...filtered].sort((a, b) => {
    switch (filter.sortBy) {
      case 'price':
        return a.price - b.price || resolveOfferStars(b) - resolveOfferStars(a)
      case 'odometer':
        return a.odometerKm - b.odometerKm || a.price - b.price
      case 'permanentWear':
        return resolveOfferPermanentWear(a) - resolveOfferPermanentWear(b) || a.price - b.price
      case 'discount': {
        const da = computeOfferDiscount(a)?.percent ?? -1
        const db = computeOfferDiscount(b)?.percent ?? -1
        return db - da || a.price - b.price
      }
      case 'expiring': {
        const ea = remainingOfferMinutes(a, ctx.currentGameTime) ?? Number.MAX_SAFE_INTEGER
        const eb = remainingOfferMinutes(b, ctx.currentGameTime) ?? Number.MAX_SAFE_INTEGER
        return ea - eb || a.price - b.price
      }
      case 'stars':
      default:
        return resolveOfferStars(b) - resolveOfferStars(a) || a.price - b.price
    }
  })
}

/** Rich deterministic preview company dataset showcasing every star tier, wear split, expiring offer, and mod fallback. */
export function createPreviewUsedTruckCompany(isZh: boolean): CompanySnapshot {
  return {
    companyName: isZh ? '欧亚快运物流' : 'EuroExpress Logistics',
    playerName: 'Alex',
    bank: {
      moneyAccount: 96_500,
      loans: [
        {
          amount: 32_500,
          originalAmount: 100_000,
          interestRate: 0.18,
          remainingDays: 11,
          dailyRepayment: 2955,
        },
      ],
    },
    garages: [
      { cityId: 'berlin', status: 3, vehicleCount: 4, driverCount: 4, isHq: true },
      { cityId: 'hamburg', status: 2, vehicleCount: 3, driverCount: 2, isHq: false },
    ],
    drivers: [
      {
        id: 'driver.104',
        garageCity: 'berlin',
        currentCity: 'rotterdam',
        state: 2,
        onDutyTimer: 540,
        skillPoints: 22,
        lastProfit: 4820,
      },
    ],
    usedTruckMarket: {
      saveGameTime: 3780,
      nextGenerationGameTime: 5940,
    },
    usedTrucks: [
      {
        id: 'offer.scania.s730',
        model: 'scania.s_2016',
        price: 89_400,
        odometerKm: 84_200,
        integrityOdometerKm: 84_200,
        wear: 0.08,
        permanentWear: 0.06,
        stars: 5,
        expirationTime: 5220,
        wearBreakdown: {
          engine: { damage: 0.05, permanent: 0.06 },
          transmission: { damage: 0.03, permanent: 0.04 },
          cabin: { damage: 0.02, permanent: 0.03 },
          chassis: { damage: 0.04, permanent: 0.05 },
          wheels: { damage: 0.08, permanent: 0.04 },
        },
        spec: {
          brandId: 'scania',
          brandName: 'Scania',
          displayName: 'Scania S Highline',
          engineName: 'DC16 108 730 Euro 6',
          horsepower: 730,
          torqueNm: 3500,
          transmissionName: 'Opticruise GRSO925R',
          gears: 12,
          retarder: true,
          chassisName: '6x4 Long',
          axleConfig: '6x4',
          tankLiters: 800,
          cabinName: 'Highline',
          referencePrice: 178_500,
          fromDef: true,
        },
      },
      {
        id: 'offer.daf.xg',
        model: 'daf.2021',
        price: 76_800,
        odometerKm: 138_600,
        integrityOdometerKm: 146_000,
        wear: 0.14,
        permanentWear: 0.11,
        stars: 4,
        expirationTime: 4680,
        wearBreakdown: {
          engine: { damage: 0.09, permanent: 0.11 },
          transmission: { damage: 0.07, permanent: 0.08 },
          cabin: { damage: 0.06, permanent: 0.05 },
          chassis: { damage: 0.1, permanent: 0.09 },
          wheels: { damage: 0.14, permanent: 0.1 },
        },
        spec: {
          brandId: 'daf',
          brandName: 'DAF',
          displayName: 'DAF XG+',
          engineName: 'PACCAR MX-13 390',
          horsepower: 530,
          torqueNm: 2550,
          transmissionName: 'TraXon 12TX2620',
          gears: 12,
          retarder: true,
          chassisName: 'FT 4x2',
          axleConfig: '4x2',
          tankLiters: 1465,
          cabinName: 'XG+',
          referencePrice: 134_000,
          fromDef: true,
        },
      },
      {
        id: 'offer.man.tgx',
        model: 'man.tgx_2020',
        price: 61_500,
        odometerKm: 248_900,
        integrityOdometerKm: 268_000,
        wear: 0.21,
        permanentWear: 0.19,
        stars: 3,
        expirationTime: 4010, // Expiring soon (< 4h)
        wearBreakdown: {
          engine: { damage: 0.16, permanent: 0.19 },
          transmission: { damage: 0.14, permanent: 0.15 },
          cabin: { damage: 0.09, permanent: 0.11 },
          chassis: { damage: 0.18, permanent: 0.17 },
          wheels: { damage: 0.21, permanent: 0.16 },
        },
        spec: {
          brandId: 'man',
          brandName: 'MAN',
          displayName: 'MAN TGX GX',
          engineName: 'D3876 LF11 580',
          horsepower: 580,
          torqueNm: 2900,
          transmissionName: 'TipMatic 12.28 DD',
          gears: 12,
          retarder: true,
          chassisName: '6x2/4 Midlift',
          axleConfig: '6x2/4',
          tankLiters: 710,
          cabinName: 'GX',
          referencePrice: 128_200,
          fromDef: true,
        },
      },
      {
        id: 'offer.volvo.fh',
        model: 'volvo.fh16_2012',
        price: 112_000,
        odometerKm: 192_000,
        integrityOdometerKm: 205_000,
        wear: 0.12,
        permanentWear: 0.1,
        stars: 4,
        expirationTime: 5640,
        wearBreakdown: {
          engine: { damage: 0.08, permanent: 0.1 },
          transmission: { damage: 0.06, permanent: 0.07 },
          cabin: { damage: 0.05, permanent: 0.06 },
          chassis: { damage: 0.1, permanent: 0.09 },
          wheels: { damage: 0.12, permanent: 0.08 },
        },
        spec: {
          brandId: 'volvo',
          brandName: 'Volvo',
          displayName: 'Volvo FH16 Classic',
          engineName: 'D16G750',
          horsepower: 750,
          torqueNm: 3550,
          transmissionName: 'I-Shift ATO3512D',
          gears: 12,
          retarder: true,
          chassisName: '8x4 Heavy',
          axleConfig: '8x4',
          tankLiters: 870,
          cabinName: 'Globetrotter XL',
          referencePrice: 196_000,
          fromDef: true,
        },
      },
      {
        id: 'offer.iveco.hiway',
        model: 'iveco.hiway',
        price: 39_800,
        odometerKm: 492_000,
        integrityOdometerKm: 534_000,
        wear: 0.36,
        permanentWear: 0.34,
        stars: 2,
        expirationTime: 4980,
        wearBreakdown: {
          engine: { damage: 0.28, permanent: 0.34 },
          transmission: { damage: 0.22, permanent: 0.29 },
          cabin: { damage: 0.18, permanent: 0.22 },
          chassis: { damage: 0.26, permanent: 0.31 },
          wheels: { damage: 0.36, permanent: 0.28 },
        },
        spec: {
          brandId: 'iveco',
          brandName: 'Iveco',
          displayName: 'Iveco Stralis Hi-Way',
          engineName: 'Cursor 13 560',
          horsepower: 560,
          torqueNm: 2500,
          transmissionName: 'EuroTronic 12AS2530',
          gears: 12,
          retarder: false,
          chassisName: '4x2 Standard',
          axleConfig: '4x2',
          tankLiters: 1120,
          cabinName: 'Hi-Way',
          referencePrice: 112_500,
          fromDef: true,
        },
      },
      {
        id: 'offer.mod.kw900',
        model: 'kenworth.w900_custom',
        price: 84_200,
        odometerKm: 164_000,
        integrityOdometerKm: 164_000,
        wear: 0.15,
        permanentWear: 0.09,
        stars: 4,
        expirationTime: 5300,
        wearBreakdown: {
          engine: { damage: 0.11, permanent: 0.09 },
          transmission: { damage: 0.09, permanent: 0.08 },
          cabin: { damage: 0.07, permanent: 0.06 },
          chassis: { damage: 0.1, permanent: 0.08 },
          wheels: { damage: 0.15, permanent: 0.09 },
        },
        spec: {
          brandId: 'kenworth',
          brandName: 'Kenworth',
          horsepower: 605,
          gears: 18,
          retarder: true,
          axleConfig: '6x4',
          fromDef: false,
        },
      },
    ],
  }
}
