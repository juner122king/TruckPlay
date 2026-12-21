import { create } from 'zustand'
import {
  CLUSTER_DESIGNS,
  DEFAULT_CLUSTER_SETTINGS,
  GAMEPLAY_EVENT_FERRY_USED,
  GAMEPLAY_EVENT_FINED,
  GAMEPLAY_EVENT_JOB_DELIVERED,
  GAMEPLAY_EVENT_TOLLGATE_PAID,
  GAMEPLAY_EVENT_TRAIN_USED,
  TRAFFIC_KIND_CAR,
  TRAFFIC_KIND_TRUCK,
  TRAFFIC_KIND_VAN,
  type ClusterDesign,
  type ClusterMediaSnapshot,
  type ClusterNavSnapshot,
  type ClusterProfile,
  type ClusterSettings,
  type EngineProfile,
  type GameplayEvent,
  type GameWeather,
  type HostMessage,
  type JobInfo,
  type SemaphoreInfo,
  type Telemetry,
  type TrafficVehicle,
  type TruckInfo,
  computeClusterMediaPosition,
  isInHost,
  postToHost,
  subscribeHostMessages,
} from '../../shared/host'
import { migrateClusterDesign, normalizeEnabledDesigns } from '../clusterMeta'

export { computeClusterMediaPosition as computeMediaPosition }

export interface ClusterNotificationItem {
  id: number
  kind: 'info' | 'warn' | 'danger' | 'success'
  title: string
  subtitle?: string
  expiresAt: number
}

export interface TripStats {
  distanceKm: number
  fuelUsedL: number
  elapsedSeconds: number
  maxSpeedKmh: number
}

export interface NearbyPlayerPoint {
  id: number
  x: number
  z: number
  heading: number
}

export interface AssistLiveData {
  traffic: TrafficVehicle[]
  nearbyPlayers: NearbyPlayerPoint[]
  semaphores: SemaphoreInfo[]
  version: number
}

/**
 * High-frequency assist arrays (30Hz traffic, 30Hz nearby players, 20Hz semaphores).
 * Mutated in-place outside Zustand so `AssistCanvas` rAF reads them with zero React re-renders.
 */
export const assistLiveRef: AssistLiveData = {
  traffic: [],
  nearbyPlayers: [],
  semaphores: [],
  version: 0,
}

export interface AssistVisualAlert {
  source: 'fcw' | 'blindSpotBlinker' | 'ldw' | 'redLight'
  tier: 2 | 3
  side?: 'left' | 'right' | null
  titleZh: string
  titleEn: string
  subtitleZh?: string
  subtitleEn?: string
}

export interface ClusterState {
  connected: boolean
  devPreview?: boolean
  lite?: boolean
  gameRunning: boolean
  gameKind?: 'ets2' | 'ats' | null
  isAts: boolean
  mph: boolean
  language: string
  telemetry: Telemetry
  truck: TruckInfo | null
  engine: EngineProfile | null
  job: JobInfo | null
  weather: GameWeather | null
  semaphores: SemaphoreInfo[]
  nearbyPlayers: NearbyPlayerPoint[]
  traffic: TrafficVehicle[]
  routeId: number | null
  routeNodes: [number, number, number, number, number, number][] | null
  routePaths: ReadonlyMap<number, [number, number][]>
  routeShifts: ReadonlyMap<number, number>
  routeNext: number
  mapFolder: string | null
  mapBuilt: number | null
  settings: ClusterSettings
  profile: ClusterProfile
  media: ClusterMediaSnapshot | null
  mediaIsDemo?: boolean
  nav: ClusterNavSnapshot | null
  notifications: ClusterNotificationItem[]
  /** Trip A (current session / manually resettable, persisted across restarts). */
  trip: TripStats
  /** Trip B (long-haul cumulative / manually resettable, persisted across restarts). */
  tripB: TripStats
  /** Smoothed road slope percentage derived from `telemetry.pitch` (positive = uphill). */
  roadGradePct: number
  /** Rolling-window instantaneous fuel consumption (L/100km when moving, null when idling or EV). */
  instantFuelL100: number | null
  /** Rolling-window instantaneous fuel flow (L/h when engine running & near-stationary, null otherwise). */
  instantFuelLh: number | null
  /** Debounced optical night color-temperature state (hysteresis prevents tunnel flicker). */
  nightMode: boolean
  /** Active high-priority visual ADAS alert fed from AssistCanvas only when severity changes. */
  assistAlert: AssistVisualAlert | null
  engineStartedAt: number
  electricsTurnedOnAt: number
  startupActive?: boolean
  startupFading?: boolean
  oilGraceElapsed?: boolean
  nowMs: number
}

export const DEFAULT_CLUSTER_PROFILE: ClusterProfile = {
  slot: null,
  vehicleId: '',
  aspect: 1600 / 600,
  width: 1600,
  height: 600,
  pageCount: 4,
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
  physicalBlinkers: false,
  electric: false,
}

export const EMPTY_TELEMETRY: Telemetry = {
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  speed: 0,
  engineRpm: 0,
  gear: 0,
  displayedGear: 0,
  cruiseControlSpeed: 0,
  fuel: 0,
  fuelRange: 0,
  navigationDistance: 0,
  navigationTime: 0,
  navigationSpeedLimit: 0,
  gameTime: 720,
  multiplayerTimeOffset: 0,
  localScale: 19,
  dashboardBacklight: 0.75,
  electricEnabled: false,
  engineEnabled: false,
  parkingBrake: false,
  lowBeam: false,
  highBeam: false,
  leftBlinker: false,
  rightBlinker: false,
  paused: false,
}

const STARTUP_DURATION_MS = 2800
const STARTUP_FADE_MS = STARTUP_DURATION_MS - 600
const OIL_GRACE_MS = 4000
const NIGHT_HYSTERESIS_MS = 1500
const TRIP_STORAGE_KEY = 'westplay.cluster.trips.v1'
const TRIP_PERSIST_INTERVAL_MS = 5000
const DEMO_STEER_CURV_GAIN = 0.025
const DEMO_TWO_PI = Math.PI * 2

export const EMPTY_TRIP_STATS: TripStats = { distanceKm: 0, fuelUsedL: 0, elapsedSeconds: 0, maxSpeedKmh: 0 }

function loadPersistedTrips(): { trip: TripStats; tripB: TripStats } {
  try {
    if (typeof localStorage === 'undefined') {
      return { trip: { ...EMPTY_TRIP_STATS }, tripB: { ...EMPTY_TRIP_STATS } }
    }
    const raw = localStorage.getItem(TRIP_STORAGE_KEY)
    if (!raw) return { trip: { ...EMPTY_TRIP_STATS }, tripB: { ...EMPTY_TRIP_STATS } }
    const parsed = JSON.parse(raw) as { a?: Partial<TripStats>; b?: Partial<TripStats> }
    const sanitize = (t?: Partial<TripStats>): TripStats => ({
      distanceKm:
        typeof t?.distanceKm === 'number' && Number.isFinite(t.distanceKm) && t.distanceKm >= 0 ? t.distanceKm : 0,
      fuelUsedL: typeof t?.fuelUsedL === 'number' && Number.isFinite(t.fuelUsedL) && t.fuelUsedL >= 0 ? t.fuelUsedL : 0,
      elapsedSeconds:
        typeof t?.elapsedSeconds === 'number' && Number.isFinite(t.elapsedSeconds) && t.elapsedSeconds >= 0
          ? t.elapsedSeconds
          : 0,
      maxSpeedKmh:
        typeof t?.maxSpeedKmh === 'number' && Number.isFinite(t.maxSpeedKmh) && t.maxSpeedKmh >= 0 ? t.maxSpeedKmh : 0,
    })
    return { trip: sanitize(parsed.a), tripB: sanitize(parsed.b) }
  } catch {
    return { trip: { ...EMPTY_TRIP_STATS }, tripB: { ...EMPTY_TRIP_STATS } }
  }
}

function savePersistedTrips(trip: TripStats, tripB: TripStats): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(TRIP_STORAGE_KEY, JSON.stringify({ a: trip, b: tripB }))
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function demoPoseOnArc(
  px: number,
  pz: number,
  headingTurns: number,
  s: number,
  laneOffset: number,
  steering: number,
  oncoming = false,
): { x: number; z: number; heading: number } {
  const kappa = -steering * DEMO_STEER_CURV_GAIN
  let right = laneOffset
  let forward = s
  let relYaw = 0
  if (Math.abs(kappa) >= 1e-5) {
    const r = 1 / kappa
    const theta = kappa * s
    const cosT = Math.cos(theta)
    const sinT = Math.sin(theta)
    right = r * (1 - cosT) + cosT * laneOffset
    forward = r * sinT - sinT * laneOffset
    relYaw = -theta
  }
  const rad = headingTurns * DEMO_TWO_PI
  const fx = -Math.sin(rad)
  const fz = -Math.cos(rad)
  const rx = Math.cos(rad)
  const rz = -Math.sin(rad)
  const heading = (((headingTurns + relYaw / DEMO_TWO_PI + (oncoming ? 0.5 : 0)) % 1) + 1) % 1
  return {
    x: px + right * rx + forward * fx,
    z: pz + right * rz + forward * fz,
    heading,
  }
}

