import { describe, expect, it } from 'vitest'
import { stringsFor } from '../state/strings'
import { vehicleSummary } from './vehicle'

const en = stringsFor('en_us')
const zh = stringsFor('zh_cn')

const nominal = {
  fuel: 420,
  fuelCapacity: 600,
  fuelRange: 980,
  fuelWarning: false,
  adblueWarning: false,
  nextRestStop: 320,
  wearEngine: 0.04,
  wearTransmission: 0.02,
  wearCabin: 0.01,
  wearChassis: 0.05,
  wearWheels: 0.08,
  brakeAirPressureWarning: false,
  brakeAirPressureEmergency: false,
  oilPressureWarning: false,
  waterTemperatureWarning: false,
  batteryVoltageWarning: false,
}

describe('vehicleSummary', () => {
  it('computes nominal vitals cleanly in metric and imperial units', () => {
    const metric = vehicleSummary(nominal, false, en)
    expect(metric).toMatchObject({
      fuelPercent: 70,
      fuelRangeText: '980 km',
      fuelSeverity: 'ok',
      hosText: '5:20 hrs',
      hosSeverity: 'ok',
      wearPercent: 8,
      wearSeverity: 'ok',
      severity: 'ok',
      warningLabel: null,
      urgent: false,
      preferredTab: 'inspection',
    })

    const imperial = vehicleSummary(nominal, true, en)
    expect(imperial.fuelRangeText).toBe('609 mi')
  })

  it('prioritizes critical system alerts and sets urgent flag', () => {
    const airEmerg = vehicleSummary({ ...nominal, brakeAirPressureEmergency: true, fuelWarning: true }, false, zh)
    expect(airEmerg.severity).toBe('danger')
    expect(airEmerg.urgent).toBe(true)
    expect(airEmerg.warningLabel).toBe(zh.dashboard.vehicle.warnings.airEmergency)
    expect(airEmerg.preferredTab).toBe('inspection')
  })

  it('flags imminent or overdue HOS fatigue as urgent and deep-links to the HOS tab', () => {
    const due = vehicleSummary({ ...nominal, nextRestStop: 0 }, false, en)
    expect(due.hosText).toBe(en.dashboard.vehicle.restDue)
    expect(due.hosSeverity).toBe('danger')
    expect(due.urgent).toBe(true)
    expect(due.warningLabel).toBe(en.dashboard.vehicle.warnings.fatigue)
    expect(due.preferredTab).toBe('hos')
  })

  it('handles disabled fatigue and missing fuel capacity gracefully', () => {
    const disabled = vehicleSummary({ ...nominal, fuelCapacity: 0, nextRestStop: undefined }, false, en)
    expect(disabled.fuelPercent).toBeNull()
    expect(disabled.hosText).toBe(en.dashboard.vehicle.hosDisabled)
    expect(disabled.hosSeverity).toBe('ok')
    expect(disabled.urgent).toBe(false)
  })

  it('flags severe wear >= 35% as urgent', () => {
    const worn = vehicleSummary({ ...nominal, wearWheels: 0.38 }, false, en)
    expect(worn.wearPercent).toBe(38)
    expect(worn.wearSeverity).toBe('danger')
    expect(worn.urgent).toBe(true)
    expect(worn.warningLabel).toBe(en.dashboard.vehicle.warnings.damageHigh)
  })
})
