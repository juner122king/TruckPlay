import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CLUSTER_SETTINGS, GAMEPLAY_EVENT_TOLLGATE_PAID } from '../../shared/host'
import {
  EMPTY_TELEMETRY,
  applyClusterHostMessage,
  assistLiveRef,
  buildDevIdleState,
  computeMediaPosition,
  computeShiftHint,
  createDemoState,
  formatClock,
  formatGearLabel,
  nextEnabledDesign,
  resetClusterStore,
  showCheckEngineWarning,
  showOilPressureWarning,
  stepDemoState,
  useClusterStore,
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
    expect(formatGearLabel({ ...EMPTY_TELEMETRY, displayedGear: 11, shifterType: 0 })).toEqual({
      mode: 'D',
      number: '11',
    })
    expect(formatGearLabel({ ...EMPTY_TELEMETRY, displayedGear: 7, shifterType: 2 })).toEqual({
      mode: 'M',
      number: '7',
    })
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
    expect(
      computeShiftHint({
        ...EMPTY_TELEMETRY,
        engineEnabled: true,
        gear: 8,
        forwardGears: 12,
        rpmLimit: 2400,
        engineRpm: 2050,
      }),
    ).toBe('up')
    expect(
      computeShiftHint({
        ...EMPTY_TELEMETRY,
        engineEnabled: true,
        gear: 8,
        forwardGears: 12,
        rpmLimit: 2400,
        engineRpm: 720,
        speed: 12,
      }),
    ).toBe('down')
    expect(
      computeShiftHint({
        ...EMPTY_TELEMETRY,
        engineEnabled: true,
        gear: 12,
        forwardGears: 12,
        rpmLimit: 2400,
        engineRpm: 2100,
      }),
    ).toBeNull()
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
    expect(Math.abs(dev.telemetry.steering ?? 0)).toBeGreaterThan(0.1)
    expect(Math.abs(stepped.telemetry.steering ?? 0)).toBeGreaterThan(0.05)
    expect(Math.abs(stepped.telemetry.pitch)).toBeGreaterThan(0.001)
  })
})

