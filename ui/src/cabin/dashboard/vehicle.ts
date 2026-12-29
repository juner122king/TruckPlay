import { useShallow } from 'zustand/react/shallow'
import type { Telemetry } from '../../shared/host'
import { useLive } from '../state/store'
import type { Strings } from '../state/strings'
import { useText } from '../state/text'

export type VehicleSeverity = 'ok' | 'warning' | 'danger'

export interface VehicleSummary {
  /** Fuel level 0..100 (`null` if tank capacity unknown). */
  fuelPercent: number | null
  /** Formatted remaining range (`"420 km"` / `"260 mi"`). */
  fuelRangeText: string
  fuelSeverity: VehicleSeverity
  /** Formatted remaining driving time before rest (`"5h 20m"` / `"Rest now"` / `"Off"`). */
  hosText: string
  hosSeverity: VehicleSeverity
  /** Highest component wear across engine, transmission, cabin, chassis, wheels (0..100). */
  wearPercent: number
  wearSeverity: VehicleSeverity
  /** Overall badge severity across all vehicle telemetry. */
  severity: VehicleSeverity
  /** Primary alert label (`null` when everything is nominal). */
  warningLabel: string | null
  /** True when an urgent warning warrants elevating the Vehicle widget into view. */
  urgent: boolean
  /** Most relevant Freight tab to deep-link into when tapped. */
  preferredTab: 'inspection' | 'hos'
}

const KM_PER_MILE = 1.609344

function formatRange(km: number, mph: boolean): string {
  const safeKm = Math.max(0, Number.isFinite(km) ? km : 0)
  if (mph) return `${Math.round(safeKm / KM_PER_MILE)} mi`
  return `${Math.round(safeKm)} km`
}

function formatHosDuration(minutes: number, text: Strings): string {
  const clamped = Math.max(0, Math.round(minutes))
  const hours = Math.floor(clamped / 60)
  const mins = clamped % 60
  if (hours > 0) {
    return text.hours(hours, String(mins).padStart(2, '0'))
  }
  return text.minutes(Math.max(1, mins))
}

/**
 * Pure vehicle vitals & alert summary for the Dashboard Vehicle Status card.
 * Designed to take quantized telemetry fields so 20 Hz updates don't cause redundant renders.
 */
export function vehicleSummary(
  telemetry: Pick<
    Telemetry,
    | 'fuel'
    | 'fuelCapacity'
    | 'fuelRange'
    | 'fuelWarning'
    | 'adblueWarning'
    | 'nextRestStop'
    | 'wearEngine'
    | 'wearTransmission'
    | 'wearCabin'
    | 'wearChassis'
    | 'wearWheels'
    | 'brakeAirPressureWarning'
    | 'brakeAirPressureEmergency'
    | 'oilPressureWarning'
    | 'waterTemperatureWarning'
    | 'batteryVoltageWarning'
  >,
  mph: boolean,
  text: Strings,
): VehicleSummary {
  const w = text.dashboard.vehicle.warnings
  const cap = telemetry.fuelCapacity ?? 0
  const fuelPercent = cap > 0 ? Math.max(0, Math.min(100, Math.round((telemetry.fuel / cap) * 100))) : null
  const fuelRangeKm = Math.max(0, telemetry.fuelRange ?? 0)
  const fuelRangeText = formatRange(fuelRangeKm, mph)

  const fuelDanger =
    Boolean(telemetry.fuelWarning) ||
    (fuelPercent !== null && fuelPercent <= 8) ||
    (cap > 0 && fuelRangeKm > 0 && fuelRangeKm < 80)
  const fuelWarn =
    !fuelDanger && ((fuelPercent !== null && fuelPercent <= 18) || (cap > 0 && fuelRangeKm > 0 && fuelRangeKm < 160))
  const fuelSeverity: VehicleSeverity = fuelDanger ? 'danger' : fuelWarn ? 'warning' : 'ok'

  // Fatigue: ETS2/ATS reports nextRestStop in minutes (undefined or <= -1e6 when unavailable; <= 0 when overdue).
  const restRaw = telemetry.nextRestStop
  let hosText = text.dashboard.vehicle.hosDisabled
  let hosSeverity: VehicleSeverity = 'ok'
  if (typeof restRaw === 'number' && Number.isFinite(restRaw) && restRaw > -10_000 && restRaw < 10_000) {
    if (restRaw <= 0) {
      hosText = text.dashboard.vehicle.restDue
      hosSeverity = 'danger'
    } else if (restRaw <= 30) {
      hosText = formatHosDuration(restRaw, text)
      hosSeverity = 'danger'
    } else if (restRaw <= 90) {
      hosText = formatHosDuration(restRaw, text)
      hosSeverity = 'warning'
    } else {
      hosText = formatHosDuration(restRaw, text)
      hosSeverity = 'ok'
    }
  }

  const maxWear = Math.max(
    telemetry.wearEngine ?? 0,
    telemetry.wearTransmission ?? 0,
    telemetry.wearCabin ?? 0,
    telemetry.wearChassis ?? 0,
    telemetry.wearWheels ?? 0,
  )
  const wearPercent = Math.max(0, Math.min(100, Math.round(maxWear * 100)))
  const wearSeverity: VehicleSeverity = wearPercent >= 35 ? 'danger' : wearPercent >= 18 ? 'warning' : 'ok'

  // Prioritize the highest-severity system alert.
  let warningLabel: string | null = null
  let severity: VehicleSeverity = 'ok'
  let urgent = false
  let nonHosUrgent = false

  if (telemetry.brakeAirPressureEmergency) {
    warningLabel = w.airEmergency
    severity = 'danger'
    urgent = true
    nonHosUrgent = true
  } else if (telemetry.waterTemperatureWarning) {
    warningLabel = w.waterTemp
    severity = 'danger'
    urgent = true
    nonHosUrgent = true
  } else if (telemetry.oilPressureWarning) {
    warningLabel = w.oilPressure
    severity = 'danger'
    urgent = true
    nonHosUrgent = true
  } else if (telemetry.brakeAirPressureWarning) {
    warningLabel = w.airLow
    severity = 'warning'
    urgent = true
    nonHosUrgent = true
  } else if (telemetry.batteryVoltageWarning) {
    warningLabel = w.battery
    severity = 'warning'
    urgent = true
    nonHosUrgent = true
  } else if (fuelDanger) {
    warningLabel = w.fuelLow
    severity = 'danger'
    urgent = true
    nonHosUrgent = true
  } else if (hosSeverity === 'danger') {
    warningLabel = w.fatigue
    severity = 'danger'
    urgent = true
  } else if (wearSeverity === 'danger') {
    warningLabel = w.damageHigh
    severity = 'danger'
    urgent = true
    nonHosUrgent = true
  } else if (telemetry.adblueWarning) {
    warningLabel = w.adblueLow
    severity = 'warning'
    urgent = true
    nonHosUrgent = true
  } else if (fuelWarn) {
    warningLabel = w.fuelLow
    severity = 'warning'
  } else if (hosSeverity === 'warning') {
    warningLabel = w.fatigue
    severity = 'warning'
  } else if (wearSeverity === 'warning') {
    warningLabel = w.damageHigh
    severity = 'warning'
  }

  const preferredTab: 'inspection' | 'hos' = !nonHosUrgent && hosSeverity !== 'ok' ? 'hos' : 'inspection'

  return {
    fuelPercent,
    fuelRangeText,
    fuelSeverity,
    hosText,
    hosSeverity,
    wearPercent,
    wearSeverity,
    severity,
    warningLabel,
    urgent,
    preferredTab,
  }
}

