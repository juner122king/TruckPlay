import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CLUSTER_SETTINGS, type Telemetry } from '../../../shared/host'
import { useCabin, useLive } from '../../state/store'
import { quantizeRemainingDistance, quantizeRemainingTime, startClusterBridgeSync } from './useClusterBridgeSync'

function makeTelemetry(overrides: Partial<Telemetry> = {}): Telemetry {
  return {
    speed: 22,
    engineRpm: 1300,
    rpmLimit: 2500,
    gear: 10,
    gearDisplayed: 10,
    fuel: 400,
    fuelCapacity: 800,
    fuelRange: 900,
    fuelAvgConsumption: 0.32,
    adblue: 60,
    adblueCapacity: 100,
    oilPressure: 55,
    oilTemperature: 90,
    waterTemperature: 85,
    batteryVoltage: 24.4,
    brakeAirPressure: 120,
    brakeTemperature: 40,
    odometer: 12345,
    speedLimit: 22.22,
    cruiseControlSpeed: 0,
    retarderLevel: 0,
    navigationDistance: 0,
    navigationTime: 0,
    gameTime: 1000,
    multiplayerTimeOffset: 0,
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    pitch: 0,
    roll: 0,
    electricEnabled: true,
    engineEnabled: true,
    paused: false,
    parkingBrake: false,
    motorBrake: false,
    blinkerLeft: false,
    blinkerRight: false,
    hazardLights: false,
    lowBeam: false,
    highBeam: false,
    parkingLights: false,
    beaconLights: false,
    wipers: false,
    brakeAirPressureWarning: false,
    brakeAirPressureEmergency: false,
    fuelWarning: false,
    adblueWarning: false,
    oilPressureWarning: false,
    waterTemperatureWarning: false,
    batteryVoltageWarning: false,
    differentialLock: false,
    liftAxle: false,
    trailerLiftAxle: false,
    wearEngine: 0,
    wearTransmission: 0,
    wearCabin: 0,
    wearChassis: 0,
    wearWheels: 0,
    cargoDamage: 0,
    ...overrides,
  } as Telemetry
}

describe('quantization helpers', () => {
  it('quantizes remaining distance by 10m (<1km), 100m (1-10km), and 1km (>=10km)', () => {
    expect(quantizeRemainingDistance(0)).toBe(0)
    expect(quantizeRemainingDistance(423)).toBe(420)
    expect(quantizeRemainingDistance(426)).toBe(430)
    expect(quantizeRemainingDistance(3540)).toBe(3500)
    expect(quantizeRemainingDistance(3560)).toBe(3600)
    expect(quantizeRemainingDistance(15420)).toBe(15000)
    expect(quantizeRemainingDistance(15600)).toBe(16000)
  })

  it('quantizes remaining time to 30s buckets', () => {
    expect(quantizeRemainingTime(0)).toBe(0)
    expect(quantizeRemainingTime(44)).toBe(30)
    expect(quantizeRemainingTime(46)).toBe(60)
    expect(quantizeRemainingTime(312)).toBe(300)
  })
})

describe('startClusterBridgeSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: false } })
    useLive.setState({ telemetry: null, route: null, routeNext: 0 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('attaches zero telemetry/media posts while digital cluster is disabled', () => {
    const posted: unknown[] = []
    const stop = startClusterBridgeSync({
      inHost: () => true,
      post: (msg) => posted.push(msg),
    })

    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 2500, navigationTime: 180 }) })
    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 2450, navigationTime: 175 }) })
    vi.advanceTimersByTime(1000)

    expect(posted).toHaveLength(0)
    stop()
  })

  it('activates on enable, quantizes & throttles clusterNav, and detaches cleanly on disable', () => {
    let clock = 0
    const posted: Array<{ type: string; data?: unknown }> = []
    const stop = startClusterBridgeSync({
      inHost: () => true,
      post: (msg) => posted.push(msg as { type: string; data?: unknown }),
      now: () => clock,
    })

    // Enable cluster -> sends initial media + nav snapshots.
    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 15_410, navigationTime: 912 }) })
    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: true } })

    const initialNavs = posted.filter((m) => m.type === 'clusterNav')
    expect(initialNavs).toHaveLength(1)
    expect(initialNavs[0].data).toMatchObject({
      active: true,
      remainingDistance: 15_000,
      remainingTime: 900,
    })

    // Sub-bucket jitter within 15km bucket and 900s bucket produces ZERO extra clusterNav posts.
    clock += 300
    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 15_320, navigationTime: 905 }) })
    vi.advanceTimersByTime(300)
    expect(posted.filter((m) => m.type === 'clusterNav')).toHaveLength(1)

    // Rapid bucket changes within 250ms throttle window coalesce into a single trailing post.
    clock += 50
    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 950, navigationTime: 120 }) })
    clock += 50
    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 920, navigationTime: 90 }) })
    // Not posted yet while inside 250ms window after first post (Wait: clock was 300+50=350 >= 250 -> first fires immediately, second coalesces)
    expect(posted.filter((m) => m.type === 'clusterNav')).toHaveLength(2)
    clock += 250
    vi.advanceTimersByTime(250)
    const navsAfterCoalesce = posted.filter((m) => m.type === 'clusterNav')
    expect(navsAfterCoalesce).toHaveLength(3)
    expect(navsAfterCoalesce[2].data).toMatchObject({ remainingDistance: 920, remainingTime: 90 })

    // Disable cluster -> detaches listeners so further telemetry produces zero posts.
    const countBeforeDisable = posted.length
    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: false } })
    clock += 1000
    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 500, navigationTime: 60 }) })
    vi.advanceTimersByTime(1000)
    expect(posted.length).toBe(countBeforeDisable)

    stop()
  })
})
