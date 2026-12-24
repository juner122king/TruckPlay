import { useEffect, useMemo, useRef, useState } from 'react'
import {
  cabClock,
  type CompanySnapshot,
  type Telemetry,
  type TruckWearBreakdown,
  type UsedTruckOffer,
} from '../../../shared/host'
import { usePlaces } from '../../maps/places'
import { toLngLat } from '../../maps/projection'
import { changeRoute } from '../../maps/routeChange'
import { requestJobMarketRefresh } from '../../state/gameAction'
import { triggerGameAction } from '../../state/phone'
import { formatDistance, formatMoney } from '../../state/simulation'
import { go, useLive } from '../../state/store'
import { useText } from '../../state/text'
import { type WearGrade, type WearPartId } from './freight'
import {
  BackChevronGlyph,
  BookmarkGlyph,
  CompareGlyph,
  ExternalIconGlyph,
  GarageGlyph,
  NavPinGlyph,
  RefreshGlyph,
  StarGlyph,
  UsedTruckGlyph,
} from './glyphs'
import { type BlueprintPart, TruckBlueprint } from './TruckBlueprint'
import {
  collectUsedBrands,
  computeFleetCapacity,
  computeOfferDiscount,
  createPreviewUsedTruckCompany,
  DEFAULT_USED_FILTER,
  evaluateAiDriverFit,
  filterAndSortUsedTrucks,
  findMatchingDealer,
  formatCompactDuration,
  normalizeBreakdown,
  partTotalWear,
  remainingOfferMinutes,
  resolveOfferBrand,
  resolveOfferPermanentWear,
  resolveOfferStars,
  resolveOfferTitle,
  type UsedTruckConditionFilter,
  type UsedTruckFilterState,
  type UsedTruckSortBy,
  useUsedTrucks,
} from './usedTrucks'

type TruckPartKey = keyof TruckWearBreakdown
const NARROW_WIDTH_PX = 780
const EXPIRING_SOON_MIN = 360 // 6 in-game hours
const TRUCK_PARTS: readonly TruckPartKey[] = ['engine', 'transmission', 'cabin', 'chassis', 'wheels']
const EMPTY_OFFERS: UsedTruckOffer[] = []

interface FeedbackBanner {
  tone: 'info' | 'good' | 'warn' | 'bad'
  text: string
  showMapJump?: boolean
}

interface UsedTrucksViewProps {
  telemetry: Telemetry | null
  mph: boolean
  isZh: boolean
  preview: boolean
  focusedOfferId?: string | null
  onConsumeFocusedOffer?: () => void
}

function wearGradeFor(totalFraction: number): WearGrade {
  if (totalFraction >= 0.3) return 'bad'
  if (totalFraction >= 0.14) return 'warn'
  return 'good'
}