export function createDemoState(overrides?: Partial<ClusterState>): ClusterState {
  const now = Date.now()
  const px = 1200
  const pz = -3400
  const heading = 0.02
  const steering = -0.18
  const lead = demoPoseOnArc(px, pz, heading, 38, 0, steering)
  const leftTruck = demoPoseOnArc(px, pz, heading, 56, -3.7, steering)
  const rightCar = demoPoseOnArc(px, pz, heading, 16, 3.7, steering)
  const oncoming = demoPoseOnArc(px, pz, heading, 86, -7.4, steering, true)
  return {
    connected: false,
    lite: false,
    gameRunning: true,
    gameKind: null,
    isAts: false,
    mph: false,
    language: 'zh_cn',
    telemetry: {
      ...EMPTY_TELEMETRY,
      x: px,
      y: 12,
      z: pz,
      heading,
      pitch: 0.003,
      steering,
      speed: 23.6, // 85 km/h
      engineRpm: 1320,
      gear: 12,
      displayedGear: 12,
      cruiseControlSpeed: 23.61,
      fuel: 685,
      fuelCapacity: 1000,
      fuelRange: 1940,
      fuelAvgConsumption: 0.31,
      adblue: 74,
      adblueCapacity: 100,
      oilPressure: 58,
      oilTemperature: 92,
      waterTemperature: 86,
      batteryVoltage: 27.8,
      brakeAirPressure: 128,
      brakeTemperature: 42,
      odometer: 148920,
      rpmLimit: 2500,
      forwardGears: 12,
      shifterType: 0,
      retarderLevel: 0,
      retarderSteps: 5,
      motorBrake: false,
      motorBrakeLevel: 0,
      motorBrakeSteps: 3,
      effectiveThrottle: 0.42,
      effectiveBrake: 0,
      navigationDistance: 142_000,
      navigationTime: 6180,
      navigationSpeedLimit: 25.0,
      gameTime: 18 * 60 + 42,
      electricEnabled: true,
      engineEnabled: true,
      lowBeam: true,
      nextRestStop: 390,
      wearEngine: 0.03,
      wearTransmission: 0.02,
      wearCabin: 0.01,
      wearChassis: 0.04,
      wearWheels: 0.08,
      wearTrailerChassis: 0.02,
      wearTrailerWheels: 0.05,
      wearTrailerBody: 0.01,
      cargoDamage: 0.0,
      trailerConnected: true,
      trailerX: 1200.4,
      trailerZ: -3388,
      trailerHeading: 0.018,
      trailerLength: 13.6,
    },
    truck: {
      brandId: 'scania',
      brand: 'Scania',
      id: 'vehicle.scania.s_2016',
      name: 'S 770 V8',
    },
    engine: {
      vehicleId: 'vehicle.scania.s_2016',
      dataPath: '/def/vehicle/truck/scania.s_2016/engine/dc16_770.sii',
      torque: 3700,
      rpmIdle: 550,
      rpmLimit: 2500,
      ecoRpm: [950, 1500],
      redlineRpm: 2050,
      rpmRangeLowGear: [700, 1500],
      rpmRangeHighGear: [1000, 1500],
      rpmRangePower: [1550, 1950],
      source: 'torqueCurve',
    },
    job: {
      active: true,
      cargoLoaded: true,
      special: false,
      cargo: 'Medical Vaccines',
      cargoMass: 18_400,
      sourceCity: 'Hamburg',
      sourceCompany: 'EuroGoodies',
      destinationCity: 'Munich',
      destinationCompany: 'Tradeaux',
      deliveryTime: 24 * 60 + 30,
      plannedDistanceKm: 782,
      income: 28_450,
    },
    weather: { now: 'clear', coming: 'clear', wetness: 0 },
    semaphores: [],
    nearbyPlayers: [],
    traffic: [
      {
        id: 101,
        x: lead.x,
        y: 12,
        z: lead.z,
        heading: lead.heading,
        speed: 22.8,
        accel: 0,
        width: 2.0,
        height: 1.55,
        length: 4.6,
        kind: TRAFFIC_KIND_CAR,
        flags: 0,
      },
      {
        id: 102,
        x: leftTruck.x,
        y: 12,
        z: leftTruck.z,
        heading: leftTruck.heading,
        speed: 25.2,
        accel: 0.2,
        width: 2.55,
        height: 3.9,
        length: 6.8,
        kind: TRAFFIC_KIND_TRUCK,
        flags: 0,
      },
      {
        id: 103,
        x: rightCar.x,
        y: 12,
        z: rightCar.z,
        heading: rightCar.heading,
        speed: 24.4,
        accel: 0,
        width: 1.9,
        height: 1.5,
        length: 4.4,
        kind: TRAFFIC_KIND_CAR,
        flags: 0,
      },
      {
        id: 104,
        x: oncoming.x,
        y: 12,
        z: oncoming.z,
        heading: oncoming.heading,
        speed: 21.0,
        accel: 0,
        width: 2.1,
        height: 2.3,
        length: 5.4,
        kind: TRAFFIC_KIND_VAN,
        flags: 0,
      },
    ],
    routeId: null,
    routeNodes: null,
    routePaths: new Map(),
    routeShifts: new Map(),
    routeNext: 0,
    mapFolder: null,
    mapBuilt: null,
    settings: { ...DEFAULT_CLUSTER_SETTINGS },
    profile: { ...DEFAULT_CLUSTER_PROFILE, vehicleId: 'vehicle.scania.s_2016' },
    media: {
      playing: true,
      title: 'Midnight Highway (Extended)',
      artist: 'Nordic Synthwave',
      artwork: null,
      source: 'Apple Music',
      position: 112,
      duration: 248,
      updatedAt: now,
      rate: 1,
      loading: false,
      live: false,
    },
    mediaIsDemo: true,
    nav: {
      active: true,
      turn: 'slight-right',
      angle: 28,
      roundaboutExit: null,
      distanceToTurn: 650,
      roadName: 'A7 · Richtung München',
      remainingDistance: 142_000,
      remainingTime: 6180,
      nextSpeedLimit: 22.22,
      speedCameraDistance: null,
      speedCameraLimit: null,
      lanes: [
        { directions: ['straight'], recommended: false },
        { directions: ['straight'], recommended: true },
        { directions: ['slight-right'], recommended: true },
      ],
    },
    notifications: [],
    trip: { distanceKm: 184.6, fuelUsedL: 57.4, elapsedSeconds: 8340, maxSpeedKmh: 90 },
    tripB: { distanceKm: 2418.2, fuelUsedL: 749.6, elapsedSeconds: 106_200, maxSpeedKmh: 92 },
    roadGradePct: 1.9,
    instantFuelL100: 29.4,
    instantFuelLh: null,
    nightMode: true,
    assistAlert: null,
    engineStartedAt: now - 60_000,
    electricsTurnedOnAt: now - 60_000,
    startupActive: false,
    startupFading: false,
    oilGraceElapsed: true,
    nowMs: now,
    ...overrides,
  }
}

export function nextEnabledDesign(settings: ClusterSettings): ClusterDesign {
  const list = settings.enabledDesigns.length > 0 ? settings.enabledDesigns : CLUSTER_DESIGNS
  const idx = list.indexOf(settings.activeDesign)
  return idx >= 0 ? list[(idx + 1) % list.length] : list[0]
}

export function speedValue(speedMs: number, mph: boolean): number {
  const abs = Math.abs(speedMs || 0)
  return Math.round(abs * (mph ? 2.236936 : 3.6))
}

export function speedUnit(mph: boolean): string {
  return mph ? 'MPH' : 'KM/H'
}

export function isOverspeed(speedMs: number, limitMs: number, mph: boolean): boolean {
  if (!limitMs || limitMs <= 0) return false
  const limit = Math.round(limitMs * (mph ? 2.236936 : 3.6))
  const current = Math.round(Math.abs(speedMs || 0) * (mph ? 2.236936 : 3.6))
  return current > limit + (mph ? 3 : 5)
}

export function formatGearLabel(telemetry: Telemetry): { mode: string; number: string } {
  const g = telemetry.displayedGear ?? telemetry.gear ?? 0
  if (g === 0) return { mode: 'N', number: '' }
  if (g < 0) return { mode: 'R', number: Math.abs(g) > 1 ? String(Math.abs(g)) : '' }
  const isManual = (telemetry.shifterType ?? 0) > 0
  return { mode: isManual ? 'M' : 'D', number: String(g) }
}

export interface RpmScale {
  rpmLimit: number
  maxRpm: number
  majorTicks: number
  tickStep: number
  ecoRpm: [number, number]
  /** Normalized `[start, end]` (0..1) relative to `maxRpm`. */
  ecoBand: [number, number]
  redlineRpm: number
  /** Normalized redline start (0..1) relative to `maxRpm`. */
  redlineStart: number
  fromEngineConfig: boolean
}

function isEngineFreshFor(
  engine: EngineProfile | null | undefined,
  telemetry: Telemetry,
  truckId?: string | null,
): engine is EngineProfile {
  if (!engine) return false
  if (truckId && engine.vehicleId && engine.vehicleId !== truckId) return false
  if (telemetry.rpmLimit && telemetry.rpmLimit > 800 && Math.abs(engine.rpmLimit - telemetry.rpmLimit) > 50) {
    return false
  }
  return engine.rpmLimit > 800 && engine.ecoRpm[1] > engine.ecoRpm[0]
}

/**
 * Computes tachometer ceiling, tick divisions, optimal RPM eco-band, and redline threshold from the fitted
 * `EngineProfile` (parsed from the truck's `.sii` definition), falling back cleanly to `telemetry.rpmLimit`
 * when the truck isn't in `game.sii` yet or `rpmLimit` has changed prior to autosave.
 */
export function computeRpmScale(
  telemetry: Telemetry,
  engine?: EngineProfile | null,
  truckId?: string | null,
): RpmScale {
  const validEngine = isEngineFreshFor(engine, telemetry, truckId) ? engine : null
  const rpmLimit =
    telemetry.rpmLimit && telemetry.rpmLimit > 800 ? telemetry.rpmLimit : validEngine ? validEngine.rpmLimit : 2500
  const tickStep = rpmLimit > 3500 ? 1000 : 500
  const maxRpm = Math.max(tickStep * 5, Math.ceil(rpmLimit / tickStep) * tickStep)
  const majorTicks = Math.max(5, Math.round(maxRpm / tickStep))

  const ecoRpm: [number, number] = validEngine
    ? [validEngine.ecoRpm[0], validEngine.ecoRpm[1]]
    : [Math.round((rpmLimit * 0.42) / 25) * 25, Math.round((rpmLimit * 0.62) / 25) * 25]
  const rawRedline = validEngine ? validEngine.redlineRpm : Math.round((rpmLimit * 0.85) / 25) * 25
  const redlineRpm = Math.max(ecoRpm[1] + 100, Math.min(rpmLimit * 0.95, rawRedline))

  const ecoStart = Math.max(0.05, Math.min(0.85, ecoRpm[0] / maxRpm))
  const ecoEnd = Math.max(ecoStart + 0.04, Math.min(0.92, ecoRpm[1] / maxRpm))
  const redlineStart = Math.max(ecoEnd + 0.04, Math.min(0.96, redlineRpm / maxRpm))

  return {
    rpmLimit,
    maxRpm,
    majorTicks,
    tickStep,
    ecoRpm,
    ecoBand: [ecoStart, ecoEnd],
    redlineRpm,
    redlineStart,
    fromEngineConfig: validEngine !== null,
  }
}

