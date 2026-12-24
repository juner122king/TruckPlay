import { useEffect, useMemo, useRef, useState } from 'react'
import type { JobInfo, JobMarketSnapshot, Telemetry } from '../../../shared/host'
import type { MapLabel } from '../../maps/mapData'
import { useMapScale } from '../../maps/mapData'
import { type Destination, usePlaces } from '../../maps/places'
import { askRoadDistances, changeRoute } from '../../maps/routeChange'
import { requestJobMarketRefresh } from '../../state/gameAction'
import { go, useLive } from '../../state/store'
import { useText } from '../../state/text'
import {
  AlertTriangleGlyph,
  BackChevronGlyph,
  CheckCircleGlyph,
  ClockGlyph,
  FerryGlyph,
  FilterGlyph,
  LockGlyph,
  MarketGlyph,
  NavPinGlyph,
  RefreshGlyph,
  RouteArrowGlyph,
} from './glyphs'
import {
  collectPickupNodeIds,
  computeMarketView,
  countActiveSheetFilters,
  createPreviewJobMarket,
  DEFAULT_MARKET_FILTER,
  defaultDirectionForSort,
  type EnrichedJobOffer,
  formatCurrency,
  formatDuration,
  formatMarketDistance,
  formatMarketRate,
  formatRadiusChip,
  indexMarketPlaces,
  type MarketFilterState,
  type MarketSortBy,
  type RadiusFilterKm,
  resolvePickupRouteAction,
  type RoadDistanceMetric,
} from './market'

const PAGE_BATCH = 40
const DEFER_RENDER_AFTER = 8
/** Recompute straight-line pickup distances when truck moves more than 20 physical ground metres (~380m game distance). */
const TRUCK_MOVE_THRESHOLD_M = 20
/** Re-query offline road-graph distances when truck moves >= 40 physical ground metres (~760m game distance). */
const ROAD_QUERY_MOVE_M = 40
/** Below this container width, switch from split master-detail to CarPlay pushed detail view. */
const NARROW_WIDTH_PX = 780

const FREIGHT_SORT_OPTIONS: readonly MarketSortBy[] = [
  'recommended',
  'effectiveRate',
  'unitPrice',
  'totalReward',
  'pickupDistanceKm',
  'distanceKm',
  'remainingMinutes',
]

const QUICK_SORT_OPTIONS: readonly MarketSortBy[] = [
  'recommended',
  'unitPrice',
  'totalReward',
  'distanceKm',
  'remainingMinutes',
]

const RADIUS_OPTIONS: readonly RadiusFilterKm[] = ['all', 100, 300, 500]
const EMPTY_ITEMS: EnrichedJobOffer[] = []
const EMPTY_NODES: string[] = []

interface MarketViewProps {
  job: JobInfo | null
  telemetry: Telemetry | null
  mph: boolean
  isZh: boolean
  preview: boolean
  labels: readonly MapLabel[] | undefined
}

interface FeedbackBanner {
  tone: 'info' | 'good' | 'warn' | 'bad'
  text: string
  showMapJump?: boolean
}