export function UsedTrucksView({
  telemetry,
  mph,
  isZh,
  preview,
  focusedOfferId,
  onConsumeFocusedOffer,
}: UsedTrucksViewProps) {
  const text = useText()
  const u = text.freight.used
  const places = usePlaces()
  const liveCompany = useLive((s) => s.company)
  const clockShift = useLive((s) => s.clockShift)

  const watchlist = useUsedTrucks((s) => s.watchlist)
  const compareIds = useUsedTrucks((s) => s.compareIds)
  const toggleWatch = useUsedTrucks((s) => s.toggleWatch)
  const removeWatch = useUsedTrucks((s) => s.removeWatch)
  const toggleCompare = useUsedTrucks((s) => s.toggleCompare)
  const clearCompare = useUsedTrucks((s) => s.clearCompare)

  const previewCompany = useMemo(() => (preview ? createPreviewUsedTruckCompany(isZh) : null), [preview, isZh])
  const company: CompanySnapshot | null = liveCompany ?? previewCompany
  const offers = company?.usedTrucks ?? EMPTY_OFFERS

  const currentGameTime = useMemo(() => {
    if (telemetry) return cabClock(telemetry, clockShift)
    return company?.usedTruckMarket?.saveGameTime ?? null
  }, [telemetry, clockShift, company?.usedTruckMarket?.saveGameTime])

  const balance = company ? company.bank.moneyAccount : null
  const capacity = useMemo(() => computeFleetCapacity(company), [company])
  const brands = useMemo(() => collectUsedBrands(offers), [offers])

  const shellRef = useRef<HTMLDivElement>(null)
  const [isNarrow, setIsNarrow] = useState(false)
  const [narrowDetailOpen, setNarrowDetailOpen] = useState(false)
  const [filter, setFilter] = useState<UsedTruckFilterState>(DEFAULT_USED_FILTER)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedPart, setSelectedPart] = useState<WearPartId | null>(null)
  const [compareOpen, setCompareOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [routing, setRouting] = useState(false)
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null)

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
  }, [])

  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(null), 5000)
    return () => clearTimeout(timer)
  }, [feedback])

  const filteredOffers = useMemo(
    () =>
      filterAndSortUsedTrucks(offers, filter, {
        balance,
        watchlist,
        currentGameTime,
      }),
    [offers, filter, balance, watchlist, currentGameTime],
  )

  // Consume deep-link offer selection arriving from Messages.
  const [prevFocusedOfferId, setPrevFocusedOfferId] = useState<string | null | undefined>(undefined)
  if (focusedOfferId !== prevFocusedOfferId) {
    setPrevFocusedOfferId(focusedOfferId)
    if (focusedOfferId) {
      setSelectedId(focusedOfferId)
      setCompareOpen(false)
      if (isNarrow) setNarrowDetailOpen(true)
    }
  }
  useEffect(() => {
    if (!focusedOfferId) return
    onConsumeFocusedOffer?.()
  }, [focusedOfferId, onConsumeFocusedOffer])

  // Keep a valid offer selected when filters change or offers refresh.
  const activeOffer = useMemo(() => {
    if (selectedId) {
      const found = filteredOffers.find((o) => o.id === selectedId) ?? offers.find((o) => o.id === selectedId)
      if (found) return found
    }
    return filteredOffers[0] ?? null
  }, [selectedId, filteredOffers, offers])

  const removedWatchEntries = useMemo(() => {
    const activeIds = new Set(offers.map((o) => o.id))
    return Object.values(watchlist).filter((entry) => !activeIds.has(entry.id))
  }, [offers, watchlist])

  const comparedOffers = useMemo(
    () =>
      compareIds.map((id) => offers.find((o) => o.id === id)).filter((item): item is UsedTruckOffer => Boolean(item)),
    [compareIds, offers],
  )

  const marketRefreshMinutes = useMemo(() => {
    const nextTime = company?.usedTruckMarket?.nextGenerationGameTime
    if (!nextTime || currentGameTime === null) return null
    const diff = nextTime - currentGameTime
    return diff > 0 ? diff : null
  }, [company?.usedTruckMarket?.nextGenerationGameTime, currentGameTime])

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    if (preview && !liveCompany) {
      setTimeout(() => {
        setRefreshing(false)
        setFeedback({ tone: 'good', text: u.refreshDone })
      }, 450)
      return
    }
    const answer = await requestJobMarketRefresh()
    const keyLabel = useLive.getState().jobMarket?.quickSaveKeyLabel ?? undefined
    setRefreshing(false)
    if (answer === 'done') {
      setFeedback({ tone: 'info', text: u.refreshTriggered(keyLabel) })
    } else if (answer === 'keyUnbound') {
      setFeedback({ tone: 'warn', text: u.refreshKeyUnbound })
    } else if (answer === 'gamePaused') {
      setFeedback({ tone: 'warn', text: u.refreshGamePaused })
    } else {
      setFeedback({ tone: 'good', text: u.refreshDone })
    }
  }

  const handleRouteDealer = async (offer: UsedTruckOffer) => {
    if (routing) return
    setRouting(true)
    const brand = resolveOfferBrand(offer)
    if (preview && !liveCompany) {
      setRouting(false)
      setFeedback({
        tone: 'good',
        text: u.navAdded(`${brand.label} Dealer`),
        showMapJump: true,
      })
      return
    }
    const rawTelemetry = useLive.getState().telemetry
    if (!rawTelemetry || !places || places.length === 0) {
      setRouting(false)
      setFeedback({ tone: 'bad', text: u.navNoDealer })
      return
    }
    const from = toLngLat(rawTelemetry.x, rawTelemetry.z)
    const match = findMatchingDealer(places, offer, from)
    if (!match) {
      setRouting(false)
      setFeedback({ tone: 'bad', text: u.navNoDealer })
      return
    }
    const route = useLive.getState().route
    const job = useLive.getState().job
    const action = route || job?.active ? 'addStop' : 'go'
    const answer = await changeRoute(action, match.place.node)
    setRouting(false)
    if (answer === 'done' || answer === 'alreadyThere') {
      setFeedback({
        tone: 'good',
        text: u.navAdded(match.place.name || `${brand.label} Dealer`),
        showMapJump: true,
      })
    } else {
      setFeedback({ tone: 'bad', text: u.navFailed })
    }
  }

  const handleOpenGameMenu = async () => {
    if (preview && !liveCompany) {
      setFeedback({ tone: 'info', text: u.openGameMenu })
      return
    }
    await triggerGameAction('openGameDesktop', false)
  }

  const handleOpenGarageManager = async () => {
    if (preview && !liveCompany) {
      setFeedback({ tone: 'info', text: u.openGarageManager })
      return
    }
    await triggerGameAction('openGarageManager', false)
  }

  const conditionChips: readonly { id: UsedTruckConditionFilter; label: string }[] = [
    { id: 'all', label: u.filterAll },
    { id: '4plus', label: u.filter4Plus },
    { id: '3plus', label: u.filter3Plus },
    { id: 'lowPerm', label: u.filterLowPerm },
  ]

  const sortOptions: readonly { id: UsedTruckSortBy; label: string }[] = [
    { id: 'stars', label: u.sortStars },
    { id: 'price', label: u.sortPrice },
    { id: 'odometer', label: u.sortOdometer },
    { id: 'permanentWear', label: u.sortPermWear },
    { id: 'discount', label: u.sortDiscount },
    { id: 'expiring', label: u.sortExpiring },
  ]

  const showListPane = !isNarrow || (!narrowDetailOpen && !compareOpen)
  const showDetailPane = !isNarrow || narrowDetailOpen || compareOpen

  return (
    <div ref={shellRef} className="fr-used-shell">
      {/* Top Summary & Controls Toolbar */}
      <div className="fr-used-toolbar">
        <div className="fr-used-summary-strip">
          <div className="fr-used-stat">
            <span className="fr-used-stat-label">{u.balanceLabel}</span>
            <strong className={balance !== null && balance < 0 ? 'bad' : 'good'}>
              {balance !== null ? formatMoney(balance, mph) : '--'}
            </strong>
          </div>
          <div className="fr-used-stat">
            <span className="fr-used-stat-label">
              {capacity.garageCount > 0
                ? capacity.freeSlots === 0
                  ? u.noFreeSlots
                  : u.freeSlots(capacity.freeSlots, capacity.totalSlots)
                : '--'}
            </span>
          </div>
          {marketRefreshMinutes !== null && (
            <span className="fr-used-meta-pill">
              {u.nextRefreshIn(formatCompactDuration(marketRefreshMinutes, isZh))}
            </span>
          )}
        </div>

        <div className="fr-used-toolbar-actions">
          {compareIds.length > 0 && (
            <button
              type="button"
              className={`fr-used-pill-btn${compareOpen ? ' active' : ''}`}
              onClick={() => setCompareOpen((v) => !v)}
            >
              <CompareGlyph size={15} />
              <span>{u.comparingCount(compareIds.length)}</span>
            </button>
          )}
          <button
            type="button"
            className={`fr-used-pill-btn${refreshing ? ' spinning' : ''}`}
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            <RefreshGlyph size={15} />
            <span>{refreshing ? u.refreshing : u.refreshButton}</span>
          </button>
        </div>
      </div>

      {/* Filter & Sort Bar */}
      <div className="fr-used-filters">
        <div className="fr-used-chip-row">
          {conditionChips.map((chip) => {
            const isAllActive =
              chip.id === 'all' && filter.minCondition === 'all' && !filter.affordableOnly && !filter.watchlistOnly
            const active = chip.id === 'all' ? isAllActive : filter.minCondition === chip.id
            return (
              <button
                key={chip.id}
                type="button"
                className={`fr-used-chip${active ? ' active' : ''}`}
                onClick={() =>
                  setFilter((prev) =>
                    chip.id === 'all'
                      ? { ...prev, minCondition: 'all', affordableOnly: false, watchlistOnly: false }
                      : { ...prev, minCondition: chip.id },
                  )
                }
              >
                {chip.label}
              </button>
            )
          })}
          <button
            type="button"
            className={`fr-used-chip${filter.affordableOnly ? ' active' : ''}`}
            onClick={() => setFilter((prev) => ({ ...prev, affordableOnly: !prev.affordableOnly }))}
          >
            {u.filterAffordable}
          </button>
          <button
            type="button"
            className={`fr-used-chip${filter.watchlistOnly ? ' active' : ''}`}
            onClick={() => setFilter((prev) => ({ ...prev, watchlistOnly: !prev.watchlistOnly }))}
          >
            <BookmarkGlyph size={13} filled={filter.watchlistOnly} />
            <span>{u.filterWatchlist}</span>
          </button>
        </div>

        <div className="fr-used-select-row">
          {brands.length > 1 && (
            <select
              className="fr-used-select"
              aria-label={u.brandAll}
              value={filter.brand}
              onChange={(e) => setFilter((prev) => ({ ...prev, brand: e.target.value }))}
            >
              <option value="all">{u.brandAll}</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label} ({b.count})
                </option>
              ))}
            </select>
          )}
          <select
            className="fr-used-select"
            aria-label={u.sortStars}
            value={filter.sortBy}
            onChange={(e) => setFilter((prev) => ({ ...prev, sortBy: e.target.value as UsedTruckSortBy }))}
          >
            {sortOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Transient Feedback Banner */}
      {feedback && (
        <div className={`fr-used-feedback tone-${feedback.tone}`} role="status">
          <span>{feedback.text}</span>
          {feedback.showMapJump && (
            <button
              type="button"
              className="fr-used-feedback-link"
              onClick={() => go({ type: 'openApp', app: 'maps' })}
            >
              {text.messages.actions.viewOnMap}
            </button>
          )}
        </div>
      )}

      {/* Removed Watchlist Alert */}
      {removedWatchEntries.length > 0 && (
        <div className="fr-used-removed-banner">
          <div className="fr-used-removed-copy">
            <strong>{u.watchRemovedTitle}</strong>
            <span>{u.watchRemovedDesc}</span>
          </div>
          <div className="fr-used-removed-items">
            {removedWatchEntries.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="fr-used-removed-chip"
                onClick={() => removeWatch(entry.id)}
              >
                <span>{entry.displayName}</span>
                <span className="fr-used-removed-x">×</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Main Split View or Empty State */}
      {offers.length === 0 ? (
        <div className="fr-empty fr-used-empty">
          <div className="fr-empty-icon">
            <UsedTruckGlyph size={38} />
          </div>
          <h2 className="fr-empty-title">{u.emptyNoSaveTitle}</h2>
          <p className="fr-empty-desc">{u.emptyNoSaveDesc}</p>
          {company?.usedTruckMarket?.diagnostic && (
            <p className="fr-used-diag">{u.emptyDiagnostic(company.usedTruckMarket.diagnostic)}</p>
          )}
        </div>
      ) : (
        <div className={`fr-used-split${isNarrow ? ' narrow' : ''}`}>
          {/* Left Master List */}
          {showListPane && (
            <div className="fr-used-list">
              {filteredOffers.length === 0 ? (
                <div className="fr-used-list-empty">
                  <strong>{u.emptyNoMatchTitle}</strong>
                  <p>{u.emptyNoMatchDesc}</p>
                </div>
              ) : (
                filteredOffers.map((offer) => {
                  const stars = resolveOfferStars(offer)
                  const permPct = Math.round(resolveOfferPermanentWear(offer) * 100)
                  const discount = computeOfferDiscount(offer)
                  const remainingMin = remainingOfferMinutes(offer, currentGameTime)
                  const expiringSoon = remainingMin !== null && remainingMin > 0 && remainingMin <= EXPIRING_SOON_MIN
                  const affordable = balance === null || offer.price <= balance
                  const watched = Boolean(watchlist[offer.id])
                  const inCompare = compareIds.includes(offer.id)
                  const selected = activeOffer?.id === offer.id && !compareOpen

                  return (
                    <article
                      key={offer.id}
                      className={`fr-used-row${selected ? ' selected' : ''}${inCompare ? ' comparing' : ''}${expiringSoon ? ' expiring' : ''}`}
                      onClick={() => {
                        setSelectedId(offer.id)
                        setSelectedPart(null)
                        setCompareOpen(false)
                        if (isNarrow) setNarrowDetailOpen(true)
                      }}
                    >
                      <div className="fr-used-row-top">
                        <div className="fr-used-row-title-wrap">
                          <strong className="fr-used-row-title">{resolveOfferTitle(offer)}</strong>
                          <span className="fr-used-stars" aria-label={u.starsLabel(stars)}>
                            {Array.from({ length: 5 }, (_, idx) => (
                              <StarGlyph key={idx} size={11} filled={idx < stars} />
                            ))}
                          </span>
                        </div>
                        <div className="fr-used-row-price-col">
                          <strong className={`fr-used-price${affordable ? '' : ' over'}`}>
                            {formatMoney(offer.price, mph)}
                          </strong>
                          {discount && <span className="fr-used-discount-tag">-{discount.percent}%</span>}
                        </div>
                      </div>

                      <div className="fr-used-row-meta">
                        <span>{formatDistance(offer.odometerKm, mph)}</span>
                        <span>
                          {u.wearPermanent} {permPct}%
                        </span>
                        {offer.spec?.horsepower ? <span>{offer.spec.horsepower} hp</span> : null}
                        {offer.spec?.axleConfig ? <span>{offer.spec.axleConfig}</span> : null}
                      </div>

                      <div className="fr-used-row-footer">
                        <div className="fr-used-row-badges">
                          {expiringSoon && remainingMin !== null && (
                            <span className="fr-used-badge warn">
                              {u.expiringSoon} · {formatCompactDuration(remainingMin, isZh)}
                            </span>
                          )}
                          {!expiringSoon && remainingMin !== null && remainingMin > 0 && (
                            <span className="fr-used-badge muted">
                              {u.expiresIn(formatCompactDuration(remainingMin, isZh))}
                            </span>
                          )}
                          {!affordable && balance !== null && (
                            <span className="fr-used-badge bad">
                              {u.overBudget(formatMoney(offer.price - balance, mph))}
                            </span>
                          )}
                        </div>
                        <div className="fr-used-row-icons" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className={`fr-used-icon-btn${watched ? ' active-watch' : ''}`}
                            aria-label={u.rowWatchLabel}
                            aria-pressed={watched}
                            onClick={() => toggleWatch(offer)}
                          >
                            <BookmarkGlyph size={14} filled={watched} />
                          </button>
                          <button
                            type="button"
                            className={`fr-used-icon-btn${inCompare ? ' active-cmp' : ''}`}
                            aria-label={u.rowCompareLabel}
                            aria-pressed={inCompare}
                            onClick={() => toggleCompare(offer.id)}
                          >
                            <CompareGlyph size={14} />
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })
              )}
            </div>
          )}

          {/* Right Detail or Compare Workspace */}
          {showDetailPane && (
            <div className="fr-used-detail">
              {compareOpen && comparedOffers.length > 0 ? (
                <ComparePanel
                  offers={comparedOffers}
                  balance={balance}
                  mph={mph}
                  isZh={isZh}
                  currentGameTime={currentGameTime}
                  onClose={() => setCompareOpen(false)}
                  onClear={() => {
                    clearCompare()
                    setCompareOpen(false)
                  }}
                  onPick={(id) => {
                    setSelectedId(id)
                    setCompareOpen(false)
                  }}
                />
              ) : !activeOffer ? (
                <div className="fr-used-list-empty">
                  <p>{u.selectHint}</p>
                </div>
              ) : (
                <OfferDetailPanel
                  offer={activeOffer}
                  balance={balance}
                  freeSlots={capacity.freeSlots}
                  garageCount={capacity.garageCount}
                  mph={mph}
                  isZh={isZh}
                  isNarrow={isNarrow}
                  currentGameTime={currentGameTime}
                  watched={Boolean(watchlist[activeOffer.id])}
                  inCompare={compareIds.includes(activeOffer.id)}
                  selectedPart={selectedPart}
                  routing={routing}
                  onSelectPart={setSelectedPart}
                  onBack={() => setNarrowDetailOpen(false)}
                  onToggleWatch={() => toggleWatch(activeOffer)}
                  onToggleCompare={() => toggleCompare(activeOffer.id)}
                  onRouteDealer={() => void handleRouteDealer(activeOffer)}
                  onOpenGameMenu={() => void handleOpenGameMenu()}
                  onOpenGarageManager={() => void handleOpenGarageManager()}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function OfferDetailPanel({
  offer,
  balance,
  freeSlots,
  garageCount,
  mph,
  isZh,
  isNarrow,
  currentGameTime,
  watched,
  inCompare,
  selectedPart,
  routing,
  onSelectPart,
  onBack,
  onToggleWatch,
  onToggleCompare,
  onRouteDealer,
  onOpenGameMenu,
  onOpenGarageManager,
}: {
  offer: UsedTruckOffer
  balance: number | null
  freeSlots: number
  garageCount: number
  mph: boolean
  isZh: boolean
  isNarrow: boolean
  currentGameTime: number | null
  watched: boolean
  inCompare: boolean
  selectedPart: WearPartId | null
  routing: boolean
  onSelectPart: (part: WearPartId | null) => void
  onBack: () => void
  onToggleWatch: () => void
  onToggleCompare: () => void
  onRouteDealer: () => void
  onOpenGameMenu: () => void
  onOpenGarageManager: () => void
}) {
  const text = useText()
  const u = text.freight.used
  const insp = text.freight.inspection

  const brand = resolveOfferBrand(offer)
  const stars = resolveOfferStars(offer)
  const discount = computeOfferDiscount(offer)
  const remainingMin = remainingOfferMinutes(offer, currentGameTime)
  const breakdown = normalizeBreakdown(offer)
  const aiFit = evaluateAiDriverFit(offer)
  const affordable = balance === null || offer.price <= balance
  const spec = offer.spec

  const partLabels = useMemo<Record<TruckPartKey, string>>(
    () => ({
      engine: insp.engine,
      transmission: insp.transmission,
      cabin: insp.cabin,
      chassis: insp.chassis,
      wheels: insp.wheels,
    }),
    [insp.engine, insp.transmission, insp.cabin, insp.chassis, insp.wheels],
  )

  const blueprintParts = useMemo(() => {
    const map = new Map<WearPartId, BlueprintPart>()
    for (const partId of TRUCK_PARTS) {
      const p = breakdown[partId]
      const total = partTotalWear(p)
      map.set(partId, {
        id: partId,
        group: 'truck',
        name: partLabels[partId],
        fraction: total,
        percentText: `${Math.round(total * 100)}%`,
        grade: wearGradeFor(total),
      })
    }
    return map
  }, [breakdown, partLabels])

  const aiFitText = aiFit === 'suitable' ? u.aiSuitable : aiFit === 'caution' ? u.aiCaution : u.aiUnsuitable

  return (
    <div className="fr-used-detail-stack">
      <div className="fr-used-detail-scroll">
        {isNarrow && (
          <button type="button" className="fr-used-back-btn" onClick={onBack}>
            <BackChevronGlyph size={16} />
            <span>{u.backToList}</span>
          </button>
        )}

        {/* Hero Header */}
        <header className="fr-used-hero">
          <div className="fr-used-hero-left">
            <div className="fr-used-hero-eyebrow">
              <span className="fr-used-stars large" aria-label={u.starsLabel(stars)}>
                {Array.from({ length: 5 }, (_, idx) => (
                  <StarGlyph key={idx} size={15} filled={idx < stars} />
                ))}
              </span>
              <span className={`fr-used-tag${spec?.fromDef ? ' info' : ''}`}>
                <i className="fr-dot" aria-hidden="true" />
                {spec?.fromDef ? u.fromDefBadge : u.inferredBadge}
              </span>
              {remainingMin !== null && remainingMin > 0 && (
                <span className={`fr-used-tag${remainingMin <= EXPIRING_SOON_MIN ? ' warn' : ''}`}>
                  {u.expiresIn(formatCompactDuration(remainingMin, isZh))}
                </span>
              )}
            </div>
            <h2 className="fr-used-hero-title">{resolveOfferTitle(offer)}</h2>
            <div className="fr-used-hero-odo">
              <span>{formatDistance(offer.odometerKm, mph)}</span>
              {offer.integrityOdometerKm && offer.integrityOdometerKm > offer.odometerKm && (
                <span className="fr-used-sep">/ {formatDistance(offer.integrityOdometerKm, mph)}</span>
              )}
              <span className={`fr-used-tag tone-${aiFit}`}>
                <i className="fr-dot" aria-hidden="true" />
                {aiFitText}
              </span>
            </div>
          </div>

          <div className="fr-used-hero-right">
            <div className="fr-used-hero-price-row">
              <div className="fr-used-hero-price">{formatMoney(offer.price, mph)}</div>
              <button
                type="button"
                className={`fr-used-icon-btn large${watched ? ' active-watch' : ''}`}
                aria-label={watched ? u.watchedAction : u.watchAction}
                aria-pressed={watched}
                title={watched ? u.watchedAction : u.watchAction}
                onClick={onToggleWatch}
              >
                <BookmarkGlyph size={15} filled={watched} />
              </button>
              <button
                type="button"
                className={`fr-used-icon-btn large${inCompare ? ' active-cmp' : ''}`}
                aria-label={u.compareAction}
                aria-pressed={inCompare}
                title={u.compareAction}
                onClick={onToggleCompare}
              >
                <CompareGlyph size={15} />
              </button>
            </div>
            <div className="fr-used-hero-sub">
              {discount && (
                <span className="fr-used-hero-discount">
                  {u.discountVsNew(discount.percent, formatMoney(discount.referencePrice, mph))}
                </span>
              )}
              <span className={`fr-used-hero-budget${affordable ? ' good' : ' bad'}`}>
                {affordable ? u.affordable : u.overBudget(formatMoney(offer.price - (balance ?? 0), mph))}
              </span>
            </div>
          </div>
        </header>

        {/* Compact Horizontal Powertrain & Chassis Spec Strip (concise scannable values, zero truncation) */}
        <section className="fr-used-spec-strip" aria-label={u.specsHeading}>
          <div className="fr-used-spec-cell" title={spec?.engineName || undefined}>
            <span>{u.specPower}</span>
            <strong>
              {spec?.horsepower ? `${spec.horsepower} hp` : '--'}
              {spec?.torqueNm ? ` · ${spec.torqueNm} Nm` : ''}
            </strong>
          </div>
          <div className="fr-used-spec-cell" title={spec?.transmissionName || undefined}>
            <span>{u.specTransmission}</span>
            <strong>
              {spec?.gears ? u.specGears(spec.gears) : spec?.transmissionName || '--'}
              {spec?.retarder ? ` · ${u.specRetarderYes}` : ''}
            </strong>
          </div>
          <div className="fr-used-spec-cell" title={spec?.chassisName || undefined}>
            <span>{u.specAxle}</span>
            <strong>
              {spec?.axleConfig || '--'}
              {spec?.tankLiters ? ` · ${u.specTank(spec.tankLiters)}` : ''}
            </strong>
          </div>
          {spec?.cabinName && (
            <div className="fr-used-spec-cell">
              <span>{u.specCabin}</span>
              <strong>{spec.cabinName}</strong>
            </div>
          )}
        </section>

        {/* Side-by-Side CAD Blueprint + 5-Part Fixable vs Permanent Wear Breakdown */}
        <section className="fr-used-card fr-used-wear-card">
          <div className="fr-used-section-head">
            <span className="fr-used-section-title">{u.wearHeading}</span>
            <div className="fr-used-legend">
              <span className="fr-used-legend-item dmg">{u.wearDamage}</span>
              <span className="fr-used-legend-item perm">{u.wearPermanent}</span>
            </div>
          </div>

          <div className="fr-used-wear-split">
            <div className="fr-used-cad-wrap">
              <TruckBlueprint
                parts={blueprintParts}
                coupled={false}
                selectedPart={selectedPart}
                onSelectPart={onSelectPart}
                interactiveTip=""
                normalLabel={u.wearNormal}
                warningLabel={u.wearCaution}
                criticalLabel={u.wearCritical}
              />
            </div>

            <div className="fr-used-wear-matrix">
              {TRUCK_PARTS.map((partId) => {
                const part = breakdown[partId]
                const dmgPct = Math.round(part.damage * 100)
                const permPct = Math.round(part.permanent * 100)
                const active = selectedPart === partId
                return (
                  <button
                    key={partId}
                    type="button"
                    className={`fr-used-wear-row${active ? ' selected' : ''}`}
                    onClick={() => onSelectPart(active ? null : partId)}
                  >
                    <span className="fr-used-wear-name">{partLabels[partId]}</span>
                    <span className="fr-used-wear-track" aria-hidden="true">
                      <span className="fr-used-wear-seg dmg" style={{ width: `${Math.min(100, dmgPct)}%` }} />
                      <span className="fr-used-wear-seg perm" style={{ width: `${Math.min(100, permPct)}%` }} />
                    </span>
                    <span className="fr-used-wear-nums">
                      <em className="dmg">{dmgPct}%</em>
                      <span>/</span>
                      <em className="perm">{permPct}%</em>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Fixed Bottom Smart Action Bar (never overlaps content) */}
      <div className="fr-used-action-bar">
        <button type="button" className="fr-used-action primary" disabled={routing} onClick={onRouteDealer}>
          <NavPinGlyph size={17} />
          <span>{u.navBrandDealer(brand.label)}</span>
        </button>
        <button type="button" className="fr-used-action" onClick={onOpenGameMenu}>
          <ExternalIconGlyph size={17} />
          <span>{u.openGameMenu}</span>
        </button>
        {garageCount > 0 && freeSlots === 0 && (
          <button type="button" className="fr-used-action warn" onClick={onOpenGarageManager}>
            <GarageGlyph size={17} />
            <span>{u.openGarageManager}</span>
          </button>
        )}
      </div>
    </div>
  )
}

function ComparePanel({
  offers,
  balance,
  mph,
  isZh,
  currentGameTime,
  onClose,
  onClear,
  onPick,
}: {
  offers: readonly UsedTruckOffer[]
  balance: number | null
  mph: boolean
  isZh: boolean
  currentGameTime: number | null
  onClose: () => void
  onClear: () => void
  onPick: (id: string) => void
}) {
  const text = useText()
  const u = text.freight.used

  const hasPair = offers.length === 2
  const metrics = offers.map((offer) => ({
    price: offer.price,
    discount: computeOfferDiscount(offer)?.percent ?? null,
    odometer: offer.odometerKm,
    damage: Math.round(offer.wear * 100),
    perm: Math.round(resolveOfferPermanentWear(offer) * 100),
    power: offer.spec?.horsepower ?? null,
    torque: offer.spec?.torqueNm ?? null,
    tank: offer.spec?.tankLiters ?? null,
    rem: remainingOfferMinutes(offer, currentGameTime),
  }))

  const isWinner = (
    idx: number,
    field: 'price' | 'discount' | 'odometer' | 'damage' | 'perm' | 'power' | 'torque' | 'tank' | 'rem',
    mode: 'min' | 'max',
  ) => {
    if (!hasPair) return false
    const a = metrics[idx][field]
    const b = metrics[1 - idx][field]
    if (a === null || b === null || a === b) return false
    return mode === 'min' ? a < b : a > b
  }

  return (
    <div className="fr-used-compare">
      <div className="fr-used-compare-head">
        <h3>{u.compareTitle}</h3>
        <div className="fr-used-compare-actions">
          <button type="button" className="fr-used-pill-btn" onClick={onClear}>
            {u.compareClear}
          </button>
          <button type="button" className="fr-used-pill-btn primary" onClick={onClose}>
            {u.compareClose}
          </button>
        </div>
      </div>

      <div className="fr-used-compare-grid">
        {offers.map((offer, idx) => {
          const stars = resolveOfferStars(offer)
          const discount = computeOfferDiscount(offer)
          const m = metrics[idx]
          const aiFit = evaluateAiDriverFit(offer)
          const affordable = balance === null || offer.price <= balance
          return (
            <div key={offer.id} className="fr-used-compare-col">
              <button type="button" className="fr-used-compare-title" onClick={() => onPick(offer.id)}>
                <strong>{resolveOfferTitle(offer)}</strong>
                <span className="fr-used-stars">
                  {Array.from({ length: 5 }, (_, i) => (
                    <StarGlyph key={i} size={12} filled={i < stars} />
                  ))}
                </span>
              </button>
              <dl className="fr-used-compare-dl">
                <div>
                  <dt>{u.priceLabel}</dt>
                  <dd className={!affordable ? 'bad' : isWinner(idx, 'price', 'min') ? 'winner' : ''}>
                    {formatMoney(offer.price, mph)}
                  </dd>
                </div>
                <div>
                  <dt>{u.discountLabel}</dt>
                  <dd className={isWinner(idx, 'discount', 'max') ? 'winner' : ''}>
                    {discount ? `-${discount.percent}%` : '--'}
                  </dd>
                </div>
                <div>
                  <dt>{u.odometerLabel}</dt>
                  <dd className={isWinner(idx, 'odometer', 'min') ? 'winner' : ''}>
                    {formatDistance(offer.odometerKm, mph)}
                  </dd>
                </div>
                <div>
                  <dt>{u.wearDamage}</dt>
                  <dd className={isWinner(idx, 'damage', 'min') ? 'winner' : ''}>{m.damage}%</dd>
                </div>
                <div>
                  <dt>{u.wearPermanent}</dt>
                  <dd
                    className={
                      m.perm >= 25 ? 'bad' : isWinner(idx, 'perm', 'min') ? 'winner' : m.perm >= 14 ? 'warn' : ''
                    }
                  >
                    {m.perm}%
                  </dd>
                </div>
                <div>
                  <dt>{u.specPower}</dt>
                  <dd className={isWinner(idx, 'power', 'max') ? 'winner' : ''}>
                    {offer.spec?.horsepower ? `${offer.spec.horsepower} hp` : '--'}
                    {offer.spec?.torqueNm ? ` · ${offer.spec.torqueNm} Nm` : ''}
                  </dd>
                </div>
                <div>
                  <dt>{u.specTransmission}</dt>
                  <dd>
                    {offer.spec?.gears ? u.specGears(offer.spec.gears) : '--'}
                    {offer.spec?.retarder ? ` · ${u.specRetarderYes}` : ''}
                  </dd>
                </div>
                <div>
                  <dt>{u.specAxle}</dt>
                  <dd className={isWinner(idx, 'tank', 'max') ? 'winner' : ''}>
                    {offer.spec?.axleConfig || '--'}
                    {offer.spec?.tankLiters ? ` · ${u.specTank(offer.spec.tankLiters)}` : ''}
                  </dd>
                </div>
                <div>
                  <dt>{u.aiDriverHeading}</dt>
                  <dd className={aiFit === 'suitable' ? 'good' : aiFit === 'caution' ? 'warn' : 'bad'}>
                    {aiFit === 'suitable' ? u.aiSuitable : aiFit === 'caution' ? u.aiCaution : u.aiUnsuitable}
                  </dd>
                </div>
                <div>
                  <dt>{u.timeLeftLabel}</dt>
                  <dd className={isWinner(idx, 'rem', 'max') ? 'winner' : ''}>
                    {m.rem !== null && m.rem > 0 ? formatCompactDuration(m.rem, isZh) : '--'}
                  </dd>
                </div>
              </dl>
            </div>
          )
        })}
      </div>
    </div>
  )
}