/** Suggests upshift/downshift for manual/sequential gearboxes (or high-load automatic climbing). */
export function computeShiftHint(
  telemetry: Telemetry,
  engine?: EngineProfile | null,
  truckId?: string | null,
): 'up' | 'down' | null {
  if (!telemetry.engineEnabled || telemetry.gear <= 0) return null
  const validEngine = isEngineFreshFor(engine, telemetry, truckId) ? engine : null
  const limit = telemetry.rpmLimit && telemetry.rpmLimit > 800 ? telemetry.rpmLimit : (validEngine?.rpmLimit ?? 2500)
  const maxGear = telemetry.forwardGears && telemetry.forwardGears > 0 ? telemetry.forwardGears : 12

  let upRpm = limit * 0.8
  let downRpm = limit * 0.36
  if (validEngine) {
    const isHighGear = telemetry.gear > Math.ceil(maxGear * 0.4)
    const configuredRange = isHighGear
      ? (validEngine.rpmRangeHighGear ?? validEngine.rpmRangeLowGear)
      : (validEngine.rpmRangeLowGear ?? validEngine.rpmRangeHighGear)
    upRpm = Math.min(limit * 0.92, Math.max(validEngine.ecoRpm[1] + 150, validEngine.redlineRpm * 0.95))
    const rawDown = configuredRange ? configuredRange[0] * 0.9 : Math.min(validEngine.ecoRpm[0] * 0.85, limit * 0.36)
    downRpm = Math.max(validEngine.rpmIdle + 120, Math.min(rawDown, validEngine.ecoRpm[0] - 50))
  }

  if (telemetry.engineRpm >= upRpm && telemetry.gear < maxGear) return 'up'
  if (
    telemetry.engineRpm > 300 &&
    telemetry.engineRpm <= downRpm &&
    telemetry.gear > 1 &&
    Math.abs(telemetry.speed) > 3
  ) {
    return 'down'
  }
  return null
}

/** Returns whether oil-pressure warning should be displayed (suppresses initial 4 s cranking grace period). */
export function showOilPressureWarning(telemetry: Telemetry, engineStartedAt: number, nowMs: number): boolean {
  if (!telemetry.electricEnabled || !telemetry.engineEnabled) return false
  if (!telemetry.oilPressureWarning) return false
  return nowMs - engineStartedAt >= OIL_GRACE_MS
}

/** Returns whether Check Engine lamp should light (max truck wear >= 10%). */
export function showCheckEngineWarning(telemetry: Telemetry): boolean {
  const maxWear = Math.max(
    telemetry.wearEngine ?? 0,
    telemetry.wearTransmission ?? 0,
    telemetry.wearCabin ?? 0,
    telemetry.wearChassis ?? 0,
  )
  return maxWear >= 0.1
}

export type BottomBarTone = 'good' | 'cool' | 'warn' | 'danger'

export interface BottomBarTones {
  fuel: BottomBarTone
  adblue: BottomBarTone
  air: BottomBarTone
  water: BottomBarTone
}

/** Resolves semantic status colors for bottom-bar telemetry indicators. */
export function resolveBottomBarTones(
  telemetry: Telemetry,
  fuelPct: number,
  adbluePct: number,
  airPsi: number,
  waterC: number,
): BottomBarTones {
  const fuel: BottomBarTone = fuelPct < 10 ? 'danger' : telemetry.fuelWarning || fuelPct < 20 ? 'warn' : 'good'
  const adblue: BottomBarTone =
    adbluePct >= 0 && adbluePct < 10
      ? 'danger'
      : telemetry.adblueWarning || (adbluePct >= 0 && adbluePct < 20)
        ? 'warn'
        : 'cool'
  const air: BottomBarTone =
    telemetry.brakeAirPressureEmergency || telemetry.brakeAirPressureWarning || airPsi < 65
      ? 'danger'
      : airPsi < 85
        ? 'warn'
        : 'good'
  const water: BottomBarTone =
    telemetry.waterTemperatureWarning || waterC >= 105
      ? 'danger'
      : waterC >= 98
        ? 'warn'
        : waterC < 65
          ? 'cool'
          : 'good'
  return { fuel, adblue, air, water }
}

export function formatClock(gameMinutes: number, offset = 0): string {
  const total = ((Math.floor(gameMinutes + offset) % 1440) + 1440) % 1440
  const h = Math.floor(total / 60)
  const m = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function formatDistance(metres: number, mph: boolean): string {
  if (mph) {
    const miles = metres / 1609.344
    if (miles >= 10) return `${Math.round(miles)} mi`
    if (miles >= 0.2) return `${miles.toFixed(1)} mi`
    return `${Math.round((metres * 3.28084) / 50) * 50} ft`
  }
  if (metres >= 10_000) return `${Math.round(metres / 1000)} km`
  if (metres >= 1000) return `${(metres / 1000).toFixed(1)} km`
  return `${Math.max(10, Math.round(metres / 10) * 10)} m`
}

export function formatDuration(seconds: number): string {
  const totalMin = Math.max(0, Math.round(seconds / 60))
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h <= 0) return `${m}m`
  return `${h}h ${String(m).padStart(2, '0')}m`
}

export function formatArrivalClock(
  gameTime: number,
  multiplayerTimeOffset: number,
  navigationTimeSec: number,
): string | null {
  if (!Number.isFinite(navigationTimeSec) || navigationTimeSec <= 0) return null
  return formatClock(gameTime + navigationTimeSec / 60, multiplayerTimeOffset)
}

export function formatPressure(psi: number, mph: boolean): { value: string; unit: string } {
  if (mph) {
    return { value: String(Math.round(psi)), unit: 'psi' }
  }
  return { value: (psi * 0.0689476).toFixed(1), unit: 'bar' }
}

export function formatTemperature(celsius: number, mph: boolean): { value: number; unit: string } {
  if (mph) {
    return { value: Math.round((celsius * 9) / 5 + 32), unit: '°F' }
  }
  return { value: Math.round(celsius), unit: '°C' }
}

export function formatFuelConsumption(litersPer100Km: number, mph: boolean): { value: string; unit: string } {
  if (mph) {
    const mpg = litersPer100Km > 0.1 ? 235.214583 / litersPer100Km : 0
    return { value: mpg.toFixed(1), unit: 'MPG' }
  }
  return { value: litersPer100Km.toFixed(1), unit: 'L/100km' }
}

export function formatFuelVolume(liters: number, mph: boolean): { value: string; unit: string } {
  if (mph) {
    return { value: (liters * 0.264172052).toFixed(1), unit: 'gal' }
  }
  return { value: liters.toFixed(1), unit: 'L' }
}

/** Converts SCS `pitch` (turns, nose-up positive) to road grade percentage (`tan(2π·pitch) × 100`), clamped to ±25%. */
export function computeRoadGradePct(pitchTurns: number): number {
  if (!Number.isFinite(pitchTurns)) return 0
  const rad = pitchTurns * DEMO_TWO_PI
  const pct = Math.tan(Math.max(-0.25, Math.min(0.25, rad))) * 100
  return Math.max(-25, Math.min(25, pct))
}

/** Formats road grade percentage for HUD display; returns `null` on nearly flat terrain (`|grade| < 0.8%`). */
export function formatRoadGrade(gradePct: number): { dir: 'up' | 'down'; label: string } | null {
  if (!Number.isFinite(gradePct) || Math.abs(gradePct) < 0.8) return null
  const up = gradePct > 0
  const abs = Math.abs(gradePct).toFixed(1)
  return { dir: up ? 'up' : 'down', label: `${up ? '+' : '-'}${abs}%` }
}

/** Evaluates whether raw telemetry indicates optical night conditions (lowBeam + evening/night hours, or lowBeam alone). */
export function isRawNightCondition(
  settings: Pick<ClusterSettings, 'nightDimming'>,
  telemetry: Pick<Telemetry, 'lowBeam' | 'gameTime' | 'multiplayerTimeOffset'>,
): boolean {
  if (!settings.nightDimming) return false
  if (!telemetry.lowBeam) return false
  const clockMin = ((Math.floor(telemetry.gameTime + telemetry.multiplayerTimeOffset) % 1440) + 1440) % 1440
  const isEveningOrNight = clockMin >= 19 * 60 + 30 || clockMin < 6 * 60
  return isEveningOrNight || telemetry.lowBeam
}

export type GlobalClusterAlert = {
  source:
    | 'airEmergency'
    | 'brakeOverheat'
    | 'engineCritical'
    | 'assist'
    | 'gameplay'
    | 'speedCamera'
    | 'speedDrop'
    | 'fatigue'
    | 'brakeWarm'
    | 'reverse'
  /** Pure-visual severity tier: 3 = Critical (red pill + edge glow), 2 = Warning (amber), 1 = Info/Success. */
  tier: 1 | 2 | 3
  kind: 'info' | 'warn' | 'danger' | 'success'
  edgeGlow?: 'red' | 'amber' | null
  title: string
  subtitle?: string
  key: string
}

/**
 * Resolves the highest-priority global pure-visual alert pill (zero audio chimes):
 * L3 Critical: emergency air brake pressure, severe brake overheat, coolant/oil critical, high-risk ADAS (FCW / blind-spot blinker)
 * L2 Warning: speed camera (< 450m), warn/danger gameplay/cargo-damage events, sharp speed-limit drop, reverse gear, fatigue (< 60m), warm brakes, LDW/red-light
 * L1 Info: routine gameplay notifications (toll, ferry, train, job delivered)
 */
