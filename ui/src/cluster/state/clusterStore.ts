import { useEffect, useState } from 'react'
import {
  CLUSTER_DESIGNS,
  DEFAULT_CLUSTER_SETTINGS,
  GAMEPLAY_EVENT_FERRY_USED,
  GAMEPLAY_EVENT_FINED,
  GAMEPLAY_EVENT_JOB_DELIVERED,
  GAMEPLAY_EVENT_TOLLGATE_PAID,
  GAMEPLAY_EVENT_TRAIN_USED,
  type ClusterDesign,
  type ClusterMediaSnapshot,
  type ClusterNavSnapshot,
  type ClusterProfile,
  type ClusterSettings,
  type GameplayEvent,
  type GameWeather,
  type HostMessage,
  type JobInfo,
  type SemaphoreInfo,
  type Telemetry,
  type TrafficVehicle,
  type TruckInfo,
  isInHost,
  postToHost,
  subscribeHostMessages,
} from '../../shared/host'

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

export interface ClusterState {
  connected: boolean
  devPreview?: boolean
  gameRunning: boolean
  isAts: boolean
  mph: boolean
  language: string
  telemetry: Telemetry
  truck: TruckInfo | null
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
  nav: ClusterNavSnapshot | null
  notifications: ClusterNotificationItem[]
  trip: TripStats
  engineStartedAt: number
  electricsTurnedOnAt: number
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

export function createDemoState(overrides?: Partial<ClusterState>): ClusterState {
  const now = Date.now()
  return {
    connected: false,
    gameRunning: true,
    isAts: false,
    mph: false,
    language: 'zh_cn',
    telemetry: {
      ...EMPTY_TELEMETRY,
      x: 1200,
      y: 12,
      z: -3400,
      heading: 0.02,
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
      { id: 101, x: 1200.1, y: 12, z: -3434, heading: 0.02, speed: 22.8, accel: 0, width: 2.0, height: 1.55, length: 4.6, kind: 0, flags: 8 },
      { id: 102, x: 1196.2, y: 12, z: -3415, heading: 0.02, speed: 25.2, accel: 0.2, width: 2.55, height: 3.9, length: 6.8, kind: 1, flags: 8 },
      { id: 103, x: 1203.9, y: 12, z: -3398, heading: 0.02, speed: 24.4, accel: 0, width: 1.9, height: 1.5, length: 4.4, kind: 0, flags: 8 },
      { id: 104, x: 1192.4, y: 12, z: -3456, heading: 0.52, speed: 21.0, accel: 0, width: 2.0, height: 1.6, length: 4.7, kind: 5, flags: 8 },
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
    },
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
    engineStartedAt: now - 60_000,
    electricsTurnedOnAt: now - 60_000,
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

export function formatGearLabel(telemetry: Telemetry): { mode: string; number: string } {
  const g = telemetry.displayedGear ?? telemetry.gear ?? 0
  if (g === 0) return { mode: 'N', number: '' }
  if (g < 0) return { mode: 'R', number: Math.abs(g) > 1 ? String(Math.abs(g)) : '' }
  const isManual = (telemetry.shifterType ?? 0) > 0
  return { mode: isManual ? 'M' : 'D', number: String(g) }
}

/** Suggests upshift/downshift for manual/sequential gearboxes (or high-load automatic climbing). */
export function computeShiftHint(telemetry: Telemetry): 'up' | 'down' | null {
  if (!telemetry.engineEnabled || telemetry.gear <= 0) return null
  const limit = telemetry.rpmLimit && telemetry.rpmLimit > 800 ? telemetry.rpmLimit : 2500
  const maxGear = telemetry.forwardGears && telemetry.forwardGears > 0 ? telemetry.forwardGears : 12
  if (telemetry.engineRpm >= limit * 0.8 && telemetry.gear < maxGear) return 'up'
  if (telemetry.engineRpm > 300 && telemetry.engineRpm <= limit * 0.36 && telemetry.gear > 1 && Math.abs(telemetry.speed) > 3) {
    return 'down'
  }
  return null
}

/** Returns whether oil-pressure warning should be displayed (suppresses initial 4 s cranking grace period). */
export function showOilPressureWarning(telemetry: Telemetry, engineStartedAt: number, nowMs: number): boolean {
  if (!telemetry.electricEnabled || !telemetry.engineEnabled) return false
  if (!telemetry.oilPressureWarning) return false
  return nowMs - engineStartedAt >= 4000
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

export function formatClock(gameMinutes: number, offset = 0): string {
  const total = (((Math.floor(gameMinutes + offset) % 1440) + 1440) % 1440)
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

export function buildGameplayNotification(ev: GameplayEvent, zh: boolean): Omit<ClusterNotificationItem, 'id' | 'expiresAt'> | null {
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
    gameRunning: false,
    language: prev.language,
    mph: prev.mph,
    settings: prev.settings,
    profile: prev.profile,
    mapFolder: prev.mapFolder,
    mapBuilt: prev.mapBuilt,
  })
  return {
    ...demo,
    media: prev.media ?? demo.media,
    nav: prev.nav ?? demo.nav,
  }
}

export function stepDemoState(prev: ClusterState, tSec: number, nowMs: number): ClusterState {
  const speedMs = 22.8 + Math.sin(tSec * 0.35) * 1.4
  const rpm = 1240 + Math.sin(tSec * 0.35) * 140
  const posZ = prev.telemetry.z - speedMs * 0.05
  const mediaPos = prev.media && prev.media.duration > 0 ? (prev.media.position + 0.05) % prev.media.duration : 0
  return {
    ...prev,
    nowMs,
    telemetry: {
      ...prev.telemetry,
      z: posZ,
      speed: speedMs,
      engineRpm: rpm,
      steering: Math.sin(tSec * 0.4) * 0.04,
      trailerZ: posZ + 12,
      navigationDistance: Math.max(1000, prev.telemetry.navigationDistance - speedMs * 0.05),
    },
    traffic: prev.traffic.map((v, idx) => ({
      ...v,
      z: idx === 3 ? posZ - 30 - ((tSec * 36) % 90) : posZ - (24 + idx * 14) + Math.sin(tSec * 0.6 + idx) * 4,
    })),
    media: prev.media ? { ...prev.media, position: mediaPos } : null,
  }
}

export function useClusterStore(): ClusterState {
  const inHost = isInHost()
  const [state, setState] = useState<ClusterState>(() =>
    inHost
      ? {
          connected: true,
          devPreview: false,
          gameRunning: false,
          isAts: false,
          mph: false,
          language: 'zh_cn',
          telemetry: { ...EMPTY_TELEMETRY },
          truck: null,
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
          nav: null,
          notifications: [],
          trip: { distanceKm: 0, fuelUsedL: 0, elapsedSeconds: 0, maxSpeedKmh: 0 },
          engineStartedAt: 0,
          electricsTurnedOnAt: 0,
          nowMs: Date.now(),
        }
      : { ...createDemoState(), devPreview: true },
  )

  useEffect(() => {
    let notifId = 1
    let lastOdometer: number | null = null
    let lastFuel: number | null = null
    let lastTickMs = Date.now()

    if (inHost) {
      const demoTimer = window.setInterval(() => {
        setState((prev) => {
          if (!prev.devPreview || prev.gameRunning) return prev
          return stepDemoState(prev, performance.now() / 1000, Date.now())
        })
      }, 50)

      const unsub = subscribeHostMessages((msg: HostMessage) => {
        const now = Date.now()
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

        setState((prev) => {
          switch (msg.type) {
            case 'clusterDev':
              if (msg.enabled && !prev.gameRunning) {
                return buildDevIdleState(prev)
              }
              return { ...prev, devPreview: msg.enabled }
            case 'devKey':
              if (prev.gameRunning) return prev
              if (msg.key === 'L') {
                return {
                  ...prev,
                  telemetry: { ...prev.telemetry, leftBlinker: !prev.telemetry.leftBlinker, rightBlinker: false },
                }
              }
              if (msg.key === 'R') {
                return {
                  ...prev,
                  telemetry: { ...prev.telemetry, rightBlinker: !prev.telemetry.rightBlinker, leftBlinker: false },
                }
              }
              if (msg.key === 'M') {
                return { ...prev, telemetry: { ...prev.telemetry, lowBeam: !prev.telemetry.lowBeam } }
              }
              return prev
            case 'game':
              if (!msg.running && prev.devPreview) {
                return buildDevIdleState({ ...prev, media: null, nav: null })
              }
              return {
                ...prev,
                gameRunning: msg.running,
                telemetry: msg.running ? prev.telemetry : { ...EMPTY_TELEMETRY },
              }
            case 'truckersmp':
              return {
                ...prev,
                isAts: msg.game === 'ats' ? true : msg.game === 'ets2' ? false : prev.isAts,
              }
            case 'units':
              return { ...prev, mph: msg.mph ?? prev.mph }
            case 'settings':
              return {
                ...prev,
                language: msg.language ?? prev.language,
                settings: msg.cluster ? { ...DEFAULT_CLUSTER_SETTINGS, ...msg.cluster } : prev.settings,
              }
            case 'clusterProfile':
              return {
                ...prev,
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

              const engineStartedAt =
                t.engineEnabled && !prev.telemetry.engineEnabled
                  ? now
                  : !t.engineEnabled
                    ? 0
                    : prev.engineStartedAt
              const electricsTurnedOnAt =
                t.electricEnabled && !prev.telemetry.electricEnabled
                  ? now
                  : !t.electricEnabled
                    ? 0
                    : prev.electricsTurnedOnAt
              const kmh = Math.abs(t.speed) * 3.6
              return {
                ...prev,
                gameRunning: true,
                telemetry: t,
                engineStartedAt,
                electricsTurnedOnAt,
                nowMs: now,
                trip: {
                  distanceKm: prev.trip.distanceKm + distDelta,
                  fuelUsedL: prev.trip.fuelUsedL + fuelDelta,
                  elapsedSeconds: prev.trip.elapsedSeconds + (!t.paused && t.engineEnabled ? dtSec : 0),
                  maxSpeedKmh: Math.max(prev.trip.maxSpeedKmh, kmh),
                },
                notifications: prev.notifications.filter((n) => n.expiresAt > now),
              }
            }
            case 'truck':
              return {
                ...prev,
                truck: msg.data,
                isAts: isAtsBrandOrVehicle(msg.data, prev.mph),
              }
            case 'job':
              return { ...prev, job: msg.data }
            case 'weather':
              return { ...prev, weather: msg.weather }
            case 'semaphores':
              return { ...prev, semaphores: msg.data }
            case 'nearby':
              return {
                ...prev,
                nearbyPlayers: msg.players.map(([id, x, z, heading]) => ({ id, x, z, heading })),
              }
            case 'traffic':
              return { ...prev, traffic: msg.vehicles }
            case 'route':
              return {
                ...prev,
                routeId: msg.id,
                routeNodes: msg.nodes,
                routePaths: new Map(),
                routeShifts: new Map(),
                routeNext: 0,
              }
            case 'routePaths':
              if (prev.routeId !== msg.id) return prev
              return {
                ...prev,
                routePaths: new Map(msg.paths),
                routeShifts: new Map(msg.shifts ?? []),
              }
            case 'routeNext':
              return { ...prev, routeNext: msg.next }
            case 'map':
              return { ...prev, mapFolder: msg.folder, mapBuilt: msg.built }
            case 'clusterMedia':
              if (msg.data === null && prev.devPreview && !prev.gameRunning) {
                return { ...prev, media: createDemoState().media }
              }
              return { ...prev, media: msg.data }
            case 'clusterNav':
              if (msg.data === null && prev.devPreview && !prev.gameRunning) {
                return { ...prev, nav: createDemoState().nav }
              }
              return { ...prev, nav: msg.data }
            case 'gameplayEvent': {
              const built = buildGameplayNotification(msg.data, isZhLang(prev.language))
              if (!built) return prev
              const item: ClusterNotificationItem = {
                ...built,
                id: notifId++,
                expiresAt: now + 5500,
              }
              return {
                ...prev,
                notifications: [...prev.notifications.filter((n) => n.expiresAt > now).slice(-2), item],
              }
            }
            default:
              return prev
          }
        })
      })
      return () => {
        window.clearInterval(demoTimer)
        unsub()
      }
    }

    // Interactive browser preview / demo mode: keyboard `I` cycles views, live simulated highway driving & AI traffic.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'i' || e.key === 'I') {
        setState((prev) => ({
          ...prev,
          settings: { ...prev.settings, activeDesign: nextEnabledDesign(prev.settings) },
        }))
      } else if (e.key === 'l' || e.key === 'L') {
        setState((prev) => ({
          ...prev,
          telemetry: { ...prev.telemetry, leftBlinker: !prev.telemetry.leftBlinker, rightBlinker: false },
        }))
      } else if (e.key === 'r' || e.key === 'R') {
        setState((prev) => ({
          ...prev,
          telemetry: { ...prev.telemetry, rightBlinker: !prev.telemetry.rightBlinker, leftBlinker: false },
        }))
      } else if (e.key === 'm' || e.key === 'M') {
        setState((prev) => ({
          ...prev,
          telemetry: { ...prev.telemetry, lowBeam: !prev.telemetry.lowBeam },
        }))
      }
    }
    window.addEventListener('keydown', onKeyDown)

    const timer = window.setInterval(() => {
      setState((prev) => stepDemoState(prev, performance.now() / 1000, Date.now()))
    }, 50)

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.clearInterval(timer)
    }
  }, [inHost])

  return state
}