export function MarketView({ job, telemetry, mph, isZh, preview, labels }: MarketViewProps) {
  const text = useText()
  const mk = text.freight.market
  const mapScale = useMapScale()
  const rawPlaces = usePlaces()
  const liveJobMarket = useLive((state) => state.jobMarket)
  const liveOwnedGarages = useLive((state) => state.ownedGarages)
  const liveHeadquarters = useLive((state) => state.headquarters)
  const liveRouteTargets = useLive((state) => state.routeTargets)

  const previewBundle = useMemo(() => (preview ? createPreviewJobMarket(isZh) : null), [preview, isZh])
  const snapshot: JobMarketSnapshot | null = liveJobMarket ?? previewBundle?.snapshot ?? null
  const hasSnapshot = Boolean(snapshot)
  const places: readonly Destination[] | null | undefined =
    rawPlaces && rawPlaces.length > 0 ? rawPlaces : (previewBundle?.places ?? rawPlaces)
  const ownedGarages = liveJobMarket ? liveOwnedGarages : (previewBundle?.ownedGarages ?? liveOwnedGarages)
  const headquarters = liveJobMarket ? liveHeadquarters : (previewBundle?.headquarters ?? liveHeadquarters)

  const shellRef = useRef<HTMLDivElement>(null)
  const [isNarrow, setIsNarrow] = useState(false)
  const [narrowDetailOpen, setNarrowDetailOpen] = useState(false)
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)

  const [filter, setFilter] = useState<MarketFilterState>(DEFAULT_MARKET_FILTER)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [visibleCount, setVisibleCount] = useState(PAGE_BATCH)
  const [refreshing, setRefreshing] = useState(false)
  const [routingId, setRoutingId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null)
  const [sortStatusText, setSortStatusText] = useState('')

  // Track container width so narrow screens smoothly switch from split-view to pushed detail page.
  useEffect(() => {
    const el = shellRef.current
    if (!el) return
    const update = () => {
      const narrow = el.clientWidth > 0 && el.clientWidth <= NARROW_WIDTH_PX
      setIsNarrow(narrow)
      if (!narrow) setNarrowDetailOpen(false)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasSnapshot])

  // Auto-dismiss transient feedback banner after 5 seconds.
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(null), 5000)
    return () => clearTimeout(timer)
  }, [feedback])

  // Clear refreshing spinner as soon as a newer save snapshot arrives.
  const prevSaveTs = useRef<number | null>(null)
  useEffect(() => {
    const ts = snapshot?.saveTimestampMs ?? null
    if (prevSaveTs.current !== null && ts !== null && ts !== prevSaveTs.current && refreshing) {
      setRefreshing(false)
      setFeedback({ tone: 'good', text: mk.refreshDone })
    }
    prevSaveTs.current = ts
  }, [snapshot?.saveTimestampMs, refreshing, mk.refreshDone])

  // Quantize 60Hz telemetry coordinates into 20m ground buckets (~380m game distance)
  const livePosX = telemetry?.x ?? previewBundle?.telemetry.x ?? null
  const livePosZ = telemetry?.z ?? previewBundle?.telemetry.z ?? null
  const quantizedX = livePosX !== null ? Math.round(livePosX / TRUCK_MOVE_THRESHOLD_M) * TRUCK_MOVE_THRESHOLD_M : null
  const quantizedZ = livePosZ !== null ? Math.round(livePosZ / TRUCK_MOVE_THRESHOLD_M) * TRUCK_MOVE_THRESHOLD_M : null
  const truckPos = useMemo<[number, number] | null>(
    () => (quantizedX !== null && quantizedZ !== null ? [quantizedX, quantizedZ] : null),
    [quantizedX, quantizedZ],
  )

  const rawGameTime = telemetry?.gameTime ?? previewBundle?.telemetry.gameTime ?? snapshot?.saveGameTime ?? 0
  const quantizedGameTime = rawGameTime > 0 ? Math.floor(rawGameTime / 5) * 5 : 0
  const nextRestStop = telemetry?.nextRestStop ?? previewBundle?.telemetry.nextRestStop ?? null
  const fuelRangeKm = telemetry?.fuelRange ?? previewBundle?.telemetry.fuelRange ?? null
  const localScale = telemetry?.localScale ?? null

  const placeIndex = useMemo(() => indexMarketPlaces(places), [places])
  const isQuick = filter.mode === 'quick'

  // Batch-query real road-graph driving distances & travel times for all Freight Market pickup depots.
  const roadQueryX = livePosX !== null ? Math.round(livePosX / ROAD_QUERY_MOVE_M) * ROAD_QUERY_MOVE_M : null
  const roadQueryZ = livePosZ !== null ? Math.round(livePosZ / ROAD_QUERY_MOVE_M) * ROAD_QUERY_MOVE_M : null
  const rawHeading = telemetry?.heading ?? null
  const roadHeadingBucket = rawHeading !== null ? ((Math.round(rawHeading * 8) % 8) + 8) % 8 : null
  const pickupNodes = useMemo(
    () => (snapshot && !isQuick ? collectPickupNodeIds(snapshot, placeIndex) : EMPTY_NODES),
    [snapshot, placeIndex, isQuick],
  )
  const pickupNodesKey = useMemo(() => pickupNodes.join(','), [pickupNodes])
  const [roadCache, setRoadCache] = useState<{
    places: readonly Destination[] | null | undefined
    distances: ReadonlyMap<string, RoadDistanceMetric>
  } | null>(null)
  const roadDistances = roadCache && roadCache.places === places ? roadCache.distances : null

  useEffect(() => {
    if (
      isQuick ||
      pickupNodes.length === 0 ||
      roadQueryX === null ||
      roadQueryZ === null ||
      (preview && !liveJobMarket)
    ) {
      return
    }
    let cancelled = false
    void askRoadDistances(pickupNodes).then((pairs) => {
      if (cancelled || pairs.length !== pickupNodes.length) return
      const next = new Map<string, RoadDistanceMetric>()
      for (let i = 0; i < pickupNodes.length; i++) {
        const entry = pairs[i]
        if (entry && Number.isFinite(entry[0]) && Number.isFinite(entry[1])) {
          const physM = entry[2]
          if (physM !== undefined && Number.isFinite(physM)) {
            next.set(pickupNodes[i], { gameLengthM: entry[0], gameSeconds: entry[1], physLengthM: physM })
          } else {
            next.set(pickupNodes[i], {
              gameLengthM: entry[0] * mapScale,
              gameSeconds: entry[1] * mapScale,
              physLengthM: entry[0],
            })
          }
        }
      }
      if (next.size > 0) {
        setRoadCache({ places, distances: next })
      }
    })
    return () => {
      cancelled = true
    }
  }, [
    isQuick,
    pickupNodesKey,
    pickupNodes,
    places,
    roadQueryX,
    roadQueryZ,
    roadHeadingBucket,
    preview,
    liveJobMarket,
    mapScale,
  ])

  const computed = useMemo(() => {
    if (!snapshot) return null
    return computeMarketView({
      snapshot,
      filter,
      truckPos,
      liveGameTime: quantizedGameTime,
      nextRestStopMinutes: nextRestStop,
      fuelRangeKm,
      placeIndex,
      roadDistances,
      mapScale,
      localScale,
      labels,
      ownedGarages,
      headquarters,
      mph,
      isZh,
    })
  }, [
    snapshot,
    filter,
    truckPos,
    quantizedGameTime,
    nextRestStop,
    fuelRangeKm,
    placeIndex,
    roadDistances,
    mapScale,
    localScale,
    labels,
    ownedGarages,
    headquarters,
    mph,
    isZh,
  ])

  const sortOptions = isQuick ? QUICK_SORT_OPTIONS : FREIGHT_SORT_OPTIONS
  const items = computed?.items ?? EMPTY_ITEMS

  const selectedOffer = useMemo(() => {
    if (items.length === 0) return null
    if (selectedId) {
      const existing = items.find((it) => it.raw.id === selectedId)
      if (existing) return existing
    }
    return items[0]
  }, [items, selectedId])

  const sortLabelFor = (key: MarketSortBy): string => {
    switch (key) {
      case 'recommended':
        return mk.sortRecommended
      case 'unitPrice':
        return mk.sortUnitPrice
      case 'effectiveRate':
        return mk.sortEffectiveRate
      case 'totalReward':
        return mk.sortTotalReward
      case 'distanceKm':
        return mk.sortDistance
      case 'pickupDistanceKm':
        return mk.sortPickupDistance
      case 'remainingMinutes':
        return mk.sortExpiry
    }
  }

  const handleSortClick = (sortBy: MarketSortBy) => {
    setVisibleCount(PAGE_BATCH)
    setFilter((prev) => {
      const nextDir =
        prev.sortBy === sortBy ? (prev.sortDir === 'desc' ? 'asc' : 'desc') : defaultDirectionForSort(sortBy)
      const dirWord = nextDir === 'asc' ? mk.sortAsc : mk.sortDesc
      setSortStatusText(mk.sortAnnounce(sortLabelFor(sortBy), dirWord, items.length))
      return { ...prev, sortBy, sortDir: nextDir }
    })
  }

  const updateFilter = (patch: Partial<MarketFilterState>) => {
    setVisibleCount(PAGE_BATCH)
    setFilter((prev) => ({ ...prev, ...patch }))
  }

  const handleModeChange = (mode: MarketFilterState['mode']) => {
    if (filter.mode === mode) return
    setVisibleCount(PAGE_BATCH)
    setNarrowDetailOpen(false)
    setFilter((prev) => {
      if (mode === 'quick' && (prev.sortBy === 'pickupDistanceKm' || prev.sortBy === 'effectiveRate')) {
        return { ...prev, mode, sortBy: 'recommended', sortDir: 'desc' }
      }
      return { ...prev, mode }
    })
  }

  const activeFilterCount = countActiveSheetFilters(filter)
  const hasNonDefaultSheet = activeFilterCount > 0 || filter.sortBy !== 'recommended'

  const resetFilters = () => {
    setVisibleCount(PAGE_BATCH)
    setFilter((prev) => ({
      ...DEFAULT_MARKET_FILTER,
      mode: prev.mode,
    }))
  }

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    if (preview && !liveJobMarket) {
      setTimeout(() => {
        setRefreshing(false)
        setFeedback({ tone: 'good', text: mk.refreshDone })
      }, 350)
      return
    }
    const wantQuickSave = snapshot?.quickSaveBound ?? true
    const answer = await requestJobMarketRefresh(wantQuickSave)
    if (answer === 'done' && wantQuickSave) {
      setFeedback({ tone: 'info', text: mk.refreshQuickSaveSent(snapshot?.quickSaveKeyLabel) })
      setTimeout(() => setRefreshing(false), 6000)
    } else if (answer === 'keyUnbound') {
      setRefreshing(false)
      setFeedback({ tone: 'warn', text: mk.refreshKeyUnbound })
    } else if (answer === 'gamePaused') {
      setRefreshing(false)
      setFeedback({ tone: 'warn', text: mk.refreshGamePaused })
    } else {
      setRefreshing(false)
      setFeedback({ tone: 'info', text: mk.refreshDone })
    }
  }

  const pickupRouteAction = resolvePickupRouteAction(job, liveRouteTargets)
  const isLockedOnJob = pickupRouteAction === 'addStop'

  const handleNavigatePickup = async (offer: EnrichedJobOffer) => {
    if (routingId) return
    const targetLabel = `${offer.sourceCity} · ${offer.sourceCompany}`
    if (preview && !liveJobMarket) {
      setFeedback({
        tone: 'good',
        text: isLockedOnJob ? mk.navSuccessStop(targetLabel) : mk.navSuccessGo(targetLabel),
        showMapJump: true,
      })
      return
    }
    if (!offer.pickupPlace) {
      setFeedback({ tone: 'warn', text: mk.navNoMapPlace })
      return
    }
    setRoutingId(offer.raw.id)
    try {
      let action = pickupRouteAction
      let answer = await changeRoute(action, offer.pickupPlace.node)
      if (action === 'go' && answer === 'onJob') {
        action = 'addStop'
        answer = await changeRoute(action, offer.pickupPlace.node)
      }
      if (answer === 'done' || answer === 'alreadyThere') {
        const isCityFallback = !offer.matchedDepot
        setFeedback({
          tone: isCityFallback ? 'warn' : 'good',
          text: isCityFallback
            ? action === 'addStop'
              ? mk.navFallbackCityStop(offer.sourceCity, offer.sourceCompany)
              : mk.navFallbackCityGo(offer.sourceCity, offer.sourceCompany)
            : action === 'addStop'
              ? mk.navSuccessStop(targetLabel)
              : mk.navSuccessGo(targetLabel),
          showMapJump: true,
        })
      } else {
        setFeedback({ tone: 'bad', text: mk.navFailed })
      }
    } finally {
      setRoutingId(null)
    }
  }

  // Empty state: no save synced yet
  if (!snapshot) {
    return (
      <div className="fr-empty">
        <div className="fr-empty-icon">
          <MarketGlyph size={40} />
        </div>
        <h1 className="fr-empty-title">{mk.emptyNoSaveTitle}</h1>
        <p className="fr-empty-desc">{mk.emptyNoSaveDesc}</p>
        <div className="fr-empty-actions">
          <button
            type="button"
            className="fr-action-pill primary"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
          >
            <RefreshGlyph size={20} />
            <span>{refreshing ? mk.refreshing : mk.refresh}</span>
          </button>
        </div>
      </div>
    )
  }

  const visibleItems = items.slice(0, visibleCount)
  const remainingHidden = Math.max(0, items.length - visibleItems.length)
  const currentSortLabel = sortLabelFor(filter.sortBy)
  const showDetailOnly = isNarrow && narrowDetailOpen && selectedOffer !== null

  const renderDetailPane = (offer: EnrichedJobOffer) => (
    <aside className="fr-module fr-mk-detail" aria-label={offer.cargoName}>
      <header className="fr-mk-detail-head">
        {isNarrow && (
          <button type="button" className="fr-mk-back-btn" onClick={() => setNarrowDetailOpen(false)}>
            <BackChevronGlyph size={20} />
            <span>{mk.backToList}</span>
          </button>
        )}
        <h2 className="fr-mk-detail-title">{offer.cargoName}</h2>
        {offer.cargoMassText !== '--' && <span className="fr-mk-detail-mass">{offer.cargoMassText}</span>}
      </header>

      <div className="fr-mk-detail-scroll">
        {!offer.raw.skillUnlocked && (
          <div className="fr-mk-lock-warn">
            <AlertTriangleGlyph size={18} />
            <span>{mk.skillLockedWarn}</span>
          </div>
        )}

        {/* Route Card */}
        <div className="fr-mk-detail-route">
          <div className="fr-mk-endpoint">
            <span className="fr-mk-endpoint-kicker">{text.pickup}</span>
            <strong>{offer.sourceCity}</strong>
            <span>{offer.sourceCompany}</span>
          </div>
          <RouteArrowGlyph size={22} />
          <div className="fr-mk-endpoint end">
            <span className="fr-mk-endpoint-kicker">{text.delivery}</span>
            <strong>{offer.destCity}</strong>
            <span>{offer.destCompany}</span>
          </div>
        </div>

        {/* Minimal 2x2 Core Numbers */}
        <div className="fr-mk-kpi-grid">
          <div className="fr-mk-kpi">
            <span className="fr-mk-kpi-label">{mk.totalReward}</span>
            <strong className="fr-mk-kpi-val tone-good">{formatCurrency(offer.payout.totalReward, mph)}</strong>
          </div>
          <div className="fr-mk-kpi">
            <span className="fr-mk-kpi-label">{isQuick ? mk.unitRate : mk.sortEffectiveRate}</span>
            <strong className="fr-mk-kpi-val">
              {formatMarketRate(isQuick ? offer.payout.unitPricePerKm : offer.effectiveRatePerKm, mph)}
            </strong>
          </div>
          <div className="fr-mk-kpi">
            <span className="fr-mk-kpi-label">{mk.haulLength}</span>
            <strong className="fr-mk-kpi-val">{formatMarketDistance(offer.raw.distanceKm, mph)}</strong>
          </div>
          <div className="fr-mk-kpi">
            <span className="fr-mk-kpi-label">{isQuick ? mk.expiresIn : mk.pickupDistance}</span>
            <strong className="fr-mk-kpi-val">
              {isQuick
                ? offer.remainingMinutes !== null
                  ? formatDuration(offer.remainingMinutes, isZh)
                  : '--'
                : formatMarketDistance(offer.pickupDistanceKm, mph)}
            </strong>
            {!isQuick && offer.pickupStraightDistanceKm !== null && (
              <span className="fr-mk-kpi-sub">
                {offer.pickupRoadDistanceKm !== null
                  ? mk.pickupStraightShort(formatMarketDistance(offer.pickupStraightDistanceKm, mph))
                  : mk.pickupStraightEst}
              </span>
            )}
          </div>
        </div>

        {/* Practical Operational Status Chips (only genuine driving constraints) */}
        <div className="fr-mk-detail-flags">
          {isQuick && (
            <span className="fr-mk-flag good">
              <CheckCircleGlyph size={15} />
              <span>{mk.badgeCompanyTruck}</span>
            </span>
          )}
          {offer.fitsCurrentHos && (
            <span className="fr-mk-flag good">
              <CheckCircleGlyph size={15} />
              <span>{mk.badgeHosDirect}</span>
            </span>
          )}
          {!isQuick && offer.fitsCurrentFuel && (
            <span className="fr-mk-flag good">
              <CheckCircleGlyph size={15} />
              <span>{mk.badgeFuelDirect}</span>
            </span>
          )}
          {(offer.raw.ferryPrice > 0 || offer.raw.ferryTime > 0) && (
            <span className={`fr-mk-flag ${isQuick ? 'neutral' : 'warn'}`}>
              <FerryGlyph size={15} />
              <span>
                {isQuick
                  ? mk.ferryIncludedQuick(formatDuration(offer.raw.ferryTime, isZh))
                  : mk.ferryIncluded(
                      formatCurrency(offer.raw.ferryPrice, mph),
                      formatDuration(offer.raw.ferryTime, isZh),
                    )}
              </span>
            </span>
          )}
          {!isQuick && offer.pickupUnreachable && (
            <span className="fr-mk-flag bad">
              <AlertTriangleGlyph size={15} />
              <span>{offer.pickupNeedsRest ? mk.warnPickupExpiringRest : mk.warnPickupExpiring}</span>
            </span>
          )}
          {!isQuick && !offer.raw.sourceDiscovered && (
            <span className="fr-mk-flag neutral">{mk.flagUndiscoveredOrigin}</span>
          )}
          {!isQuick && offer.raw.destDiscovered === false && (
            <span className="fr-mk-flag good">{mk.flagNewDestination}</span>
          )}
          {!isQuick && offer.destOutboundCount > 0 && (
            <span className="fr-mk-flag neutral">{mk.flagDestOutbound(offer.destOutboundCount)}</span>
          )}
          {!isQuick && offer.destOutboundCount === 0 && (computed?.totalInMode ?? 0) >= 15 && (
            <span className="fr-mk-flag warn">{mk.flagDestNoOutbound}</span>
          )}
          {!isQuick && offer.remainingMinutes !== null && offer.remainingMinutes < 180 && (
            <span className={`fr-mk-flag ${offer.remainingMinutes < 90 ? 'bad' : 'warn'}`}>
              <ClockGlyph size={15} />
              <span>
                {mk.expiresIn} {formatDuration(offer.remainingMinutes, isZh)}
              </span>
            </span>
          )}
          {offer.raw.urgency === 2 && <span className="fr-mk-flag bad">{mk.badgeUrgent}</span>}
          {offer.raw.urgency === 1 && <span className="fr-mk-flag warn">{mk.badgeImportant}</span>}
          {offer.raw.adrClass > 0 && <span className="fr-mk-flag warn">{mk.badgeAdr(offer.raw.adrClass)}</span>}
          {offer.raw.fragile && <span className="fr-mk-flag neutral">{mk.badgeFragile}</span>}
          {offer.raw.estimated && <span className="fr-mk-flag neutral">{mk.badgeEstimated}</span>}
        </div>

        {/* Native Collapsible Payout Breakdown (collapsed by default for minimal view) */}
        <details
          key={offer.raw.id}
          className="fr-mk-disclosure"
          onToggle={(event) => {
            const el = event.currentTarget
            if (el.open) {
              setTimeout(() => {
                if (el.open) el.scrollIntoView({ behavior: 'smooth', block: 'end' })
              }, 260)
            }
          }}
        >
          <summary>{mk.payoutDetails}</summary>
          <dl className="fr-mk-payout-list">
            {!isQuick && (
              <div>
                <dt>{mk.unitRate}</dt>
                <dd>{formatMarketRate(offer.payout.unitPricePerKm, mph)}</dd>
              </div>
            )}
            <div>
              <dt>{mk.fixedFee}</dt>
              <dd>{formatCurrency(offer.payout.fixedRevenue, mph)}</dd>
            </div>
            <div>
              <dt>{mk.baseFreight}</dt>
              <dd>{formatCurrency(offer.payout.baseRevenue, mph)}</dd>
            </div>
            {offer.payout.levelBonus > 0 && (
              <div>
                <dt>{mk.levelBonus(snapshot.playerLevel)}</dt>
                <dd>+{formatCurrency(offer.payout.levelBonus, mph)}</dd>
              </div>
            )}
            {offer.payout.skillBonus > 0 && (
              <div>
                <dt>{mk.skillBonus}</dt>
                <dd>+{formatCurrency(offer.payout.skillBonus, mph)}</dd>
              </div>
            )}
            {offer.payout.urgencyBonus > 0 && (
              <div>
                <dt>{mk.urgencyBonus}</dt>
                <dd>+{formatCurrency(offer.payout.urgencyBonus, mph)}</dd>
              </div>
            )}
            {!isQuick && offer.raw.ferryPrice > 0 && (
              <div className="deduct">
                <dt>{mk.ferryCost}</dt>
                <dd>-{formatCurrency(offer.raw.ferryPrice, mph)}</dd>
              </div>
            )}
          </dl>
        </details>
      </div>

      {/* Primary Action Footer */}
      <div className="fr-mk-detail-footer">
        {isQuick ? (
          <div className="fr-mk-quick-tip">{mk.quickJobDirectTip}</div>
        ) : (
          <button
            type="button"
            className="fr-mk-nav-primary"
            disabled={routingId !== null}
            onClick={() => void handleNavigatePickup(offer)}
          >
            <NavPinGlyph size={20} />
            <span>{isLockedOnJob ? mk.addPickupStop : mk.navigatePickup}</span>
          </button>
        )}
      </div>
    </aside>
  )

  return (
    <div ref={shellRef} className="fr-mk-shell">
      <p role="status" className="fr-sr-only">
        {sortStatusText}
      </p>

      {/* Single Clean CarPlay Action Bar (no search, no horizontal micro-chip rail) */}
      {!showDetailOnly && (
        <div className="fr-mk-toolbar">
          <div className="fr-mk-mode-seg" role="group" aria-label={mk.title}>
            <button
              type="button"
              className={`fr-mk-mode-btn${filter.mode === 'freight' ? ' active' : ''}`}
              aria-pressed={filter.mode === 'freight'}
              onClick={() => handleModeChange('freight')}
            >
              {mk.modeFreight}
            </button>
            <button
              type="button"
              className={`fr-mk-mode-btn${filter.mode === 'quick' ? ' active' : ''}`}
              aria-pressed={filter.mode === 'quick'}
              onClick={() => handleModeChange('quick')}
            >
              {mk.modeQuick}
            </button>
          </div>

          <div className="fr-mk-bar-actions">
            <button
              type="button"
              className={`fr-mk-bar-btn${hasNonDefaultSheet ? ' active' : ''}`}
              onClick={() => setFilterSheetOpen(true)}
            >
              <FilterGlyph size={19} />
              <span>{currentSortLabel}</span>
              {activeFilterCount > 0 && <span className="fr-mk-badge-count">{activeFilterCount}</span>}
            </button>

            <button
              type="button"
              className={`fr-mk-bar-btn${refreshing ? ' spinning' : ''}`}
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              title={
                snapshot.quickSaveBound && snapshot.quickSaveKeyLabel
                  ? `${mk.refresh} (${snapshot.quickSaveKeyLabel})`
                  : mk.refresh
              }
            >
              <RefreshGlyph size={19} />
              <span>{refreshing ? mk.refreshing : mk.refresh}</span>
            </button>

            <span className="fr-mk-count">{mk.offerCount(items.length, computed?.totalInMode ?? 0)}</span>
          </div>
        </div>
      )}

      {/* Non-blocking inline feedback banner */}
      {feedback && (
        <div className={`fr-mk-feedback tone-${feedback.tone}`} role="status">
          <span className="fr-mk-feedback-text">{feedback.text}</span>
          {feedback.showMapJump && (
            <button type="button" className="fr-mk-feedback-btn" onClick={() => go({ type: 'openApp', app: 'maps' })}>
              {mk.openInMaps}
            </button>
          )}
        </div>
      )}

      {/* Main Split Stage (or Pushed Detail on Narrow Screens) */}
      {items.length === 0 ? (
        <div className="fr-empty fr-mk-empty-filtered">
          <div className="fr-empty-icon">
            <MarketGlyph size={38} />
          </div>
          <h2 className="fr-empty-title">{mk.emptyNoMatchTitle}</h2>
          <p className="fr-empty-desc">{mk.emptyNoMatchDesc}</p>
          {hasNonDefaultSheet && (
            <div className="fr-empty-actions">
              <button type="button" className="fr-action-pill primary" onClick={resetFilters}>
                {mk.resetFilters}
              </button>
            </div>
          )}
        </div>
      ) : showDetailOnly && selectedOffer ? (
        <div className="fr-mk-stage single">{renderDetailPane(selectedOffer)}</div>
      ) : (
        <div className={`fr-mk-stage${isNarrow ? ' single' : ''}`}>
          {/* Left Pane: Large Scannable Offer Cards */}
          <div className="fr-mk-list" role="listbox" aria-label={mk.title}>
            {visibleItems.map((item, index) => {
              const selected = !isNarrow && selectedOffer?.raw.id === item.raw.id
              const isDeferred = index >= DEFER_RENDER_AFTER
              const primaryRate = isQuick ? item.payout.unitPricePerKm : item.effectiveRatePerKm
              return (
                <button
                  key={item.raw.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`fr-mk-card${selected ? ' selected' : ''}${isDeferred ? ' fr-mk-card-deferred' : ''}${!item.raw.skillUnlocked ? ' locked' : ''}`}
                  onClick={() => {
                    setSelectedId(item.raw.id)
                    if (isNarrow) setNarrowDetailOpen(true)
                  }}
                >
                  <div className="fr-mk-card-row top">
                    <span className="fr-mk-card-route">
                      <span className="fr-mk-city">{item.sourceCity}</span>
                      <span className="fr-mk-arrow" aria-hidden="true">
                        →
                      </span>
                      <span className="fr-mk-city">{item.destCity}</span>
                    </span>
                    <strong className="fr-mk-card-pay">{formatCurrency(item.payout.totalReward, mph)}</strong>
                  </div>

                  <div className="fr-mk-card-row mid">
                    <span className="fr-mk-cargo-name">{item.cargoName}</span>
                    <span className="fr-mk-card-rate">{formatMarketRate(primaryRate, mph)}</span>
                  </div>

                  <div className="fr-mk-card-row bot">
                    <span className="fr-mk-card-meta">
                      <span>{formatMarketDistance(item.raw.distanceKm, mph)}</span>
                      {!isQuick && item.pickupDistanceKm !== null && (
                        <>
                          <span className="fr-mk-meta-dot" aria-hidden="true">
                            ·
                          </span>
                          <span className={item.pickupDistanceKm <= 80 ? 'tone-good' : undefined}>
                            {item.pickupRoadDistanceKm !== null
                              ? mk.pickupAway(formatMarketDistance(item.pickupRoadDistanceKm, mph))
                              : mk.pickupStraightShort(formatMarketDistance(item.pickupDistanceKm, mph))}
                          </span>
                          {item.pickupRoadDistanceKm !== null && item.pickupStraightDistanceKm !== null && (
                            <span className="fr-mk-meta-sub">
                              {mk.pickupStraightParen(formatMarketDistance(item.pickupStraightDistanceKm, mph))}
                            </span>
                          )}
                        </>
                      )}
                      {isQuick && item.remainingMinutes !== null && (
                        <>
                          <span className="fr-mk-meta-dot" aria-hidden="true">
                            ·
                          </span>
                          <span className={item.remainingMinutes < 90 ? 'tone-bad' : undefined}>
                            {formatDuration(item.remainingMinutes, isZh)}
                          </span>
                        </>
                      )}
                    </span>

                    <span className="fr-mk-card-pills">
                      {!isQuick && item.pickupUnreachable && (
                        <span className="fr-mk-pill bad">{mk.badgeMayExpire}</span>
                      )}
                      {!isQuick && !item.raw.sourceDiscovered && !item.pickupUnreachable && (
                        <span className="fr-mk-pill neutral">{mk.badgeUndiscovered}</span>
                      )}
                      {!item.raw.skillUnlocked && (
                        <span className="fr-mk-pill bad">
                          <LockGlyph size={13} />
                          <span>{mk.badgeSkillLocked}</span>
                        </span>
                      )}
                      {item.raw.skillUnlocked && item.raw.urgency === 2 && (
                        <span className="fr-mk-pill bad">{mk.badgeUrgent}</span>
                      )}
                      {item.raw.skillUnlocked && item.raw.urgency === 1 && (
                        <span className="fr-mk-pill warn">{mk.badgeImportant}</span>
                      )}
                      {item.raw.skillUnlocked && item.raw.adrClass > 0 && (
                        <span className="fr-mk-pill warn">{mk.badgeAdr(item.raw.adrClass)}</span>
                      )}
                      {item.raw.ferryPrice > 0 && (
                        <span className="fr-mk-pill neutral" aria-label="Ferry">
                          <FerryGlyph size={14} />
                        </span>
                      )}
                    </span>
                  </div>
                </button>
              )
            })}

            {remainingHidden > 0 && (
              <button type="button" className="fr-mk-load-more" onClick={() => setVisibleCount((c) => c + PAGE_BATCH)}>
                {mk.loadMore(remainingHidden)}
              </button>
            )}
          </div>

          {/* Right Pane: Minimalist Inspector (Wide Screens) */}
          {!isNarrow && selectedOffer && renderDetailPane(selectedOffer)}
        </div>
      )}

      {/* In-Panel CarPlay Sort & Filter Sheet (preserves <Cursor /> and rounded panel corners) */}
      {filterSheetOpen && (
        <div className="fr-mk-sheet" role="region" aria-label={mk.filterSheetTitle}>
          <header className="fr-mk-sheet-head">
            <h2 className="fr-mk-sheet-title">{mk.filterSheetTitle}</h2>
            <div className="fr-mk-sheet-actions">
              {hasNonDefaultSheet && (
                <button type="button" className="fr-mk-sheet-reset" onClick={resetFilters}>
                  {mk.resetFilters}
                </button>
              )}
              <button type="button" className="fr-mk-sheet-done" onClick={() => setFilterSheetOpen(false)}>
                {mk.done}
              </button>
            </div>
          </header>

          <div className="fr-mk-sheet-scroll">
            {/* Section 1: Sort Order */}
            <section className="fr-mk-sheet-group">
              <h3 className="fr-mk-sheet-label">{mk.sortSectionTitle}</h3>
              <div className="fr-mk-option-grid">
                {sortOptions.map((key) => {
                  const active = filter.sortBy === key
                  const label = sortLabelFor(key)
                  const dirGlyph = filter.sortDir === 'desc' ? '↓' : '↑'
                  const dirWord = filter.sortDir === 'desc' ? mk.sortDesc : mk.sortAsc
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`fr-mk-option${active ? ' active' : ''}`}
                      aria-pressed={active}
                      aria-label={active ? `${label} (${dirWord})` : label}
                      onClick={() => handleSortClick(key)}
                    >
                      <span>{label}</span>
                      {active && <span className="fr-mk-sort-dir">{dirGlyph}</span>}
                    </button>
                  )
                })}
              </div>
            </section>

            {/* Section 2: Pickup Radius (Freight Market only) */}
            {!isQuick && (
              <section className="fr-mk-sheet-group">
                <h3 className="fr-mk-sheet-label">{mk.radiusSectionTitle}</h3>
                <div className="fr-mk-option-grid cols-4">
                  {RADIUS_OPTIONS.map((radius) => {
                    const active = filter.radiusKm === radius
                    return (
                      <button
                        key={String(radius)}
                        type="button"
                        className={`fr-mk-option${active ? ' active' : ''}`}
                        aria-pressed={active}
                        onClick={() => updateFilter({ radiusKm: radius })}
                      >
                        {formatRadiusChip(radius, mk.radiusAll, mph)}
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Section 3: Cargo Attributes */}
            <section className="fr-mk-sheet-group">
              <h3 className="fr-mk-sheet-label">{mk.tagsSectionTitle}</h3>
              <div className="fr-mk-option-grid">
                {!isQuick && (
                  <SheetToggle
                    active={filter.discoveredOnly}
                    label={mk.filterDiscovered}
                    onClick={() => updateFilter({ discoveredOnly: !filter.discoveredOnly })}
                  />
                )}
                <SheetToggle
                  active={filter.urgentOnly}
                  label={mk.filterUrgent}
                  onClick={() => updateFilter({ urgentOnly: !filter.urgentOnly })}
                />
                <SheetToggle
                  active={filter.valuableOnly}
                  label={mk.filterValuable}
                  onClick={() => updateFilter({ valuableOnly: !filter.valuableOnly })}
                />
                <SheetToggle
                  active={filter.fragileOnly}
                  label={mk.filterFragile}
                  onClick={() => updateFilter({ fragileOnly: !filter.fragileOnly })}
                />
                <SheetToggle
                  active={filter.adrOnly}
                  label={mk.filterAdr}
                  onClick={() => updateFilter({ adrOnly: !filter.adrOnly })}
                />
                <SheetToggle
                  active={filter.heavyOnly}
                  label={mk.filterHeavy}
                  onClick={() => updateFilter({ heavyOnly: !filter.heavyOnly })}
                />
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  )
}

function SheetToggle({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" className={`fr-mk-option${active ? ' active' : ''}`} aria-pressed={active} onClick={onClick}>
      <span>{label}</span>
    </button>
  )
}