export function resolveGlobalClusterAlert(
  state: Pick<
    ClusterState,
    | 'notifications'
    | 'nav'
    | 'telemetry'
    | 'settings'
    | 'mph'
    | 'language'
    | 'engineStartedAt'
    | 'oilGraceElapsed'
    | 'nowMs'
  > & { assistAlert?: AssistVisualAlert | null },
): GlobalClusterAlert | null {
  const { notifications, nav, telemetry, settings, mph, language, assistAlert } = state
  const zh = isZhLang(language)

  // ── L3 Critical (Red) ───────────────────────────────────────────────────────
  if (telemetry.electricEnabled && telemetry.brakeAirPressureEmergency) {
    return {
      source: 'airEmergency',
      tier: 3,
      kind: 'danger',
      edgeGlow: 'red',
      title: zh ? '制动气压紧急过低' : 'Emergency Low Air Pressure',
      subtitle: zh ? '驻车制动即将锁止，请立即靠边打气' : 'Spring brakes imminent — pull over',
      key: 'air-emergency',
    }
  }

  if (assistAlert && assistAlert.tier === 3) {
    return {
      source: 'assist',
      tier: 3,
      kind: 'danger',
      edgeGlow: 'red',
      title: zh ? assistAlert.titleZh : assistAlert.titleEn,
      subtitle: zh ? assistAlert.subtitleZh : assistAlert.subtitleEn,
      key: `assist-${assistAlert.source}-${assistAlert.side ?? 'c'}`,
    }
  }

  const brakeTemp = telemetry.brakeTemperature ?? 0
  if (telemetry.electricEnabled && brakeTemp >= 380) {
    const fmt = formatTemperature(brakeTemp, mph)
    return {
      source: 'brakeOverheat',
      tier: 3,
      kind: 'danger',
      edgeGlow: 'red',
      title: `${zh ? '制动器严重过热' : 'Brake Overheat'} · ${fmt.value}${fmt.unit}`,
      subtitle: zh ? '请改用缓速器或发动机制动' : 'Use retarder or engine brake',
      key: 'brake-overheat',
    }
  }

  const oilCritical =
    state.oilGraceElapsed !== undefined
      ? Boolean(
          telemetry.electricEnabled && telemetry.engineEnabled && telemetry.oilPressureWarning && state.oilGraceElapsed,
        )
      : showOilPressureWarning(telemetry, state.engineStartedAt ?? 0, state.nowMs ?? Date.now())
  if (telemetry.electricEnabled && (telemetry.waterTemperatureWarning || oilCritical)) {
    return {
      source: 'engineCritical',
      tier: 3,
      kind: 'danger',
      edgeGlow: 'red',
      title: telemetry.waterTemperatureWarning
        ? zh
          ? '冷却液温度过高'
          : 'Coolant Overheat'
        : zh
          ? '机油压力过低'
          : 'Low Oil Pressure',
      subtitle: zh ? '请减速检查车辆状态' : 'Reduce load and check diagnostics',
      key: telemetry.waterTemperatureWarning ? 'water-critical' : 'oil-critical',
    }
  }

  // ── L2 Important Warnings (Amber / Red Camera) ──────────────────────────────
  if (settings.showNotifications && notifications.length > 0) {
    const latest = notifications[notifications.length - 1]
    if (latest.kind === 'danger' || latest.kind === 'warn') {
      return {
        source: 'gameplay',
        tier: 2,
        kind: latest.kind,
        edgeGlow: latest.kind === 'danger' ? 'red' : 'amber',
        title: latest.title,
        subtitle: latest.subtitle,
        key: `gameplay-${latest.id}`,
      }
    }
  }

  if (nav?.speedCameraDistance != null && nav.speedCameraDistance > 0 && nav.speedCameraDistance < 450) {
    return {
      source: 'speedCamera',
      tier: 2,
      kind: 'danger',
      edgeGlow: isOverspeed(telemetry.speed, nav.speedCameraLimit ?? telemetry.navigationSpeedLimit, mph)
        ? 'red'
        : 'amber',
      title: `${zh ? '测速拍照' : 'Speed Camera'} · ${formatDistance(nav.speedCameraDistance, mph)}`,
      subtitle:
        nav.speedCameraLimit && nav.speedCameraLimit > 0
          ? `${zh ? '限速' : 'Limit'} ${speedValue(nav.speedCameraLimit, mph)} ${speedUnit(mph)}`
          : undefined,
      key: 'speed-camera',
    }
  }

  if (assistAlert && assistAlert.tier === 2) {
    return {
      source: 'assist',
      tier: 2,
      kind: 'warn',
      edgeGlow: 'amber',
      title: zh ? assistAlert.titleZh : assistAlert.titleEn,
      subtitle: zh ? assistAlert.subtitleZh : assistAlert.subtitleEn,
      key: `assist-${assistAlert.source}-${assistAlert.side ?? 'c'}`,
    }
  }

  if (
    settings.showSpeedLimit &&
    nav?.nextSpeedLimit != null &&
    nav.nextSpeedLimit > 0 &&
    telemetry.navigationSpeedLimit > 0 &&
    telemetry.navigationSpeedLimit - nav.nextSpeedLimit >= 5.5 &&
    Math.abs(telemetry.speed) > nav.nextSpeedLimit + 2.5
  ) {
    return {
      source: 'speedDrop',
      tier: 2,
      kind: 'warn',
      edgeGlow: null,
      title: `${zh ? '前方限速降至' : 'Speed Limit Drops to'} ${speedValue(nav.nextSpeedLimit, mph)} ${speedUnit(mph)}`,
      subtitle: zh ? '请提前收油减速' : 'Prepare to slow down',
      key: `speed-drop-${Math.round(nav.nextSpeedLimit)}`,
    }
  }

  if (telemetry.gear < 0) {
    return {
      source: 'reverse',
      tier: 2,
      kind: 'warn',
      edgeGlow: null,
      title: zh ? 'R · 倒车中' : 'R · Reverse',
      subtitle: zh ? '注意车尾与盲区' : 'Check mirrors & rear',
      key: 'reverse-gear',
    }
  }

  const restMin = telemetry.nextRestStop ?? 0
  if (telemetry.electricEnabled && telemetry.engineEnabled && restMin > 0 && restMin <= 60) {
    return {
      source: 'fatigue',
      tier: 2,
      kind: 'warn',
      edgeGlow: null,
      title: `${zh ? '疲劳提醒 · 距休息' : 'Rest Required in'} ${formatDuration(restMin * 60)}`,
      subtitle: zh ? '请留意沿途服务区或停车点' : 'Plan a rest stop soon',
      key: 'fatigue-warn',
    }
  }

  if (telemetry.electricEnabled && brakeTemp >= 260) {
    const fmt = formatTemperature(brakeTemp, mph)
    return {
      source: 'brakeWarm',
      tier: 2,
      kind: 'warn',
      edgeGlow: null,
      title: `${zh ? '制动温度偏高' : 'Brakes Warm'} · ${fmt.value}${fmt.unit}`,
      subtitle: zh ? '建议配合缓速器控速' : 'Assist with retarder',
      key: 'brake-warm',
    }
  }

  // ── L1 Routine Info / Success ───────────────────────────────────────────────
  if (settings.showNotifications && notifications.length > 0) {
    const latest = notifications[notifications.length - 1]
    return {
      source: 'gameplay',
      tier: 1,
      kind: latest.kind,
      edgeGlow: null,
      title: latest.title,
      subtitle: latest.subtitle,
      key: `gameplay-${latest.id}`,
    }
  }

  return null
}

export function isZhLang(lang: string): boolean {
  return lang.toLowerCase().startsWith('zh')
}

export function brandTitle(truck: TruckInfo | null): string {
  if (!truck) return 'hello'
  const b = (truck.brand || truck.brandId || '').trim()
  return b.length > 0 ? b : 'hello'
}

export function isAtsBrandOrVehicle(truck: TruckInfo | null, mph: boolean): boolean {
  const id = `${truck?.brandId ?? ''} ${truck?.id ?? ''}`.toLowerCase()
  if (
    id.includes('freightliner') ||
    id.includes('kenworth') ||
    id.includes('peterbilt') ||
    id.includes('westernstar') ||
    id.includes('mack') ||
    id.includes('intnational') ||
    id.includes('international') ||
    id.includes('volvo.vnl')
  ) {
    return true
  }
  return mph && !id.includes('scania') && !id.includes('daf') && !id.includes('man') && !id.includes('mercedes')
}

export function buildGameplayNotification(
  ev: GameplayEvent,
  zh: boolean,
): Omit<ClusterNotificationItem, 'id' | 'expiresAt'> | null {
  switch (ev.kind) {
    case GAMEPLAY_EVENT_FINED:
      return {
        kind: 'danger',
        title: zh ? '交通违章罚款' : 'Traffic Fine',
        subtitle: `${ev.code ? `${ev.code} · ` : ''}-${Math.abs(ev.amount).toLocaleString()}`,
      }
    case GAMEPLAY_EVENT_TOLLGATE_PAID:
      return {
        kind: 'info',
        title: zh ? '高速收费站已扣费' : 'Toll Paid',
        subtitle: `-${Math.abs(ev.amount).toLocaleString()}`,
      }
    case GAMEPLAY_EVENT_FERRY_USED:
      return {
        kind: 'info',
        title: zh ? '轮渡航行' : 'Ferry Crossing',
        subtitle: ev.target ? `${ev.source} → ${ev.target}` : undefined,
      }
    case GAMEPLAY_EVENT_TRAIN_USED:
      return {
        kind: 'info',
        title: zh ? '火车摆渡' : 'Train Crossing',
        subtitle: ev.target ? `${ev.source} → ${ev.target}` : undefined,
      }
    case GAMEPLAY_EVENT_JOB_DELIVERED:
      return {
        kind: 'success',
        title: zh ? '货运任务完成' : 'Delivery Completed',
        subtitle: `+${Math.abs(ev.amount).toLocaleString()} · +${ev.earnedXp} XP`,
      }
    default:
      return null
  }
}

export function buildDevIdleState(prev: ClusterState): ClusterState {
  const demo = createDemoState({
    connected: prev.connected,
    devPreview: true,
    lite: prev.lite,
    gameRunning: false,
    language: prev.language,
    mph: prev.mph,
    settings: prev.settings,
    profile: prev.profile,
    mapFolder: prev.mapFolder,
    mapBuilt: prev.mapBuilt,
  })
  const keepRealMedia = prev.media !== null && !prev.mediaIsDemo
  return {
    ...demo,
    media: keepRealMedia ? prev.media : demo.media,
    mediaIsDemo: !keepRealMedia,
    nav: prev.nav ?? demo.nav,
  }
}

const DEMO_LANES = [0, -3.7, 3.7, -7.4] as const