describe('clusterStore Zustand slices and assistLiveRef isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetClusterStore()
  })

  afterEach(() => {
    resetClusterStore()
    vi.useRealTimers()
  })

  it('routes high-frequency traffic, nearby, and semaphores into assistLiveRef with zero store notifications', () => {
    const subscriber = vi.fn()
    const unsub = useClusterStore.subscribe(subscriber)

    const initialVersion = assistLiveRef.version
    applyClusterHostMessage({
      type: 'traffic',
      vehicles: [
        {
          id: 7,
          x: 10,
          y: 0,
          z: -20,
          heading: 0,
          speed: 22,
          accel: 0,
          width: 2,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 8,
        },
      ],
    })
    applyClusterHostMessage({
      type: 'nearby',
      server: 1,
      local: 1,
      players: [[42, 12, -30, 0.25]],
    })
    applyClusterHostMessage({
      type: 'semaphores',
      data: [{ x: 0, y: 0, z: -40, heading: 0, state: 1, countdown: 12, duration: 30 }],
    })

    unsub()

    expect(subscriber).not.toHaveBeenCalled()
    expect(assistLiveRef.version).toBe(initialVersion + 3)
    expect(assistLiveRef.traffic).toHaveLength(1)
    expect(assistLiveRef.traffic[0].id).toBe(7)
    expect(assistLiveRef.nearbyPlayers).toEqual([{ id: 42, x: 12, z: -30, heading: 0.25 }])
    expect(assistLiveRef.semaphores).toHaveLength(1)
    expect(assistLiveRef.semaphores[0].state).toBe(1)
  })

  it('updates slices selectively without mutating nowMs or reallocating non-expired notifications on telemetry ticks', () => {
    const startNow = useClusterStore.getState().nowMs

    applyClusterHostMessage(
      {
        type: 'gameplayEvent',
        data: {
          kind: GAMEPLAY_EVENT_TOLLGATE_PAID,
          gameTime: 720,
          amount: 55,
          earnedXp: 0,
          deliveryTime: 0,
          distanceKm: 0,
          cargoDamage: 0,
          flags: 0,
          code: '',
          source: '',
          target: '',
        },
      },
      10_000,
    )

    const notifRefBefore = useClusterStore.getState().notifications
    const tripRefBefore = useClusterStore.getState().trip
    expect(notifRefBefore).toHaveLength(1)

    // Paused stationary telemetry tick before notification expiry
    applyClusterHostMessage(
      {
        type: 'telemetry',
        data: { ...EMPTY_TELEMETRY, paused: true, speed: 0 },
      },
      12_000,
    )

    const afterPaused = useClusterStore.getState()
    expect(afterPaused.nowMs).toBe(startNow)
    expect(afterPaused.notifications).toBe(notifRefBefore)
    expect(afterPaused.trip).toBe(tripRefBefore)

    // Tick after notification expiry actually filters and removes it
    applyClusterHostMessage(
      {
        type: 'telemetry',
        data: { ...EMPTY_TELEMETRY, paused: true, speed: 0 },
      },
      16_000,
    )
    expect(useClusterStore.getState().notifications).toHaveLength(0)

    // Settings slice updates lite flag & language without touching telemetry
    const telRef = useClusterStore.getState().telemetry
    applyClusterHostMessage({
      type: 'settings',
      truckStrip: 'auto',
      language: 'en_us',
      lite: true,
    })
    expect(useClusterStore.getState().language).toBe('en_us')
    expect(useClusterStore.getState().lite).toBe(true)
    expect(useClusterStore.getState().telemetry).toBe(telRef)
  })

  it('drives startupActive, startupFading, and oilGraceElapsed via one-shot timers instead of 20Hz nowMs polling', () => {
    applyClusterHostMessage(
      {
        type: 'telemetry',
        data: { ...EMPTY_TELEMETRY, electricEnabled: true, engineEnabled: true, oilPressureWarning: true },
      },
      1_000,
    )

    expect(useClusterStore.getState().startupActive).toBe(true)
    expect(useClusterStore.getState().startupFading).toBe(false)
    expect(useClusterStore.getState().oilGraceElapsed).toBe(false)

    vi.advanceTimersByTime(2200)
    expect(useClusterStore.getState().startupActive).toBe(true)
    expect(useClusterStore.getState().startupFading).toBe(true)
    expect(useClusterStore.getState().oilGraceElapsed).toBe(false)

    vi.advanceTimersByTime(600)
    expect(useClusterStore.getState().startupActive).toBe(false)
    expect(useClusterStore.getState().startupFading).toBe(false)
    expect(useClusterStore.getState().oilGraceElapsed).toBe(false)

    vi.advanceTimersByTime(1200)
    expect(useClusterStore.getState().oilGraceElapsed).toBe(true)

    // Turning off electrics & engine resets timers and flags immediately
    applyClusterHostMessage(
      {
        type: 'telemetry',
        data: { ...EMPTY_TELEMETRY, electricEnabled: false, engineEnabled: false },
      },
      6_000,
    )
    expect(useClusterStore.getState().startupActive).toBe(false)
    expect(useClusterStore.getState().oilGraceElapsed).toBe(false)
  })

  it('computes live media position accurately across playing, paused, loading, speed rates, live streams, and clamping', () => {
    const base = {
      playing: true,
      loading: false,
      live: false,
      rate: 1,
      title: 'Highway Star',
      artist: 'Deep Purple',
      artwork: null,
      source: 'Apple Music',
      position: 30,
      duration: 120,
      updatedAt: 10_000,
    }
    expect(computeMediaPosition(base, 15_500)).toBeCloseTo(35.5, 4)
    expect(computeMediaPosition({ ...base, rate: 1.5 }, 20_000)).toBeCloseTo(45, 4)
    expect(computeMediaPosition({ ...base, playing: false }, 25_000)).toBe(30)
    expect(computeMediaPosition({ ...base, loading: true }, 25_000)).toBe(30)
    expect(computeMediaPosition({ ...base, live: true }, 25_000)).toBe(0)
    // Clamps to duration and never moves backwards on slight clock skew.
    expect(computeMediaPosition(base, 500_000)).toBe(120)
    expect(computeMediaPosition(base, 8_000)).toBe(30)
    expect(computeMediaPosition(null, 20_000)).toBe(0)
  })

  it('never overwrites real clusterMedia progress during dev stepDemoState and wraps only demo media at end', () => {
    applyClusterHostMessage({ type: 'clusterDev', enabled: true })
    expect(useClusterStore.getState().mediaIsDemo).toBe(true)

    // Real paused track arrives from cabin while !gameRunning
    const realMedia = {
      playing: false,
      loading: false,
      live: false,
      rate: 1,
      title: 'Real Song',
      artist: 'Real Artist',
      artwork: null,
      source: 'QQ Music',
      position: 64.5,
      duration: 210,
      updatedAt: 50_000,
    }
    applyClusterHostMessage({ type: 'clusterMedia', data: realMedia })
    const withReal = useClusterStore.getState()
    expect(withReal.mediaIsDemo).toBe(false)
    expect(withReal.media).toEqual(realMedia)

    // Stepping demo simulation does NOT mutate real media position.
    const steppedReal = stepDemoState(withReal, 2.0, 90_000)
    expect(steppedReal.media).toBe(withReal.media)
    expect(steppedReal.media?.position).toBe(64.5)

    // Clearing real media while in devPreview falls back to demo media, which only wraps once reaching duration.
    applyClusterHostMessage({ type: 'clusterMedia', data: null })
    const withDemo = useClusterStore.getState()
    expect(withDemo.mediaIsDemo).toBe(true)
    const demoStart = withDemo.media!
    const midStep = stepDemoState(withDemo, 2.0, (demoStart.updatedAt ?? 0) + 10_000)
    expect(midStep.media).toBe(demoStart)
    const wrappedStep = stepDemoState(withDemo, 3.0, (demoStart.updatedAt ?? 0) + demoStart.duration * 1000)
    expect(wrappedStep.media?.position).toBe(0)
    expect(wrappedStep.media?.updatedAt).toBe((demoStart.updatedAt ?? 0) + demoStart.duration * 1000)
  })

  it('tracks explicit game kind from game messages without being overwritten by truck heuristics', () => {
    applyClusterHostMessage({ type: 'game', running: true, game: 'ats' })
    expect(useClusterStore.getState().gameKind).toBe('ats')
    expect(useClusterStore.getState().isAts).toBe(true)

    // Driving an EU mod truck in ATS keeps isAts true.
    applyClusterHostMessage({
      type: 'truck',
      data: { brandId: 'scania', brand: 'Scania', id: 'vehicle.scania.s_2016', name: 'S' },
    })
    expect(useClusterStore.getState().isAts).toBe(true)

    // Switching to ETS2 updates isAts to false even with a US mod truck.
    applyClusterHostMessage({ type: 'game', running: true, game: 'ets2' })
    expect(useClusterStore.getState().gameKind).toBe('ets2')
    expect(useClusterStore.getState().isAts).toBe(false)
    applyClusterHostMessage({
      type: 'truck',
      data: { brandId: 'kenworth', brand: 'Kenworth', id: 'vehicle.kenworth.t680', name: 'T680' },
    })
    expect(useClusterStore.getState().isAts).toBe(false)

    // Closing the game clears gameKind.
    applyClusterHostMessage({ type: 'game', running: false, game: null })
    expect(useClusterStore.getState().gameKind).toBeNull()
  })
})
