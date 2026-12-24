import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { IS_DEMO, isInHost } from '../../../shared/host'
import { formatDeadline } from '../../dashboard/destination'
import { useTripProgress } from '../../dashboard/tripProgress'
import { useMapData } from '../../maps/mapData'
import { nextStop } from '../../maps/nextStop'
import { useClockStyle } from '../../state/hooks'
import { useLive } from '../../state/store'
import { useLanguage, useText } from '../../state/text'
import {
  createPreviewData,
  evaluateHos,
  formatNextBreakLocation,
  isPreviewMode,
  resolveInitialPreviewView,
  resolveLocalizedCity,
  resolveLocalizedCompany,
} from './freight'
import { HosGlyph, InspectionGlyph, MarketGlyph, TruckLineGlyph, UsedTruckGlyph, WaybillGlyph } from './glyphs'
import { HosView } from './HosView'
import { InspectionView } from './InspectionView'
import { MarketView } from './MarketView'
import { useUsedTrucks } from './usedTrucks'
import { UsedTrucksView } from './UsedTrucksView'
import { type FreightTab, WaybillView } from './WaybillView'
import './freight.css'

const TABS: readonly FreightTab[] = ['dispatch', 'inspection', 'hos', 'used']

/**
 * Native Apple CarPlay / iOS 26 Freight Assistant:
 * - Clean 3-tab segmented navigation: context-driven Dispatch (Waybill while hauling / Market while idle),
 *   Vehicle Inspection, and HOS.
 * - Large cab-readable typography and generous 52-60px touch targets built on WestPlay's `--apple-*` palette.
 */