export function stepDemoState(prev: ClusterState, tSec: number, nowMs: number): ClusterState {
  const speedMs = 22.8 + Math.sin(tSec * 0.35) * 1.4
  const rpm = 1240 + Math.sin(tSec * 0.35) * 140
  const ds = speedMs * 0.05
  const steering = Math.sin(tSec * 0.32) * 0.24
  const pitch = Math.sin(tSec * 0.24) * 0.0045
  const kappa = -steering * DEMO_STEER_CURV_GAIN
  const prevHeading = prev.telemetry.heading
  const midRad = (prevHeading - (kappa * ds * 0.5) / DEMO_TWO_PI) * DEMO_TWO_PI
  const posX = prev.telemetry.x - Math.sin(midRad) * ds
  const posZ = prev.telemetry.z - Math.cos(midRad) * ds
  const heading = (((prevHeading - (kappa * ds) / DEMO_TWO_PI) % 1) + 1) % 1
  // Never mutate real media snapshots from cabin; for synthetic demo media, only loop once the track reaches its end.
  let nextMedia = prev.media
  if (prev.media && prev.mediaIsDemo && prev.media.playing && prev.media.duration > 0) {
    if (computeClusterMediaPosition(prev.media, nowMs) >= prev.media.duration) {
      nextMedia = { ...prev.media, position: 0, updatedAt: nowMs }
    }
  }
  const trailerRad = heading * DEMO_TWO_PI
  return {
    ...prev,
    nowMs,
    telemetry: {
      ...prev.telemetry,
      x: posX,
      z: posZ,
      heading,
      speed: speedMs,
      engineRpm: rpm,
      steering,
      pitch,
      trailerX: posX + Math.sin(trailerRad) * 12,
      trailerZ: posZ + Math.cos(trailerRad) * 12,
      trailerHeading: heading,
      navigationDistance: Math.max(1000, prev.telemetry.navigationDistance - ds),
    },
    traffic: prev.traffic.map((v, idx) => {
      const s =
        idx === 3
          ? 42 + ((tSec * 36) % 108)
          : idx === 0
            ? 36 + Math.sin(tSec * 0.5) * 4
            : idx === 1
              ? 58 + Math.sin(tSec * 0.45 + 1) * 6
              : 18 + Math.sin(tSec * 0.6 + 2) * 5
      const laneOffset = DEMO_LANES[idx] ?? 0
      const pose = demoPoseOnArc(posX, posZ, heading, s, laneOffset, steering, idx === 3)
      return {
        ...v,
        x: pose.x,
        z: pose.z,
        heading: pose.heading,
      }
    }),
    media: nextMedia,
  }
}

function getDevAssistDemoParam(): 'tjunction' | 'crossroad' | 'roundabout' | 'ramp' | null {
  if (typeof window === 'undefined' || isInHost()) return null
  const val = new URLSearchParams(window.location.search).get('assistDemo')
  return val === 'tjunction' || val === 'crossroad' || val === 'roundabout' || val === 'ramp' ? val : null
}

function createDevJunctionDemoOverrides(
  kind: 'tjunction' | 'crossroad' | 'roundabout' | 'ramp',
): Partial<ClusterState> {
  const base = createDemoState({ devPreview: true })
  const px = 1200
  const pz = -3400
  if (kind === 'roundabout') {
    // 2-lane circular roundabout taking the 3rd exit (270 deg CCW around central island)
    const rcx = px - 2.25
    const rcz = pz - 50
    const rLane = 22.0
    const arcPath: [number, number][] = [[px, pz - 20]]
    const steps = 22
    const aStart = Math.PI * 0.5 - 0.12
    const aEnd = -Math.PI + 0.1
    for (let i = 0; i <= steps; i++) {
      const a = aStart + (aEnd - aStart) * (i / steps)
      arcPath.push([rcx + Math.cos(a) * rLane, rcz + Math.sin(a) * rLane])
    }
    arcPath.push([rcx - 140, rcz - 2.25])
    const routeNodes: [number, number, number, number, number, number][] = [
      [px, pz + 35, 0, -1, 12_400, 12],
      [px, pz - 20, 0, -1, 12_345, 12],
      [rcx - 140, rcz - 2.25, -1, 0, 12_150, 12],
    ]
    return {
      settings: { ...base.settings, activeDesign: 'assist' },
      telemetry: {
        ...base.telemetry,
        x: px,
        y: 12,
        z: pz,
        heading: 0,
        pitch: 0,
        steering: 0,
        speed: 9.72, // 35 km/h approaching roundabout
        engineRpm: 1120,
        gear: 7,
        displayedGear: 7,
        cruiseControlSpeed: 0,
        navigationSpeedLimit: 13.89, // 50 km/h
        fuelRange: 1840,
        adblue: 82,
        adblueCapacity: 100,
        gameTime: 16 * 60 + 25,
        lowBeam: false,
        trailerHeading: 0,
      },
      semaphores: [],
      traffic: [
        {
          id: 401,
          x: rcx + rLane * 0.72,
          y: 12,
          z: rcz - rLane * 0.7,
          heading: 0.12,
          speed: 8.5,
          accel: 0,
          width: 1.95,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 8,
        },
      ],
      routeId: 103,
      routeNodes,
      routePaths: new Map([[1, arcPath]]),
      routeShifts: new Map(),
      routeNext: 1,
      nav: {
        active: true,
        turn: 'roundabout',
        angle: -90,
        roundaboutExit: 3,
        distanceToTurn: 25,
        roadName: 'B 10 · 第3出口驶出环岛',
        remainingDistance: 12_400,
        remainingTime: 780,
        nextSpeedLimit: 13.89,
        speedCameraDistance: null,
        speedCameraLimit: null,
        lanes: [{ directions: ['left', 'straight'], recommended: true }],
      },
    }
  }

  if (kind === 'ramp') {
    // 3+3 divided motorway taking right off-ramp exit beneath a crossing level 1 overpass
    const mainRight = px + 2.25
    const goreNoseZ = pz - 50
    const rampEndZ = pz - 165
    const rampSlope = 0.36
    const rampWidth = 8.4
    const rampPath: [number, number][] = [[px, pz - 12]]
    for (let i = 1; i <= 14; i++) {
      const z = pz - 12 + (rampEndZ - (pz - 12)) * (i / 14)
      let x: number
      if (z >= goreNoseZ) {
        const u = (pz - 12 - z) / (pz - 12 - goreNoseZ)
        x = px + (mainRight + 2.6 - px) * (u * u * (3 - 2 * u))
      } else {
        const dz = goreNoseZ - z
        const inner = mainRight + 0.6 + dz * rampSlope
        const outer = mainRight + rampWidth + (pz - 12 - z - 38) * rampSlope
        x = (inner + outer) * 0.5
      }
      rampPath.push([x, z])
    }
    const lastPt = rampPath[rampPath.length - 1]
    const routeNodes: [number, number, number, number, number, number][] = [
      [px, pz + 35, 0, -1, 48_200, 12],
      [px, pz - 12, 0, -1, 48_153, 12],
      [lastPt[0], lastPt[1], 0.34, -0.94, 47_990, 12],
    ]
    return {
      settings: { ...base.settings, activeDesign: 'assist' },
      telemetry: {
        ...base.telemetry,
        x: px,
        y: 12,
        z: pz,
        heading: 0,
        pitch: 0,
        steering: 0,
        speed: 20.83, // 75 km/h exiting motorway
        engineRpm: 1260,
        gear: 11,
        displayedGear: 11,
        cruiseControlSpeed: 22.22, // 80 km/h
        navigationSpeedLimit: 22.22,
        fuelRange: 1620,
        adblue: 79,
        adblueCapacity: 100,
        gameTime: 17 * 60 + 40,
        lowBeam: false,
        trailerHeading: 0,
      },
      semaphores: [],
      traffic: [
        {
          id: 501,
          x: px - 4.5,
          y: 12,
          z: pz - 36,
          heading: 0,
          speed: 23.0,
          accel: 0,
          width: 2.55,
          height: 3.9,
          length: 6.8,
          kind: 1,
          flags: 8,
        },
        {
          id: 502,
          x: mainRight + 4.4,
          y: 12,
          z: pz - 56,
          heading: 0.94,
          speed: 17.5,
          accel: 0,
          width: 1.95,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 8,
        },
      ],
      routeId: 104,
      routeNodes,
      routePaths: new Map([[1, rampPath]]),
      routeShifts: new Map(),
      routeNext: 1,
      nav: {
        active: true,
        turn: 'exit-right',
        angle: 22,
        roundaboutExit: null,
        distanceToTurn: 38,
        roadName: 'A 9 · 出口 42 · München-Nord',
        remainingDistance: 48_200,
        remainingTime: 2_340,
        nextSpeedLimit: 16.67,
        speedCameraDistance: null,
        speedCameraLimit: null,
        lanes: [
          { directions: ['straight'], recommended: false },
          { directions: ['straight'], recommended: false },
          { directions: ['slight-right'], recommended: true },
        ],
      },
    }
  }
  if (kind === 'tjunction') {
    // 2-lane T-junction left turn (reproduces real ETS2 stopped-at-light left-turn scenario)
    const jZ = pz - 24
    const routeNodes: [number, number, number, number, number, number][] = [
      [px, pz + 30, 0, -1, 558_060, 12],
      [px, jZ + 8, 0, -1, 558_010, 12],
      [px - 2.25, jZ, -1, 0, 558_000, 12],
      [px - 150, jZ + 2.25, -1, 0, 557_850, 12],
    ]
    const routePaths = new Map<number, [number, number][]>([
      [
        1,
        [
          [px, jZ + 8],
          [px - 0.5, jZ + 4.5],
          [px - 2.2, jZ + 2.6],
          [px - 5.5, jZ + 2.25],
          [px - 150, jZ + 2.25],
        ],
      ],
    ])
    return {
      settings: { ...base.settings, activeDesign: 'assist' },
      telemetry: {
        ...base.telemetry,
        x: px,
        y: 12,
        z: pz,
        heading: 0,
        pitch: 0,
        steering: 0,
        speed: 0,
        engineRpm: 568,
        gear: 3,
        displayedGear: 3,
        cruiseControlSpeed: 0,
        navigationSpeedLimit: 13.89, // 50 km/h
        fuelRange: 2086,
        adblue: 99,
        adblueCapacity: 100,
        gameTime: 3 * 60 + 37,
        lowBeam: true,
        trailerHeading: 0,
      },
      semaphores: [
        {
          x: px + 3.2,
          y: 12,
          z: pz - 16,
          heading: 0,
          state: 3, // green
          countdown: 1,
          duration: 20,
        },
      ],
      traffic: [
        {
          id: 201,
          x: px + 28,
          y: 12,
          z: jZ - 2.25,
          heading: 0.25, // heading west along cross-road
          speed: 11,
          accel: 0,
          width: 1.95,
          height: 1.5,
          length: 4.5,
          kind: 0,
          flags: 8,
        },
      ],
      routeId: 101,
      routeNodes,
      routePaths,
      routeShifts: new Map(),
      routeNext: 1,
      nav: {
        active: true,
        turn: 'left',
        angle: -90,
        roundaboutExit: null,
        distanceToTurn: 10,
        roadName: '沿路线行驶',
        remainingDistance: 558_000,
        remainingTime: 28_620,
        nextSpeedLimit: null,
        speedCameraDistance: null,
        speedCameraLimit: null,
        lanes: [{ directions: ['left', 'right'], recommended: true }],
      },
    }
  }

  // 4-way crossroad scenario (reproduces B 72 Graz reference layout)
  const jZ = pz - 42
  const routeNodes: [number, number, number, number, number, number][] = [
    [px, pz + 35, 0, -1, 4_160, 12],
    [px, jZ, 0, -1, 4_100, 12],
    [px, jZ - 160, 0, -1, 3_940, 12],
  ]
  return {
    settings: { ...base.settings, activeDesign: 'assist' },
    telemetry: {
      ...base.telemetry,
      x: px,
      y: 12,
      z: pz,
      heading: 0,
      pitch: 0,
      steering: 0,
      speed: 12.78, // 46 km/h
      engineRpm: 1300,
      gear: 9,
      displayedGear: 9,
      cruiseControlSpeed: 22.22, // 80 km/h
      navigationSpeedLimit: 22.22,
      fuelRange: 1530,
      adblue: 76,
      adblueCapacity: 100,
      gameTime: 18 * 60 + 18,
      trailerHeading: 0,
    },
    semaphores: [],
    traffic: [
      {
        id: 301,
        x: px,
        y: 12,
        z: pz - 24,
        heading: 0,
        speed: 12.5,
        accel: 0,
        width: 1.95,
        height: 1.5,
        length: 4.5,
        kind: 0,
        flags: 8,
      },
      {
        id: 302,
        x: px + 3.9,
        y: 12,
        z: pz - 15,
        heading: 0,
        speed: 12.0,
        accel: 0,
        width: 2.1,
        height: 2.25,
        length: 5.2,
        kind: 5,
        flags: 8,
      },
    ],
    routeId: 102,
    routeNodes,
    routePaths: new Map(),
    routeShifts: new Map(),
    routeNext: 1,
    nav: {
      active: true,
      turn: 'straight',
      angle: 0,
      roundaboutExit: null,
      distanceToTurn: 1200,
      roadName: 'B 72 · Richtung Graz',
      remainingDistance: 4_100,
      remainingTime: 360,
      nextSpeedLimit: null,
      speedCameraDistance: null,
      speedCameraLimit: null,
      lanes: [
        { directions: ['straight'], recommended: true },
        { directions: ['straight', 'right'], recommended: false },
      ],
    },
  }
}

