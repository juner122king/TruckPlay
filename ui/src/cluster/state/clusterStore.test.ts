import { describe, expect, it } from 'vitest'
import { DEFAULT_CLUSTER_SETTINGS } from '../../shared/host'
import {
  EMPTY_TELEMETRY,
  buildDevIdleState,
  computeShiftHint,
  createDemoState,
  formatClock,
  formatGearLabel,
  nextEnabledDesign,
  showCheckEngineWarning,
  showOilPressureWarning,
  stepDemoState,
} from './clusterStore'

describe('clusterStore helpers', () => {
  it('cycles only through enabled designs and wraps around', () => {
    const cfg = {
      ...DEFAULT_CLUSTER_SETTINGS,
      activeDesign: 'map' as const,
      enabledDesigns: ['dials' as const, 'map' as const, 'assist' as const],
    }
    expect(nextEnabledDesign(cfg)).toBe('assist')
    expect(nextEnabledDesign({ ...cfg, activeDesign: 'assist' })).toBe('dials')
  })

  it('formats automatic and manual gears cleanly', () => {
    expect(formatGearLabel({ ...EMPTY_TELEMETRY, displayedGear: 0 })).toEqual({ mode: 'N', number: '' })
    expect(formatGearLabel({ ...EMPTY_TELEMETRY, displayedGear: -2 })).toEqual({ mode: 'R', number: '2' })
    expect(formatGearLabel({ ...EMPTY_TELEMETRY, displayedGear: 11, shifterType: 0 })).toEqual({ mode: 'D', number: '11' })
    expect(formatGearLabel({ ...EMPTY_TELEMETRY, displayedGear: 7, shifterType: 2 })).toEqual({ mode: 'M', number: '7' })
  })

  it('suppresses oil pressure warning during first 4 seconds after engine start', () => {
    const t = { ...EMPTY_TELEMETRY, electricEnabled: true, engineEnabled: true, oilPressureWarning: true }
    expect(showOilPressureWarning(t, 10_000, 12_500)).toBe(false)
    expect(showOilPressureWarning(t, 10_000, 14_100)).toBe(true)
  })

  it('activates check engine lamp at >= 10% wear', () => {
    expect(showCheckEngineWarning({ ...EMPTY_TELEMETRY, wearEngine: 0.08 })).toBe(false)
    expect(showCheckEngineWarning({ ...EMPTY_TELEMETRY, wearTransmission: 0.12 })).toBe(true)
  })

  it('computes shift hints near redline and lugging rpm', () => {
    expect(computeShiftHint({ ...EMPTY_TELEMETRY, engineEnabled: true, gear: 8, forwardGears: 12, rpmLimit: 2400, engineRpm: 2050 })).toBe('up')
    expect(computeShiftHint({ ...EMPTY_TELEMETRY, engineEnabled: true, gear: 8, forwardGears: 12, rpmLimit: 2400, engineRpm: 720, speed: 12 })).toBe('down')
    expect(computeShiftHint({ ...EMPTY_TELEMETRY, engineEnabled: true, gear: 12, forwardGears: 12, rpmLimit: 2400, engineRpm: 2100 })).toBeNull()
  })

  it('formats 24h game clock with multiplayer offset', () => {
    expect(formatClock(1430, 20)).toBe('00:10')
    expect(formatClock(8 * 60 + 5, 0)).toBe('08:05')
  })

  it('builds dev idle preview state preserving host settings and advances highway demo', () => {
    const idle = {
      ...createDemoState(),
      connected: true,
      gameRunning: false,
      telemetry: { ...EMPTY_TELEMETRY },
      settings: { ...DEFAULT_CLUSTER_SETTINGS, activeDesign: 'assist' as const, accentColor: '#22C55E' },
      language: 'en_us',
      mph: true,
      media: null,
      nav: null,
    }
    const dev = buildDevIdleState(idle)
    expect(dev.devPreview).toBe(true)
    expect(dev.gameRunning).toBe(false)
    expect(dev.settings.activeDesign).toBe('assist')
    expect(dev.settings.accentColor).toBe('#22C55E')
    expect(dev.language).toBe('en_us')
    expect(dev.mph).toBe(true)
    expect(dev.telemetry.electricEnabled).toBe(true)
    expect(dev.media).not.toBeNull()
    expect(dev.nav).not.toBeNull()

    const stepped = stepDemoState(dev, 1.5, 123_456)
    expect(stepped.nowMs).toBe(123_456)
    expect(stepped.telemetry.z).toBeLessThan(dev.telemetry.z)
    expect(stepped.telemetry.speed).toBeGreaterThan(20)
  })
})