/** Quantized live telemetry subscription (~1 Hz effective re-renders) for the Vehicle Status widget. */
export function useVehicleSummary(): VehicleSummary | null {
  const text = useText()
  const quantized = useLive(
    useShallow((state) => {
      const t = state.telemetry
      if (!t) return null
      return {
        mph: state.mph,
        fuel: Math.round(t.fuel),
        fuelCapacity: Math.round(t.fuelCapacity ?? 0),
        fuelRange: Math.round((t.fuelRange ?? 0) / 5) * 5,
        fuelWarning: Boolean(t.fuelWarning),
        adblueWarning: Boolean(t.adblueWarning),
        nextRestStop: t.nextRestStop !== undefined ? Math.round(t.nextRestStop) : undefined,
        wearEngine: Math.round((t.wearEngine ?? 0) * 100) / 100,
        wearTransmission: Math.round((t.wearTransmission ?? 0) * 100) / 100,
        wearCabin: Math.round((t.wearCabin ?? 0) * 100) / 100,
        wearChassis: Math.round((t.wearChassis ?? 0) * 100) / 100,
        wearWheels: Math.round((t.wearWheels ?? 0) * 100) / 100,
        brakeAirPressureWarning: Boolean(t.brakeAirPressureWarning),
        brakeAirPressureEmergency: Boolean(t.brakeAirPressureEmergency),
        oilPressureWarning: Boolean(t.oilPressureWarning),
        waterTemperatureWarning: Boolean(t.waterTemperatureWarning),
        batteryVoltageWarning: Boolean(t.batteryVoltageWarning),
      }
    }),
  )
  if (!quantized) return null
  return vehicleSummary(quantized, quantized.mph, text)
}

/** Lightweight boolean check for whether the Vehicle widget currently has an urgent warning. */
export function useVehicleUrgent(): boolean {
  return useLive((state) => {
    const t = state.telemetry
    if (!t) return false
    if (
      t.brakeAirPressureEmergency ||
      t.brakeAirPressureWarning ||
      t.oilPressureWarning ||
      t.waterTemperatureWarning ||
      t.batteryVoltageWarning ||
      t.fuelWarning ||
      t.adblueWarning
    ) {
      return true
    }
    const cap = t.fuelCapacity ?? 0
    if (cap > 0 && ((t.fuel / cap) * 100 <= 8 || (t.fuelRange > 0 && t.fuelRange < 80))) {
      return true
    }
    if (
      typeof t.nextRestStop === 'number' &&
      Number.isFinite(t.nextRestStop) &&
      t.nextRestStop > -10_000 &&
      t.nextRestStop <= 30
    ) {
      return true
    }
    const maxWear = Math.max(
      t.wearEngine ?? 0,
      t.wearTransmission ?? 0,
      t.wearCabin ?? 0,
      t.wearChassis ?? 0,
      t.wearWheels ?? 0,
    )
    return maxWear >= 0.35
  })
}