function createInitialState(inHost: boolean): ClusterState {
  if (inHost) {
    return {
      connected: true,
      devPreview: false,
      lite: false,
      gameRunning: false,
      gameKind: null,
      isAts: false,
      mph: false,
      language: 'zh_cn',
      telemetry: { ...EMPTY_TELEMETRY },
      truck: null,
      engine: null,
      job: null,
      weather: null,
      semaphores: [],
      nearbyPlayers: [],
      traffic: [],
      routeId: null,
      routeNodes: null,
      routePaths: new Map(),
      routeShifts: new Map(),
      routeNext: 0,
      mapFolder: null,
      mapBuilt: null,
      settings: { ...DEFAULT_CLUSTER_SETTINGS },
      profile: { ...DEFAULT_CLUSTER_PROFILE },
      media: null,
      mediaIsDemo: false,
      nav: null,
      notifications: [],
      ...loadPersistedTrips(),
      roadGradePct: 0,
      instantFuelL100: null,
      instantFuelLh: null,
      nightMode: false,
      assistAlert: null,
      engineStartedAt: 0,
      electricsTurnedOnAt: 0,
      startupActive: false,
      startupFading: false,
      oilGraceElapsed: false,
      nowMs: Date.now(),
    }
  }
  const devKind = getDevAssistDemoParam()
  const demo = createDemoState({
    devPreview: true,
    ...(devKind ? createDevJunctionDemoOverrides(devKind) : null),
  })
  assistLiveRef.traffic = demo.traffic
  assistLiveRef.nearbyPlayers = demo.nearbyPlayers
  assistLiveRef.semaphores = demo.semaphores
  assistLiveRef.version++
  return demo
}

export const useClusterStore = create<ClusterState>(() => createInitialState(isInHost()))

// Runtime bookkeeping outside React state
let notifId = 1
let lastOdometer: number | null = null
let lastFuel: number | null = null
let lastTickMs = Date.now()
let lastTripPersistMs = 0
let lastCargoDamage: number | null = null
let nightPendingTarget: boolean | null = null
let nightPendingSince = 0
let fuelWindowDistKm = 0
let fuelWindowFuelL = 0
let fuelWindowSec = 0

/**
 * Updates the active visual ADAS alert (from AssistCanvas rAF) with strict equality gating
 * so React only re-renders on actual severity/source transitions (0 re-renders in steady state).
 */
export function setAssistVisualAlert(next: AssistVisualAlert | null): void {
  const prev = useClusterStore.getState().assistAlert
  if (prev === next) return
  if (
    prev &&
    next &&
    prev.source === next.source &&
    prev.tier === next.tier &&
    prev.side === next.side &&
    prev.titleZh === next.titleZh &&
    prev.subtitleZh === next.subtitleZh
  ) {
    return
  }
  useClusterStore.setState({ assistAlert: next })
}

/** Resets Trip A, Trip B, or both, persisting immediately to localStorage. */
export function resetClusterTripStats(target: 'a' | 'b' | 'all' = 'a'): void {
  const prev = useClusterStore.getState()
  const trip = target === 'a' || target === 'all' ? { ...EMPTY_TRIP_STATS } : prev.trip
  const tripB = target === 'b' || target === 'all' ? { ...EMPTY_TRIP_STATS } : prev.tripB
  savePersistedTrips(trip, tripB)
  lastTripPersistMs = Date.now()
  useClusterStore.setState({ trip, tripB })
}

let startupFadeTimer: ReturnType<typeof setTimeout> | null = null
let startupEndTimer: ReturnType<typeof setTimeout> | null = null
let oilGraceTimer: ReturnType<typeof setTimeout> | null = null
let notifExpiryTimer: ReturnType<typeof setTimeout> | null = null
let demoTimer: ReturnType<typeof setInterval> | null = null
let activeConnections = 0
let runtimeInHost = false

function clearStartupTimers() {
  if (startupFadeTimer !== null) {
    clearTimeout(startupFadeTimer)
    startupFadeTimer = null
  }
  if (startupEndTimer !== null) {
    clearTimeout(startupEndTimer)
    startupEndTimer = null
  }
}

function clearOilGraceTimer() {
  if (oilGraceTimer !== null) {
    clearTimeout(oilGraceTimer)
    oilGraceTimer = null
  }
}

function clearNotifExpiryTimer() {
  if (notifExpiryTimer !== null) {
    clearTimeout(notifExpiryTimer)
    notifExpiryTimer = null
  }
}

function stopDemoTimer() {
  if (demoTimer !== null) {
    clearInterval(demoTimer)
    demoTimer = null
  }
}

function scheduleStartupTimers() {
  clearStartupTimers()
  startupFadeTimer = setTimeout(() => {
    startupFadeTimer = null
    useClusterStore.setState((prev) => (prev.startupActive && !prev.startupFading ? { startupFading: true } : prev))
  }, STARTUP_FADE_MS)
  startupEndTimer = setTimeout(() => {
    startupEndTimer = null
    useClusterStore.setState((prev) =>
      prev.startupActive || prev.startupFading ? { startupActive: false, startupFading: false } : prev,
    )
  }, STARTUP_DURATION_MS)
}

function scheduleOilGraceTimer() {
  clearOilGraceTimer()
  oilGraceTimer = setTimeout(() => {
    oilGraceTimer = null
    useClusterStore.setState((prev) =>
      prev.engineStartedAt > 0 && !prev.oilGraceElapsed ? { oilGraceElapsed: true } : prev,
    )
  }, OIL_GRACE_MS)
}

function scheduleNotifExpiry(items: ClusterNotificationItem[], now: number) {
  clearNotifExpiryTimer()
  if (items.length === 0) return
  let nextExpiry = items[0].expiresAt
  for (let i = 1; i < items.length; i++) {
    if (items[i].expiresAt < nextExpiry) nextExpiry = items[i].expiresAt
  }
  const delay = Math.max(0, nextExpiry - now)
  notifExpiryTimer = setTimeout(() => {
    notifExpiryTimer = null
    const curNow = Date.now()
    useClusterStore.setState((prev) => {
      const pruned = pruneExpiredNotifications(prev.notifications, curNow)
      if (pruned === prev.notifications) return prev
      scheduleNotifExpiry(pruned, curNow)
      return { notifications: pruned }
    })
  }, delay)
}

function pruneExpiredNotifications(items: ClusterNotificationItem[], now: number): ClusterNotificationItem[] {
  if (items.length === 0) return items
  let hasExpired = false
  for (let i = 0; i < items.length; i++) {
    if (items[i].expiresAt <= now) {
      hasExpired = true
      break
    }
  }
  return hasExpired ? items.filter((n) => n.expiresAt > now) : items
}

function syncAssistLiveFromState(state: Pick<ClusterState, 'traffic' | 'nearbyPlayers' | 'semaphores'>) {
  assistLiveRef.traffic = state.traffic
  assistLiveRef.nearbyPlayers = state.nearbyPlayers
  assistLiveRef.semaphores = state.semaphores
  assistLiveRef.version++
}

function syncDemoTimer() {
  if (activeConnections <= 0) {
    stopDemoTimer()
    return
  }
  const s = useClusterStore.getState()
  const shouldRun = runtimeInHost ? Boolean(s.devPreview && !s.gameRunning) : getDevAssistDemoParam() === null
  if (shouldRun) {
    if (demoTimer === null) {
      demoTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return
        const cur = useClusterStore.getState()
        if (runtimeInHost && (!cur.devPreview || cur.gameRunning)) {
          stopDemoTimer()
          return
        }
        const next = stepDemoState(cur, performance.now() / 1000, Date.now())
        assistLiveRef.traffic = next.traffic
        assistLiveRef.version++
        useClusterStore.setState(next)
      }, 50)
    }
  } else {
    stopDemoTimer()
  }
}

function sameMedia(a: ClusterMediaSnapshot | null, b: ClusterMediaSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.playing === b.playing &&
    a.loading === b.loading &&
    a.live === b.live &&
    a.rate === b.rate &&
    a.title === b.title &&
    a.artist === b.artist &&
    a.artwork === b.artwork &&
    a.source === b.source &&
    a.position === b.position &&
    a.duration === b.duration &&
    a.updatedAt === b.updatedAt
  )
}