export function FreightApp() {
  const text = useText()
  const language = useLanguage()
  const isZh = language === 'zh_cn' || language.startsWith('zh')
  const clockStyle = useClockStyle()
  const baseId = useId()

  const search = typeof location !== 'undefined' ? location.search : ''
  const preview = isPreviewMode(isInHost(), IS_DEMO, search)
  const [previewDispatchView, setPreviewDispatchView] = useState<'waybill' | 'market'>(() =>
    resolveInitialPreviewView(search),
  )

  const [activeTab, setActiveTab] = useState<FreightTab>('dispatch')
  const [focusedUsedOfferId, setFocusedUsedOfferId] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const applyPending = () => {
      const state = useUsedTrucks.getState()
      if (!state.pendingTab && !state.pendingOfferId) return
      const next = state.consumePendingNavigation()
      if (next.tab) {
        setActiveTab(next.tab)
      }
      if (next.offerId) {
        setFocusedUsedOfferId(next.offerId)
      }
    }
    queueMicrotask(() => {
      if (!cancelled) applyPending()
    })
    const unsub = useUsedTrucks.subscribe(applyPending)
    return () => {
      cancelled = true
      unsub()
    }
  }, [])

  const tabRefs = useRef<Record<FreightTab, HTMLButtonElement | null>>({
    dispatch: null,
    inspection: null,
    hos: null,
    used: null,
  })

  // Live simulator telemetry (quantized to ~1-2Hz) & market snapshot from store
  const rawJob = useLive((state) => state.job)
  const telKey = useLive(
    useShallow((state) => {
      const t = state.telemetry
      if (!t) return null
      return {
        gameTime: t.gameTime,
        mpOffset: t.multiplayerTimeOffset,
        navDist: Math.round(t.navigationDistance / 100) * 100,
        navTime: Math.round(t.navigationTime / 30) * 30,
        fuel: Math.round(t.fuel),
        fuelRange: Math.round(t.fuelRange / 5) * 5,
        restMin: t.nextRestStop !== undefined ? Math.round(t.nextRestStop) : undefined,
        wearEng: Math.round((t.wearEngine ?? 0) * 100),
        wearTrn: Math.round((t.wearTransmission ?? 0) * 100),
        wearCab: Math.round((t.wearCabin ?? 0) * 100),
        wearChs: Math.round((t.wearChassis ?? 0) * 100),
        wearWhl: Math.round((t.wearWheels ?? 0) * 100),
        cargoDmg: Math.round((t.cargoDamage ?? 0) * 100),
        odometer: Math.round(t.odometer ?? 0),
        electric: t.electricEnabled,
        engine: t.engineEnabled,
        airWarn: t.brakeAirPressureWarning,
        oilWarn: t.oilPressureWarning,
        waterWarn: t.waterTemperatureWarning,
        batWarn: t.batteryVoltageWarning,
        adblue: Math.round(t.adblue ?? 0),
        oilTemp: Math.round(t.oilTemperature ?? 0),
        waterTemp: Math.round(t.waterTemperature ?? 0),
        airPress: Math.round(t.brakeAirPressure ?? 0),
      }
    }),
  )
  const rawTelemetry = useMemo(() => (telKey ? useLive.getState().telemetry : null), [telKey])
  const rawTruck = useLive((state) => state.truck)
  const liveJobMarket = useLive((state) => state.jobMarket)
  const mph = useLive((state) => state.mph)
  const clockShift = useLive((state) => state.clockShift)
  const route = useLive((state) => state.route)
  const routeStops = useLive((state) => state.routeStops)
  const routeNext = useLive((state) => state.routeNext)
  const labels = useMapData()?.labels

  const previewData = useMemo(() => (preview ? createPreviewData(isZh) : null), [preview, isZh])

  const telemetry = rawTelemetry ?? previewData?.telemetry ?? null
  const job = rawJob?.active ? rawJob : preview && previewDispatchView === 'waybill' ? (previewData?.job ?? null) : null
  const truck = rawTruck ?? previewData?.truck ?? null
  const isLiveSession = Boolean(rawTelemetry)
  const hasActiveJob = Boolean(job?.active)

  // Always call hook unconditionally before conditional branch rendering
  const trackedTripProgress = useTripProgress(telemetry?.navigationDistance ?? 0, route?.id, route?.distances, job)

  const selectTab = (tab: FreightTab, focus = false) => {
    setActiveTab(tab)
    if (focus) {
      tabRefs.current[tab]?.focus()
    }
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = TABS.indexOf(activeTab)
    let nextIndex = currentIndex
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % TABS.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + TABS.length) % TABS.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = TABS.length - 1
    } else {
      return
    }
    event.preventDefault()
    selectTab(TABS[nextIndex], true)
  }

  const tabId = (tab: FreightTab) => `${baseId}-tab-${tab}`
  const panelId = (tab: FreightTab) => `${baseId}-panel-${tab}`
  const activeTabIndex = TABS.indexOf(activeTab)

  const tabMeta: Record<FreightTab, { label: string; icon: ReactNode }> = {
    dispatch: hasActiveJob
      ? { label: text.freight.tabs.waybill, icon: <WaybillGlyph size={21} /> }
      : { label: text.freight.tabs.market, icon: <MarketGlyph size={21} /> },
    inspection: { label: text.freight.tabs.inspection, icon: <InspectionGlyph size={21} /> },
    hos: { label: text.freight.tabs.hos, icon: <HosGlyph size={21} /> },
    used: { label: text.freight.tabs.used, icon: <UsedTruckGlyph size={21} /> },
  }

  // Shared derived job/route metrics
  const gameTime = telemetry?.gameTime ?? 0
  const cabNow = gameTime + (telemetry?.multiplayerTimeOffset ?? 0) + clockShift
  const cabOffset = cabNow - gameTime
  const navSeconds = telemetry?.navigationTime ?? 0
  const navDistance = telemetry?.navigationDistance ?? 0
  const distUnit = mph ? 'mi' : 'km'

  const displaySourceCity = resolveLocalizedCity(job?.sourceCity, labels, isZh)
  const displaySourceCompany = job?.special ? '' : resolveLocalizedCompany(job?.sourceCompany, isZh)
  const displayDestCity = resolveLocalizedCity(job?.destinationCity, labels, isZh)
  const displayDestCompany = job?.special ? '' : resolveLocalizedCompany(job?.destinationCompany, isZh)

  const nextBreakSubtitle = useMemo(() => {
    if (!telemetry) return '--'
    if (isLiveSession && route && routeStops.length > 0 && telemetry.navigationDistance > 0) {
      const stop = nextStop(
        routeStops,
        route.distances,
        routeNext,
        telemetry.navigationDistance,
        telemetry.navigationTime,
      )
      if (stop) {
        const stopMinutes = Math.ceil(stop.minutes)
        const stopEtaTime = formatDeadline(cabNow + stopMinutes, cabNow, text.days, clockStyle)
        return formatNextBreakLocation(text.freight.waybill.enRoute, stop.distance, stopEtaTime, mph, isZh)
      }
    }
    const targetCity = job?.active && displayDestCity !== '--' ? displayDestCity : text.freight.hos.restAreaFallback
    const defaultMeters = Math.min(67000, telemetry.navigationDistance > 0 ? telemetry.navigationDistance : 67000)
    const approxMinutes = Math.round((defaultMeters / 1000) * 1.2)
    const defaultEta = formatDeadline(cabNow + approxMinutes, cabNow, text.days, clockStyle)
    return formatNextBreakLocation(targetCity, defaultMeters, defaultEta, mph, isZh)
  }, [
    telemetry,
    isLiveSession,
    route,
    routeStops,
    routeNext,
    cabNow,
    text.days,
    text.freight.waybill.enRoute,
    text.freight.hos.restAreaFallback,
    clockStyle,
    mph,
    isZh,
    job?.active,
    displayDestCity,
  ])

  const hos = evaluateHos(telemetry?.nextRestStop, navSeconds, isZh)
  const truckLabel = truck ? `${truck.brand} ${truck.name}`.trim() : ''

  return (
    <section className="app-panel freight-app" aria-label={text.apps.freight}>
      {/* Clean CarPlay Top Segmented Bar */}
      <header className="fr-bar">
        <div className="fr-bar-side">
          {truckLabel && (
            <span className="fr-truck-label" title={truckLabel}>
              {truckLabel}
            </span>
          )}
        </div>

        <nav
          className="fr-tab-bar"
          role="tablist"
          aria-label={text.freight.title}
          style={{ '--active-index': activeTabIndex, '--tab-count': TABS.length } as CSSProperties}
          onKeyDown={handleTabKeyDown}
        >
          <span className="fr-tab-slider" aria-hidden="true" />
          {TABS.map((tab) => {
            const selected = activeTab === tab
            return (
              <button
                key={tab}
                ref={(el) => {
                  tabRefs.current[tab] = el
                }}
                id={tabId(tab)}
                type="button"
                role="tab"
                className="fr-tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(tab)}
              >
                {tabMeta[tab].icon}
                <span>{tabMeta[tab].label}</span>
              </button>
            )
          })}
        </nav>

        <div className="fr-bar-side end">
          {preview && !rawJob?.active && activeTab === 'dispatch' && (
            <button
              type="button"
              className="fr-preview-toggle"
              onClick={() => {
                setPreviewDispatchView((v) => (v === 'waybill' ? 'market' : 'waybill'))
                setActiveTab('dispatch')
              }}
            >
              {previewDispatchView === 'waybill'
                ? text.freight.waybill.previewWaybill
                : text.freight.waybill.previewMarket}
            </button>
          )}
        </div>
      </header>

      {/* Main Content Canvas */}
      <div className="fr-scroll">
        <div
          key={activeTab === 'dispatch' ? (hasActiveJob ? 'waybill' : 'market') : activeTab}
          id={panelId(activeTab)}
          role="tabpanel"
          aria-labelledby={tabId(activeTab)}
          tabIndex={0}
          className="fr-panel"
        >
          {activeTab === 'dispatch' ? (
            hasActiveJob && job && telemetry ? (
              <WaybillView
                job={job}
                telemetry={telemetry}
                mph={mph}
                isZh={isZh}
                distUnit={distUnit}
                gameTime={gameTime}
                cabNow={cabNow}
                cabOffset={cabOffset}
                navSeconds={navSeconds}
                navDistance={navDistance}
                trackedTripProgress={trackedTripProgress}
                displaySourceCity={displaySourceCity}
                displaySourceCompany={displaySourceCompany}
                displayDestCity={displayDestCity}
                displayDestCompany={displayDestCompany}
                hosRestDueText={hos.restDueText}
                hosAdviceStatus={hos.adviceStatus}
                nextBreakSubtitle={nextBreakSubtitle}
                onOpenTab={(tab) => selectTab(tab)}
              />
            ) : !telemetry && !liveJobMarket && !preview ? (
              <div className="fr-empty">
                <div className="fr-empty-icon">
                  <TruckLineGlyph size={40} />
                </div>
                <h1 className="fr-empty-title">{text.freight.waybill.noTelemetryTitle}</h1>
                <p className="fr-empty-desc">{text.freight.waybill.noTelemetryDesc}</p>
              </div>
            ) : (
              <MarketView job={job} telemetry={telemetry} mph={mph} isZh={isZh} preview={preview} labels={labels} />
            )
          ) : activeTab === 'used' ? (
            <UsedTrucksView
              telemetry={telemetry}
              mph={mph}
              isZh={isZh}
              preview={preview}
              focusedOfferId={focusedUsedOfferId}
              onConsumeFocusedOffer={() => setFocusedUsedOfferId(null)}
            />
          ) : !telemetry ? (
            <div className="fr-empty">
              <div className="fr-empty-icon">
                <TruckLineGlyph size={40} />
              </div>
              <h1 className="fr-empty-title">{text.freight.waybill.noTelemetryTitle}</h1>
              <p className="fr-empty-desc">{text.freight.waybill.noTelemetryDesc}</p>
            </div>
          ) : activeTab === 'inspection' ? (
            <InspectionView job={job} telemetry={telemetry} truck={truck} mph={mph} />
          ) : (
            <HosView
              job={job}
              telemetry={telemetry}
              hos={hos}
              gameTime={gameTime}
              cabNow={cabNow}
              cabOffset={cabOffset}
              navSeconds={navSeconds}
              nextBreakSubtitle={nextBreakSubtitle}
            />
          )}
        </div>
      </div>
    </section>
  )
}
