import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CLUSTER_SETTINGS, type EngineProfile, GAMEPLAY_EVENT_TOLLGATE_PAID } from '../../shared/host'
import {
  CLUSTER_THEME_PRESETS,
  findMatchingThemePreset,
  migrateClusterDesign,
  normalizeEnabledDesigns,
  reorderEnabledDesigns,
  resolveBrandAccentColor,
  toggleEnabledDesign,
} from '../clusterMeta'
import { computeSweptRatio } from '../hooks/useClusterStartupSweep'
import {
  EMPTY_TELEMETRY,
  applyClusterHostMessage,
  assistLiveRef,
  buildDevIdleState,
  computeMediaPosition,
  computeRoadGradePct,
  computeRpmScale,
  computeShiftHint,
  createDemoState,
  formatArrivalClock,
  formatClock,
  formatFuelConsumption,
  formatFuelVolume,
  formatGearLabel,
  formatPressure,
  formatRoadGrade,
  formatTemperature,
  isOverspeed,
  nextEnabledDesign,
  resetClusterStore,
  resolveBottomBarTones,
  resolveGlobalClusterAlert,
  setAssistVisualAlert,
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

  it('converts metric and imperial pressure, temperature, fuel, and arrival clock accurately', () => {
    expect(formatPressure(128, false)).toEqual({ value: '8.8', unit: 'bar' })
    expect(formatPressure(128, true)).toEqual({ value: '128', unit: 'psi' })

    expect(formatTemperature(86, false)).toEqual({ value: 86, unit: '°C' })
    expect(formatTemperature(86, true)).toEqual({ value: 187, unit: '°F' })

    expect(formatFuelConsumption(31, false)).toEqual({ value: '31.0', unit: 'L/100km' })
    expect(formatFuelConsumption(31, true)).toEqual({ value: '7.6', unit: 'MPG' })

    expect(formatFuelVolume(57.4, false)).toEqual({ value: '57.4', unit: 'L' })
    expect(formatFuelVolume(57.4, true)).toEqual({ value: '15.2', unit: 'gal' })

    expect(formatArrivalClock(18 * 60 + 42, 0, 6180)).toBe('20:25')
    expect(formatArrivalClock(18 * 60 + 42, 0, 0)).toBeNull()
  })

  it('resolves tiered pure-visual global alerts (L3 critical > L2 warn/camera > L1 info)', () => {
    const base = createDemoState({ language: 'zh_cn' })
    expect(resolveGlobalClusterAlert(base)).toBeNull()

    const withReverse = { ...base, telemetry: { ...base.telemetry, gear: -1 } }
    expect(resolveGlobalClusterAlert(withReverse)?.source).toBe('reverse')
    expect(resolveGlobalClusterAlert(withReverse)?.tier).toBe(2)

    const withCameraAndReverse = {
      ...withReverse,
      nav: { ...base.nav!, speedCameraDistance: 320, speedCameraLimit: 22.22 },
    }
    const camAlert = resolveGlobalClusterAlert(withCameraAndReverse)
    expect(camAlert?.source).toBe('speedCamera')
    expect(camAlert?.tier).toBe(2)

    // Routine L1 info (toll) never hides an L2 speed camera warning
    const withInfoAndCamera = {
      ...withCameraAndReverse,
      notifications: [{ id: 9, kind: 'info' as const, title: 'Toll', expiresAt: Date.now() + 5000 }],
    }
    expect(resolveGlobalClusterAlert(withInfoAndCamera)?.source).toBe('speedCamera')

    // L2 danger/warn gameplay notice (fine/cargo damage) outranks camera when notifications enabled
    const withFineAndCamera = {
      ...withCameraAndReverse,
      notifications: [{ id: 10, kind: 'danger' as const, title: 'Fine', expiresAt: Date.now() + 5000 }],
    }
    expect(resolveGlobalClusterAlert(withFineAndCamera)?.source).toBe('gameplay')
    expect(
      resolveGlobalClusterAlert({ ...withFineAndCamera, settings: { ...base.settings, showNotifications: false } })
        ?.source,
    ).toBe('speedCamera')

    // L3 critical emergency air brake pressure or severe brake overheat outranks everything with red edge glow
    const withAirEmergency = {
      ...withFineAndCamera,
      telemetry: { ...withFineAndCamera.telemetry, brakeAirPressureEmergency: true },
    }
    const criticalAlert = resolveGlobalClusterAlert(withAirEmergency)
    expect(criticalAlert?.source).toBe('airEmergency')
    expect(criticalAlert?.tier).toBe(3)
    expect(criticalAlert?.edgeGlow).toBe('red')
  })

  it('computes startup gauge sweep easing from 0 -> peak 1 -> live target ratio', () => {
    expect(computeSweptRatio(0, 0.4)).toBeCloseTo(0, 4)
    expect(computeSweptRatio(0.45, 0.4)).toBeCloseTo(1, 4)
    expect(computeSweptRatio(1, 0.4)).toBeCloseTo(0.4, 4)
    expect(computeSweptRatio(0.7, 0.25)).toBeGreaterThan(0.25)
    expect(computeSweptRatio(0.7, 0.25)).toBeLessThan(1)
  })

  it('matches theme presets and manages enabledDesigns cycle order with min-1 guard', () => {
    const glacier = CLUSTER_THEME_PRESETS[1]
    expect(
      findMatchingThemePreset({
        gaugeStyle: glacier.gaugeStyle,
        accentColor: glacier.accentColor.toLowerCase(),
        background: glacier.background,
      })?.id,
    ).toBe('glacier')
    expect(
      findMatchingThemePreset({
        gaugeStyle: glacier.gaugeStyle,
        accentColor: '#FF375F',
        background: glacier.background,
      }),
    ).toBeNull()

    expect(normalizeEnabledDesigns(['map', 'dials', 'map'])).toEqual(['map', 'dials'])
    expect(normalizeEnabledDesigns(['mapDials', 'service', 'trip', 'job', 'music'])).toEqual(['dials', 'info'])
    expect(normalizeEnabledDesigns([])).toHaveLength(5)
    expect(migrateClusterDesign('mapDials')).toBe('dials')
    expect(migrateClusterDesign('service')).toBe('info')
    expect(
      resolveBrandAccentColor({ brandId: 'daf', brand: 'DAF', id: 'vehicle.daf.2021', name: 'XG+' }, '#38BDF8'),
    ).toBe('#F59E0B')

    expect(reorderEnabledDesigns(['dials', 'map', 'assist'], 'assist', 0)).toEqual(['assist', 'dials', 'map'])
    expect(toggleEnabledDesign(['dials', 'map'], 'map', 1)).toEqual(['dials'])
    expect(toggleEnabledDesign(['dials'], 'dials', 1)).toEqual(['dials'])
    expect(toggleEnabledDesign(['dials'], 'assist', 1)).toEqual(['dials', 'assist'])
  })

  it('detects overspeed using metric (+5 km/h) and imperial (+3 mph) thresholds', () => {
    // 60 km/h limit (16.67 m/s): 65 km/h is tolerated, 66 km/h triggers overspeed
    expect(isOverspeed(65 / 3.6, 16.67, false)).toBe(false)
    expect(isOverspeed(66 / 3.6, 16.67, false)).toBe(true)
    expect(isOverspeed(85 / 3.6, 0, false)).toBe(false)

    // 50 mph limit (22.35 m/s): 53 mph is tolerated, 54 mph triggers overspeed
    expect(isOverspeed(53 / 2.236936, 50 / 2.236936, true)).toBe(false)
    expect(isOverspeed(54 / 2.236936, 50 / 2.236936, true)).toBe(true)
  })

  it('derives dynamic RPM eco-band and redline from EngineProfile with staleness guard and fallback', () => {
    const dafEngine: EngineProfile = {
      vehicleId: 'vehicle.daf.2021',
      dataPath: '/def/vehicle/truck/daf.2021/engine/mx13_390.sii',
      torque: 2550,
      rpmIdle: 550,
      rpmLimit: 2100,
      ecoRpm: [875, 1300],
      redlineRpm: 1800,
      rpmRangeLowGear: [700, 1400],
      rpmRangeHighGear: [900, 1300],
      rpmRangePower: [1400, 1800],
      source: 'torqueCurve',
    }
    const dafScale = computeRpmScale({ ...EMPTY_TELEMETRY, rpmLimit: 2100 }, dafEngine, 'vehicle.daf.2021')
    expect(dafScale.fromEngineConfig).toBe(true)
    expect(dafScale.maxRpm).toBe(2500)
    expect(dafScale.majorTicks).toBe(5)
    expect(dafScale.ecoBand[0]).toBeCloseTo(875 / 2500, 4)
    expect(dafScale.ecoBand[1]).toBeCloseTo(1300 / 2500, 4)
    expect(dafScale.redlineStart).toBeCloseTo(1800 / 2500, 4)

    // Staleness guard: mismatched vehicleId or mismatched telemetry.rpmLimit falls back cleanly
    const wrongTruck = computeRpmScale({ ...EMPTY_TELEMETRY, rpmLimit: 2100 }, dafEngine, 'vehicle.scania.s_2016')
    expect(wrongTruck.fromEngineConfig).toBe(false)

    const swappedEngine = computeRpmScale({ ...EMPTY_TELEMETRY, rpmLimit: 2500 }, dafEngine, 'vehicle.daf.2021')
    expect(swappedEngine.fromEngineConfig).toBe(false)
    expect(swappedEngine.ecoRpm).toEqual([1050, 1550])
    expect(swappedEngine.redlineRpm).toBe(2125)

    // High-revving car mod uses 1000 RPM tick step so ticks stay uncluttered
    const carEngine: EngineProfile = {
      vehicleId: 'vehicle.car.mod',
      dataPath: '/def/vehicle/truck/car.mod/engine/v8.sii',
      torque: 650,
      rpmIdle: 750,
      rpmLimit: 6500,
      ecoRpm: [2800, 4825],
      redlineRpm: 5525,
      source: 'torqueCurve',
    }
    const carScale = computeRpmScale({ ...EMPTY_TELEMETRY, rpmLimit: 6500 }, carEngine, 'vehicle.car.mod')
    expect(carScale.fromEngineConfig).toBe(true)
    expect(carScale.tickStep).toBe(1000)
    expect(carScale.maxRpm).toBe(7000)
    expect(carScale.majorTicks).toBe(7)
    expect(carScale.ecoBand[0]).toBeCloseTo(2800 / 7000, 4)
    expect(carScale.ecoBand[1]).toBeCloseTo(4825 / 7000, 4)
  })

  it('aligns shift hints with fitted EngineProfile shift ranges and resets engine on truck switch', () => {
    const dafEngine: EngineProfile = {
      vehicleId: 'vehicle.daf.2021',
      dataPath: '/def/vehicle/truck/daf.2021/engine/mx13_390.sii',
      rpmIdle: 550,
      rpmLimit: 2100,
      ecoRpm: [875, 1300],
      redlineRpm: 1800,
      rpmRangeLowGear: [700, 1400],
      rpmRangeHighGear: [900, 1300],
      rpmRangePower: [1400, 1800],
      source: 'torqueCurve',
    }
    // Upshift near DAF's 1800 RPM redline (1710 RPM)
    expect(
      computeShiftHint(
        { ...EMPTY_TELEMETRY, engineEnabled: true, gear: 10, forwardGears: 12, rpmLimit: 2100, engineRpm: 1750 },
        dafEngine,
        'vehicle.daf.2021',
      ),
    ).toBe('up')
    // Downshift below high-gear range lower bound (~810 RPM)
    expect(
      computeShiftHint(
        {
          ...EMPTY_TELEMETRY,
          engineEnabled: true,
          gear: 10,
          forwardGears: 12,
          rpmLimit: 2100,
          engineRpm: 780,
          speed: 12,
        },
        dafEngine,
        'vehicle.daf.2021',
      ),
    ).toBe('down')

    resetClusterStore()
    applyClusterHostMessage({ type: 'truckEngine', data: dafEngine })
    expect(useClusterStore.getState().engine).toEqual(dafEngine)

    // Switching to another truck clears the prior truck's engine profile
    applyClusterHostMessage({
      type: 'truck',
      data: { brandId: 'scania', brand: 'Scania', id: 'vehicle.scania.s_2016', name: 'S 770' },
    })
    expect(useClusterStore.getState().engine).toBeNull()
  })

  it('resolves multi-tier bottom bar status tones across normal, cool, warn, and danger states', () => {
    // Normal operating cruise
    expect(resolveBottomBarTones(EMPTY_TELEMETRY, 69, 74, 128, 86)).toEqual({
      fuel: 'good',
      adblue: 'cool',
      air: 'good',
      water: 'good',
    })
    // Cold engine + amber warnings
    expect(resolveBottomBarTones({ ...EMPTY_TELEMETRY, fuelWarning: true }, 18, 16, 75, 52)).toEqual({
      fuel: 'warn',
      adblue: 'warn',
      air: 'warn',
      water: 'cool',
    })
    // Critical levels and game warning flags
    expect(
      resolveBottomBarTones(
        { ...EMPTY_TELEMETRY, brakeAirPressureWarning: true, waterTemperatureWarning: true },
        8,
        7,
        92,
        95,
      ),
    ).toEqual({
      fuel: 'danger',
      adblue: 'danger',
      air: 'danger',
      water: 'danger',
    })
    // Coolant amber threshold before red overheat
    expect(resolveBottomBarTones(EMPTY_TELEMETRY, 50, 50, 120, 101)).toEqual({
      fuel: 'good',
      adblue: 'cool',
      air: 'good',
      water: 'warn',
    })
  })

  it('tracks Trip A & Trip B independently, handles clusterTripReset, and computes grade & cargo-damage alerts', () => {
    const t0 = 1_700_000_000_000
    applyClusterHostMessage(
      {
        type: 'job',
        data: {
          active: true,
          cargoLoaded: true,
          special: false,
          cargo: 'Glass',
          cargoMass: 12_000,
          sourceCity: 'Berlin',
          sourceCompany: 'A',
          destinationCity: 'Prague',
          destinationCompany: 'B',
          deliveryTime: 2000,
          plannedDistanceKm: 350,
          income: 12000,
        },
      },
      t0,
    )
    applyClusterHostMessage(
      {
        type: 'telemetry',
        data: {
          ...EMPTY_TELEMETRY,
          electricEnabled: true,
          engineEnabled: true,
          speed: 20,
          pitch: 0.008,
          odometer: 1000,
          fuel: 500,
          cargoDamage: 0.01,
        },
      },
      t0 + 100,
    )
    applyClusterHostMessage(
      {
        type: 'telemetry',
        data: {
          ...EMPTY_TELEMETRY,
          electricEnabled: true,
          engineEnabled: true,
          speed: 20,
          pitch: 0.008,
          odometer: 1002.5,
          fuel: 499.2,
          cargoDamage: 0.04,
        },
      },
      t0 + 1100,
    )

    const s1 = useClusterStore.getState()
    expect(s1.trip.distanceKm).toBeCloseTo(2.5, 2)
    expect(s1.tripB.distanceKm).toBeCloseTo(2.5, 2)
    expect(s1.notifications.some((n) => n.title.includes('+3%'))).toBe(true)
    expect(computeRoadGradePct(0.01)).toBeGreaterThan(5)
    expect(formatRoadGrade(0.4)).toBeNull()
    expect(formatRoadGrade(-3.2)).toEqual({ dir: 'down', label: '-3.2%' })

    // Reset Trip A only -> Trip B stays intact
    applyClusterHostMessage({ type: 'clusterTripReset', target: 'a' }, t0 + 1200)
    expect(useClusterStore.getState().trip.distanceKm).toBe(0)
    expect(useClusterStore.getState().tripB.distanceKm).toBeCloseTo(2.5, 2)

    // setAssistVisualAlert deduplicates identical alerts
    setAssistVisualAlert({ source: 'fcw', tier: 3, titleZh: '注意追尾', titleEn: 'BRAKE!' })
    const ref1 = useClusterStore.getState().assistAlert
    setAssistVisualAlert({ source: 'fcw', tier: 3, titleZh: '注意追尾', titleEn: 'BRAKE!' })
    expect(useClusterStore.getState().assistAlert).toBe(ref1)
    setAssistVisualAlert(null)
    expect(useClusterStore.getState().assistAlert).toBeNull()
  })
})