function sameNav(a: ClusterNavSnapshot | null, b: ClusterNavSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.active !== b.active ||
    a.turn !== b.turn ||
    a.angle !== b.angle ||
    a.roundaboutExit !== b.roundaboutExit ||
    a.distanceToTurn !== b.distanceToTurn ||
    a.roadName !== b.roadName ||
    a.remainingDistance !== b.remainingDistance ||
    a.remainingTime !== b.remainingTime ||
    a.nextSpeedLimit !== b.nextSpeedLimit ||
    a.speedCameraDistance !== b.speedCameraDistance ||
    a.speedCameraLimit !== b.speedCameraLimit ||
    a.lanes.length !== b.lanes.length
  ) {
    return false
  }
  for (let i = 0; i < a.lanes.length; i++) {
    const la = a.lanes[i]
    const lb = b.lanes[i]
    if (la.recommended !== lb.recommended || la.directions.length !== lb.directions.length) return false
    for (let j = 0; j < la.directions.length; j++) {
      if (la.directions[j] !== lb.directions[j]) return false
    }
  }
  return true
}

/**
 * Applies a host message to the cluster store (or `assistLiveRef` for high-frequency assist arrays).
 * Exported for deterministic unit testing.
 */
export function applyClusterHostMessage(msg: HostMessage, now = Date.now()): void {
  // High-frequency assist arrays bypass Zustand entirely -> 0 React re-renders.
  if (msg.type === 'traffic') {
    assistLiveRef.traffic = msg.vehicles
    assistLiveRef.version++
    return
  }
  if (msg.type === 'nearby') {
    assistLiveRef.nearbyPlayers = msg.players.map(([id, x, z, heading]) => ({ id, x, z, heading }))
    assistLiveRef.version++
    return
  }
  if (msg.type === 'semaphores') {
    assistLiveRef.semaphores = msg.data
    assistLiveRef.version++
    return
  }

  if (msg.type === 'devKey') {
    if (msg.key === 'I' || msg.key === 'ArrowRight') {
      postToHost({ type: 'clusterCycle' })
      return
    }
    if (msg.key === 'ArrowLeft') {
      postToHost({ type: 'clusterCyclePrev' })
      return
    }
  }

  const prev = useClusterStore.getState()

  switch (msg.type) {
    case 'clusterDev': {
      if (msg.enabled && !prev.gameRunning) {
        const next = buildDevIdleState(prev)
        syncAssistLiveFromState(next)
        useClusterStore.setState(next)
      } else if (prev.devPreview !== msg.enabled) {
        useClusterStore.setState({ devPreview: msg.enabled })
      }
      syncDemoTimer()
      return
    }
    case 'devKey': {
      if (prev.gameRunning) return
      if (msg.key === 'L') {
        useClusterStore.setState({
          telemetry: { ...prev.telemetry, leftBlinker: !prev.telemetry.leftBlinker, rightBlinker: false },
        })
      } else if (msg.key === 'R') {
        useClusterStore.setState({
          telemetry: { ...prev.telemetry, rightBlinker: !prev.telemetry.rightBlinker, leftBlinker: false },
        })
      } else if (msg.key === 'M') {
        useClusterStore.setState({
          telemetry: { ...prev.telemetry, lowBeam: !prev.telemetry.lowBeam },
        })
      }
      return
    }
    case 'game': {
      const explicitGame = msg.running && (msg.game === 'ats' || msg.game === 'ets2') ? msg.game : null
      if (!msg.running && prev.devPreview) {
        clearStartupTimers()
        clearOilGraceTimer()
        const next = buildDevIdleState({ ...prev, media: prev.mediaIsDemo ? null : prev.media, nav: null })
        syncAssistLiveFromState(next)
        useClusterStore.setState({ ...next, gameKind: null })
      } else {
        if (!msg.running) {
          clearStartupTimers()
          clearOilGraceTimer()
          assistLiveRef.traffic = []
          assistLiveRef.nearbyPlayers = []
          assistLiveRef.semaphores = []
          assistLiveRef.version++
        }
        useClusterStore.setState({
          gameRunning: msg.running,
          gameKind: msg.running ? (explicitGame ?? prev.gameKind ?? null) : null,
          ...(explicitGame ? { isAts: explicitGame === 'ats' } : {}),
          telemetry: msg.running ? prev.telemetry : { ...EMPTY_TELEMETRY },
          ...(msg.running
            ? {}
            : {
                engineStartedAt: 0,
                electricsTurnedOnAt: 0,
                startupActive: false,
                startupFading: false,
                oilGraceElapsed: false,
              }),
        })
      }
      syncDemoTimer()
      return
    }
    case 'truckersmp': {
      const explicitGame = msg.game === 'ats' || msg.game === 'ets2' ? msg.game : null
      const nextIsAts = explicitGame ? explicitGame === 'ats' : prev.isAts
      const nextGameKind = explicitGame ?? prev.gameKind ?? null
      if (nextIsAts !== prev.isAts || nextGameKind !== (prev.gameKind ?? null)) {
        useClusterStore.setState({ isAts: nextIsAts, gameKind: nextGameKind })
      }
      return
    }
    case 'units': {
      const nextMph = msg.mph ?? prev.mph
      if (nextMph !== prev.mph) useClusterStore.setState({ mph: nextMph })
      return
    }
    case 'settings': {
      const nextLang = msg.language ?? prev.language
      const nextLite = msg.lite ?? prev.lite
      const patch: Partial<ClusterState> = {}
      let changed = false
      if (nextLang !== prev.language) {
        patch.language = nextLang
        changed = true
      }
      if (nextLite !== prev.lite) {
        patch.lite = nextLite
        changed = true
      }
      if (msg.cluster) {
        const merged = { ...DEFAULT_CLUSTER_SETTINGS, ...msg.cluster }
        const activeDesign = migrateClusterDesign(merged.activeDesign) ?? DEFAULT_CLUSTER_SETTINGS.activeDesign
        const enabledDesigns = normalizeEnabledDesigns(merged.enabledDesigns ?? CLUSTER_DESIGNS)
        patch.settings = { ...merged, activeDesign, enabledDesigns }
        if (!merged.nightDimming && prev.nightMode) {
          patch.nightMode = false
          nightPendingTarget = null
        }
        changed = true
      }
      if (changed) useClusterStore.setState(patch)
      return
    }
    case 'clusterTripReset': {
      resetClusterTripStats(msg.target)
      return
    }
    case 'clusterProfile': {
      useClusterStore.setState({
        profile: {
          slot: msg.slot,
          vehicleId: msg.vehicleId,
          aspect: msg.aspect,
          width: msg.width,
          height: msg.height,
          pageCount: msg.pageCount,
          insets: msg.insets,
          physicalBlinkers: msg.physicalBlinkers,
          electric: msg.electric,
        },
      })
      return
    }
    case 'telemetry': {
      const t = msg.data
      const dtSec = Math.min(2, Math.max(0, (now - lastTickMs) / 1000))
      lastTickMs = now
      const odo = t.odometer ?? 0
      let distDelta = 0
      if (lastOdometer !== null && odo > lastOdometer && odo - lastOdometer < 5) {
        distDelta = odo - lastOdometer
      } else if (Math.abs(t.speed) > 0.2 && !t.paused) {
        distDelta = (Math.abs(t.speed) * dtSec) / 1000
      }
      if (odo > 0) lastOdometer = odo
      let fuelDelta = 0
      if (lastFuel !== null && t.fuel < lastFuel && lastFuel - t.fuel < 2) {
        fuelDelta = lastFuel - t.fuel
      }
      if (t.fuel > 0) lastFuel = t.fuel

      let engineStartedAt = prev.engineStartedAt
      let oilGraceElapsed = prev.oilGraceElapsed ?? false
      if (t.engineEnabled && !prev.telemetry.engineEnabled) {
        engineStartedAt = now
        oilGraceElapsed = false
        scheduleOilGraceTimer()
      } else if (!t.engineEnabled && (prev.telemetry.engineEnabled || prev.engineStartedAt !== 0 || oilGraceElapsed)) {
        engineStartedAt = 0
        oilGraceElapsed = false
        clearOilGraceTimer()
      }

      let electricsTurnedOnAt = prev.electricsTurnedOnAt
      let startupActive = prev.startupActive ?? false
      let startupFading = prev.startupFading ?? false
      if (t.electricEnabled && !prev.telemetry.electricEnabled) {
        electricsTurnedOnAt = now
        startupActive = true
        startupFading = false
        scheduleStartupTimers()
      } else if (!t.electricEnabled && (prev.telemetry.electricEnabled || startupActive || startupFading)) {
        electricsTurnedOnAt = 0
        startupActive = false
        startupFading = false
        clearStartupTimers()
      }

      const elapsedDelta = !t.paused && t.engineEnabled ? dtSec : 0
      const kmh = Math.abs(t.speed) * 3.6
      const tripChanged = distDelta > 0 || fuelDelta > 0 || elapsedDelta > 0 || kmh > prev.trip.maxSpeedKmh
      const trip = tripChanged
        ? {
            distanceKm: prev.trip.distanceKm + distDelta,
            fuelUsedL: prev.trip.fuelUsedL + fuelDelta,
            elapsedSeconds: prev.trip.elapsedSeconds + elapsedDelta,
            maxSpeedKmh: Math.max(prev.trip.maxSpeedKmh, kmh),
          }
        : prev.trip
      const tripBChanged = distDelta > 0 || fuelDelta > 0 || elapsedDelta > 0 || kmh > prev.tripB.maxSpeedKmh
      const tripB = tripBChanged
        ? {
            distanceKm: prev.tripB.distanceKm + distDelta,
            fuelUsedL: prev.tripB.fuelUsedL + fuelDelta,
            elapsedSeconds: prev.tripB.elapsedSeconds + elapsedDelta,
            maxSpeedKmh: Math.max(prev.tripB.maxSpeedKmh, kmh),
          }
        : prev.tripB
      if ((tripChanged || tripBChanged) && now - lastTripPersistMs >= TRIP_PERSIST_INTERVAL_MS) {
        savePersistedTrips(trip, tripB)
        lastTripPersistMs = now
      }

      // Smoothed road grade percentage (EMA)
      const rawGrade = computeRoadGradePct(t.pitch)
      const nextGrade =
        Math.abs(rawGrade - prev.roadGradePct) < 0.02
          ? rawGrade
          : prev.roadGradePct + (rawGrade - prev.roadGradePct) * 0.22
      const roadGradePct = Math.round(nextGrade * 10) / 10

      // Rolling-window instantaneous fuel consumption (~2.5s decay)
      let instantFuelL100 = prev.instantFuelL100
      let instantFuelLh = prev.instantFuelLh
      if (prev.profile.electric || !t.engineEnabled) {
        instantFuelL100 = null
        instantFuelLh = null
        fuelWindowDistKm = 0
        fuelWindowFuelL = 0
        fuelWindowSec = 0
      } else if (!t.paused && dtSec > 0) {
        const decay = Math.exp(-dtSec / 2.5)
        fuelWindowDistKm = fuelWindowDistKm * decay + distDelta
        fuelWindowFuelL = fuelWindowFuelL * decay + fuelDelta
        fuelWindowSec = fuelWindowSec * decay + dtSec
        if (kmh >= 6 && fuelWindowDistKm > 0.002) {
          const rawL100 = (fuelWindowFuelL / fuelWindowDistKm) * 100
          if (rawL100 >= 0 && rawL100 <= 250) {
            instantFuelL100 = Math.round(rawL100 * 10) / 10
            instantFuelLh = null
          }
        } else if (kmh < 6 && fuelWindowSec > 0.4) {
          const rawLh = (fuelWindowFuelL / fuelWindowSec) * 3600
          instantFuelL100 = null
          instantFuelLh = rawLh >= 0 && rawLh <= 40 ? Math.round(rawLh * 10) / 10 : prev.instantFuelLh
        }
      }

      // Optical night mode with 1.5s hysteresis to avoid daytime tunnel flicker
      const rawNight = isRawNightCondition(prev.settings, t)
      let nightMode = prev.nightMode
      if (rawNight === prev.nightMode) {
        nightPendingTarget = null
      } else if (!prev.settings.nightDimming) {
        nightMode = false
        nightPendingTarget = null
      } else if (nightPendingTarget !== rawNight) {
        nightPendingTarget = rawNight
        nightPendingSince = now
      } else if (now - nightPendingSince >= NIGHT_HYSTERESIS_MS) {
        nightMode = rawNight
        nightPendingTarget = null
      }

      // Detect sudden cargo damage increases while delivering a job (pure-visual L2 warning)
      let notifications = pruneExpiredNotifications(prev.notifications, now)
      const curCargoDamage = t.cargoDamage ?? 0
      if (prev.job?.active && prev.job.cargoLoaded) {
        if (lastCargoDamage !== null && curCargoDamage - lastCargoDamage >= 0.01) {
          const deltaPct = Math.max(1, Math.round((curCargoDamage - lastCargoDamage) * 100))
          const totalPct = Math.round(curCargoDamage * 100)
          const zh = isZhLang(prev.language)
          const dmgItem: ClusterNotificationItem = {
            id: notifId++,
            kind: totalPct >= 10 ? 'danger' : 'warn',
            title: zh ? `新增货损 +${deltaPct}%` : `Cargo Damaged +${deltaPct}%`,
            subtitle: zh ? `当前累计货损 ${totalPct}%` : `Total cargo damage ${totalPct}%`,
            expiresAt: now + 6000,
          }
          notifications = [...notifications.slice(-2), dmgItem]
        }
        lastCargoDamage = curCargoDamage
      } else {
        lastCargoDamage = null
      }
      if (notifications !== prev.notifications) {
        scheduleNotifExpiry(notifications, now)
      }

      const wasRunning = prev.gameRunning
      const patch: Partial<ClusterState> = {
        gameRunning: true,
        telemetry: t,
        trip,
        tripB,
      }
      if (roadGradePct !== prev.roadGradePct) patch.roadGradePct = roadGradePct
      if (instantFuelL100 !== prev.instantFuelL100) patch.instantFuelL100 = instantFuelL100
      if (instantFuelLh !== prev.instantFuelLh) patch.instantFuelLh = instantFuelLh
      if (nightMode !== prev.nightMode) patch.nightMode = nightMode
      if (engineStartedAt !== prev.engineStartedAt) patch.engineStartedAt = engineStartedAt
      if (oilGraceElapsed !== prev.oilGraceElapsed) patch.oilGraceElapsed = oilGraceElapsed
      if (electricsTurnedOnAt !== prev.electricsTurnedOnAt) patch.electricsTurnedOnAt = electricsTurnedOnAt
      if (startupActive !== prev.startupActive) patch.startupActive = startupActive
      if (startupFading !== prev.startupFading) patch.startupFading = startupFading
      if (notifications !== prev.notifications) patch.notifications = notifications

      useClusterStore.setState(patch)
      if (!wasRunning) syncDemoTimer()
      return
    }
    case 'truck': {
      const nextId = msg.data.id
      const keepEngine = prev.engine && prev.engine.vehicleId === nextId ? prev.engine : null
      useClusterStore.setState({
        truck: msg.data,
        engine: keepEngine,
        ...(prev.gameKind ? {} : { isAts: isAtsBrandOrVehicle(msg.data, prev.mph) }),
      })
      return
    }
    case 'truckEngine': {
      useClusterStore.setState({ engine: msg.data })
      return
    }
    case 'job': {
      if (!msg.data.active) lastCargoDamage = null
      useClusterStore.setState({ job: msg.data })
      return
    }
    case 'weather': {
      useClusterStore.setState({ weather: msg.weather })
      return
    }
    case 'route': {
      useClusterStore.setState({
        routeId: msg.id,
        routeNodes: msg.nodes,
        routePaths: new Map(),
        routeShifts: new Map(),
        routeNext: 0,
      })
      return
    }
    case 'routePaths': {
      if (prev.routeId !== msg.id) return
      useClusterStore.setState({
        routePaths: new Map(msg.paths),
        routeShifts: new Map(msg.shifts ?? []),
      })
      return
    }
    case 'routeNext': {
      if (prev.routeNext !== msg.next) useClusterStore.setState({ routeNext: msg.next })
      return
    }
    case 'map': {
      if (prev.mapFolder !== msg.folder || prev.mapBuilt !== msg.built) {
        useClusterStore.setState({ mapFolder: msg.folder, mapBuilt: msg.built })
      }
      return
    }
    case 'clusterMedia': {
      const useDemo = msg.data === null && Boolean(prev.devPreview) && !prev.gameRunning
      const nextMedia = useDemo ? createDemoState().media : msg.data
      if (prev.mediaIsDemo !== useDemo || !sameMedia(prev.media, nextMedia)) {
        useClusterStore.setState({ media: nextMedia, mediaIsDemo: useDemo })
      }
      return
    }
    case 'clusterNav': {
      const nextNav = msg.data === null && prev.devPreview && !prev.gameRunning ? createDemoState().nav : msg.data
      if (!sameNav(prev.nav, nextNav)) {
        useClusterStore.setState({ nav: nextNav })
      }
      return
    }
    case 'gameplayEvent': {
      const built = buildGameplayNotification(msg.data, isZhLang(prev.language))
      if (!built) return
      const item: ClusterNotificationItem = {
        ...built,
        id: notifId++,
        expiresAt: now + 5500,
      }
      const active = pruneExpiredNotifications(prev.notifications, now)
      const nextNotifications = [...active.slice(-2), item]
      scheduleNotifExpiry(nextNotifications, now)
      useClusterStore.setState({ notifications: nextNotifications })
      return
    }
    default:
      return
  }
}

/**
 * Connects the cluster Zustand store to host messages (or browser standalone preview demo).
 * Returns a cleanup callback; safe under React StrictMode double-mount.
 */
export function connectClusterStore(): () => void {
  activeConnections++
  const inHost = isInHost()
  runtimeInHost = inHost
  lastTickMs = Date.now()

  if (inHost) {
    const unsub = subscribeHostMessages((msg: HostMessage) => {
      applyClusterHostMessage(msg, Date.now())
    })
    syncDemoTimer()
    return () => {
      unsub()
      activeConnections = Math.max(0, activeConnections - 1)
      if (activeConnections === 0) {
        stopDemoTimer()
        clearStartupTimers()
        clearOilGraceTimer()
        clearNotifExpiryTimer()
      }
    }
  }

  // Interactive browser preview / demo mode: keyboard `I` cycles views, live simulated highway driving & AI traffic.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'i' || e.key === 'I') {
      useClusterStore.setState((prev) => ({
        settings: { ...prev.settings, activeDesign: nextEnabledDesign(prev.settings) },
      }))
    } else if (e.key === 'l' || e.key === 'L') {
      useClusterStore.setState((prev) => ({
        telemetry: { ...prev.telemetry, leftBlinker: !prev.telemetry.leftBlinker, rightBlinker: false },
      }))
    } else if (e.key === 'r' || e.key === 'R') {
      useClusterStore.setState((prev) => ({
        telemetry: { ...prev.telemetry, rightBlinker: !prev.telemetry.rightBlinker, leftBlinker: false },
      }))
    } else if (e.key === 'm' || e.key === 'M') {
      useClusterStore.setState((prev) => ({
        telemetry: { ...prev.telemetry, lowBeam: !prev.telemetry.lowBeam },
      }))
    }
  }
  window.addEventListener('keydown', onKeyDown)
  syncDemoTimer()

  return () => {
    window.removeEventListener('keydown', onKeyDown)
    activeConnections = Math.max(0, activeConnections - 1)
    if (activeConnections === 0) {
      stopDemoTimer()
      clearStartupTimers()
      clearOilGraceTimer()
      clearNotifExpiryTimer()
    }
  }
}

/** Resets store, assistLiveRef, and internal timers (used in unit tests). */
export function resetClusterStore(overrides?: Partial<ClusterState>): void {
  clearStartupTimers()
  clearOilGraceTimer()
  clearNotifExpiryTimer()
  stopDemoTimer()
  notifId = 1
  lastOdometer = null
  lastFuel = null
  lastTickMs = Date.now()
  lastTripPersistMs = 0
  lastCargoDamage = null
  nightPendingTarget = null
  nightPendingSince = 0
  fuelWindowDistKm = 0
  fuelWindowFuelL = 0
  fuelWindowSec = 0
  const base = createInitialState(true)
  base.trip = { ...EMPTY_TRIP_STATS }
  base.tripB = { ...EMPTY_TRIP_STATS }
  const next = overrides ? { ...base, ...overrides } : base
  assistLiveRef.traffic = next.traffic
  assistLiveRef.nearbyPlayers = next.nearbyPlayers
  assistLiveRef.semaphores = next.semaphores
  assistLiveRef.version = 0
  useClusterStore.setState(next, true)
}

/** Exposes whether the dev demo interval is currently active (used in unit tests). */
export function isDemoTimerRunning(): boolean {
  return demoTimer !== null
}
