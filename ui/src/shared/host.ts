import { type MediaApp, mediaApp, MediaGenerations } from './mediaGeneration'
import type { CustomWallpaper, IconSet } from './customize'

/**
 * Messages from the WestPlay host to the cabin page (WebView2 web messages). Mirrors the Rust side:
 * `westplay_shared::Telemetry`, `westplay_shared::TruckInfo`, the screen layout the game draws WestPlay on
 * (an id from crates/shared/screen_layouts.txt), and the app's dev commands.
 */

export interface Telemetry {
  x: number
  y: number
  z: number
  /** Turns (0..1), 0 = north. */
  heading: number
  pitch: number
  roll: number
  /** m/s, negative when reversing. */
  speed: number
  engineRpm: number
  gear: number
  displayedGear: number
  cruiseControlSpeed: number
  /** Litres. */
  fuel: number
  /** km. */
  fuelRange: number
  /** m / s / m/s (0 = no limit known). */
  navigationDistance: number
  navigationTime: number
  navigationSpeedLimit: number
  /** Minutes since day 0, 00:00 (day 0 is a Monday): the player's own time, which a job's times are in. */
  gameTime: number
  /** In a Convoy session, the session's time less the player's own, in-game minutes (0 out of one): the cab's
   * clock shows `gameTime` plus this ([`cabClock`]). */
  multiplayerTimeOffset: number
  localScale: number
  dashboardBacklight: number
  electricEnabled: boolean
  engineEnabled: boolean
  parkingBrake: boolean
  lowBeam: boolean
  highBeam: boolean
  leftBlinker: boolean
  rightBlinker: boolean
  paused: boolean
  /** Effective steering (-1..1, left positive). */
  steering?: number
  /** Minutes until next rest stop (negative/0 when fatigue disabled or past due). */
  nextRestStop?: number
  cargoDamage?: number
  wearEngine?: number
  wearTransmission?: number
  wearCabin?: number
  wearChassis?: number
  wearWheels?: number
  wearTrailerChassis?: number
  wearTrailerWheels?: number
  wearTrailerBody?: number
  brakeAirPressure?: number
  brakeAirPressureWarning?: boolean
  brakeAirPressureEmergency?: boolean
  brakeTemperature?: number
  fuelCapacity?: number
  fuelWarning?: boolean
  fuelAvgConsumption?: number
  adblue?: number
  adblueCapacity?: number
  adblueWarning?: boolean
  oilPressure?: number
  oilPressureWarning?: boolean
  oilTemperature?: number
  waterTemperature?: number
  waterTemperatureWarning?: boolean
  batteryVoltage?: number
  batteryVoltageWarning?: boolean
  odometer?: number
  rpmLimit?: number
  forwardGears?: number
  /** 0 = automatic/arcade, 1 = sequential, 2 = h-shifter */
  shifterType?: number
  retarderLevel?: number
  retarderSteps?: number
  motorBrake?: boolean
  motorBrakeLevel?: number
  motorBrakeSteps?: number
  effectiveThrottle?: number
  effectiveBrake?: number
  hazardWarning?: boolean
  lightParking?: boolean
  lightBeacon?: boolean
  lightBrake?: boolean
  wipers?: boolean
  differentialLock?: boolean
  liftAxleIndicator?: boolean
  trailerLiftAxleIndicator?: boolean
  trailerConnected?: boolean
  trailerX?: number
  trailerZ?: number
  trailerHeading?: number
  trailerLength?: number
}

export type ClusterDesign = 'assist' | 'dials' | 'map' | 'bars' | 'info'

export const CLUSTER_DESIGNS: readonly ClusterDesign[] = ['assist', 'dials', 'map', 'bars', 'info']

export type ClusterBackground =
  | 'none'
  | 'glow'
  | 'aurora'
  | 'sunset'
  | 'ocean'
  | 'forest'
  | 'midnight'
  | 'ember'
  | 'carbon'
  | 'mesh'
  | 'grid'
  | 'horizon'

export const CLUSTER_BACKGROUNDS: readonly ClusterBackground[] = [
  'none',
  'glow',
  'aurora',
  'sunset',
  'ocean',
  'forest',
  'midnight',
  'ember',
  'carbon',
  'mesh',
  'grid',
  'horizon',
]

export type ClusterCenter = 'speed' | 'gear' | 'navigation' | 'map' | 'trip' | 'job' | 'music'
export type ClusterGaugeStyle = 'sport' | 'classic' | 'minimal' | 'flat' | 'arc' | 'ring'
export type ClusterBarStyle = 'full' | 'minimal'
export type ClusterIndicatorsMode = 'auto' | 'on' | 'off'

export interface ClusterSettings {
  enabled: boolean
  activeDesign: ClusterDesign
  enabledDesigns: ClusterDesign[]
  background: ClusterBackground
  accentColor: string
  autoBrandAccent?: boolean
  centerContent: ClusterCenter
  gaugeStyle: ClusterGaugeStyle
  barStyle: ClusterBarStyle
  indicatorsMode: ClusterIndicatorsMode
  showStartup: boolean
  showSpeedLimit: boolean
  showWarnings: boolean
  showNotifications: boolean
  showGear: boolean
  showAssistBuildings: boolean
  showAssistTrafficLights: boolean
  showAssistLdw?: boolean
  nightDimming: boolean
  /** Global safe-area inset adjustment in percentage points (`-2..=6`). */
  safeInsetAdjust?: number
}

export const DEFAULT_CLUSTER_SETTINGS: ClusterSettings = {
  enabled: false,
  activeDesign: 'dials',
  enabledDesigns: [...CLUSTER_DESIGNS],
  background: 'glow',
  accentColor: '#38BDF8',
  autoBrandAccent: false,
  centerContent: 'navigation',
  gaugeStyle: 'sport',
  barStyle: 'full',
  indicatorsMode: 'auto',
  showStartup: true,
  showSpeedLimit: true,
  showWarnings: true,
  showNotifications: true,
  showGear: true,
  showAssistBuildings: true,
  showAssistTrafficLights: true,
  showAssistLdw: true,
  nightDimming: true,
  safeInsetAdjust: 0,
}

export interface ClusterInsets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface ClusterProfile {
  slot: number | null
  vehicleId: string
  aspect: number
  width: number
  height: number
  pageCount: number
  insets: ClusterInsets
  physicalBlinkers: boolean
  electric: boolean
}

export interface ClusterStatus {
  drawing: boolean
  active?: boolean
  fps: number
  supported: boolean | null
  activeDesign: ClusterDesign
  vehicle: string | null
}

/** Which `accessory_engine_data` attribute produced `EngineProfile.ecoRpm`. */
export type EngineBandSource = 'torqueCurve' | 'highGearRange' | 'lowGearRange' | 'rpmLimitFallback'

/** Fitted engine RPM & torque parameters parsed from the truck's `accessory_engine_data` `.sii` definition. */
export interface EngineProfile {
  vehicleId: string
  dataPath: string
  torque?: number | null
  rpmIdle: number
  rpmLimit: number
  ecoRpm: [number, number]
  redlineRpm: number
  rpmRangeLowGear?: [number, number] | null
  rpmRangeHighGear?: [number, number] | null
  rpmRangePower?: [number, number] | null
  source: EngineBandSource
}

/** Authoritative `TrafficVehicle.kind` codes matching `westplay_shared::cluster::TRAFFIC_KIND_*`. */
export const TRAFFIC_KIND_CAR = 0
export const TRAFFIC_KIND_VAN = 1
export const TRAFFIC_KIND_TRUCK = 2
export const TRAFFIC_KIND_BUS = 3
export const TRAFFIC_KIND_TRAILER = 4
export const TRAFFIC_KIND_PARKED_CAR = 5
export const TRAFFIC_KIND_PARKED_TRUCK = 6
export const TRAFFIC_KIND_PARKED_TRAILER = 7

/** Authoritative `TrafficVehicle.flags` bitmask matching `westplay_shared::cluster::TRAFFIC_FLAG_*`. */
export const TRAFFIC_FLAG_BRAKING = 1 << 0
export const TRAFFIC_FLAG_PARKED = 1 << 1
export const TRAFFIC_FLAG_TRAILER = 1 << 2
export const TRAFFIC_FLAG_LEFT_BLINKER = 1 << 3
export const TRAFFIC_FLAG_RIGHT_BLINKER = 1 << 4

/** Single-player AI vehicle published from Prism3D memory (`westplay_shared::cluster::TrafficVehicle`). */
export interface TrafficVehicle {
  id: number
  x: number
  y: number
  z: number
  heading: number
  speed: number
  accel: number
  width: number
  height: number
  length: number
  /** `TRAFFIC_KIND_*`: 0=car, 1=van, 2=truck, 3=bus, 4=trailer, 5=parked_car, 6=parked_truck, 7=parked_trailer */
  kind: number
  /** `TRAFFIC_FLAG_*`: bit0=braking, bit1=parked, bit2=trailer, bit3=leftBlinker, bit4=rightBlinker */
  flags: number
}

export interface ClusterMediaSnapshot {
  playing: boolean
  title: string
  artist: string
  artwork: string | null
  source: string
  /** Playback position in seconds sampled at `updatedAt`. */
  position: number
  /** Total duration in seconds (`0` for live streams or unknown duration). */
  duration: number
  /** Unix epoch timestamp (ms, `Date.now()`) when `position` was sampled, for cross-WebView interpolation. */
  updatedAt?: number
  /** Playback speed multiplier (defaults to `1`). */
  rate?: number
  /** True while buffering/loading so the cluster holds the progress bar still instead of drifting ahead. */
  loading?: boolean
  /** True for live streams (radio) without bounded duration. */
  live?: boolean
}

/**
 * Computes the live playback position (seconds) of a `ClusterMediaSnapshot` at `nowMs` (`Date.now()`).
 * Advances linearly at `rate` only while `playing && !loading && !live` with a valid `updatedAt` anchor.
 */
export function computeClusterMediaPosition(media: ClusterMediaSnapshot | null, nowMs = Date.now()): number {
  if (!media || media.live) return 0
  const base = Number.isFinite(media.position) ? Math.max(0, media.position) : 0
  const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0
  const rate = typeof media.rate === 'number' && Number.isFinite(media.rate) && media.rate > 0 ? media.rate : 1
  const running =
    media.playing && !media.loading && typeof media.updatedAt === 'number' && Number.isFinite(media.updatedAt)
  const elapsed = running ? Math.max(0, (nowMs - media.updatedAt!) / 1000) * rate : 0
  const pos = base + elapsed
  return duration > 0 ? Math.min(duration, pos) : pos
}

export interface ClusterNavSnapshot {
  active: boolean
  turn: string | null
  angle: number
  roundaboutExit: number | null
  distanceToTurn: number | null
  roadName: string | null
  remainingDistance: number
  remainingTime: number
  nextSpeedLimit: number | null
  speedCameraDistance: number | null
  speedCameraLimit: number | null
  lanes: { directions: LaneDirection[]; recommended: boolean }[]
}

/** The time the cab's clock shows (minutes since day 0, 00:00): the game's, or in a Convoy session the
 * session's, shifted by `shift` minutes, the time zone where the truck is with the profile's time zones on
 * (the cab's `clockShift`, cabin/state/timeZone.ts: an hour on in Finland, an hour back in the UK).
 * Everything shown as a time goes by it; whether a job is late, by `gameTime`. */
export function cabClock(telemetry: Telemetry, shift: number): number {
  // A telemetry without it (none sent yet) is out of a session.
  return telemetry.gameTime + (telemetry.multiplayerTimeOffset || 0) + shift
}

export interface TruckInfo {
  /** e.g. "daf" */
  brandId: string
  /** Display brand, localized by the game, e.g. "DAF". */
  brand: string
  /** Model id, e.g. "vehicle.daf.2021". */
  id: string
  /** Display model name, localized by the game, e.g. "XG+". */
  name: string
}

export interface SemaphoreInfo {
  x: number
  y: number
  z: number
  /** Turns (0..1), 0 = north (-z), turning west (-x). */
  heading: number
  /** Prism3D state: 0 = Yellow/Amber, 1 = Red, 2 = Red+Amber, 3 = Green, 4 = Off. */
  state: number
  /** 0 = standard through/general light, 1 = protected left-turn arrow signal, 2 = protected right-turn arrow signal. */
  kind?: number
  /** Seconds left until phase change. */
  countdown: number
  /** Total phase duration in seconds. */
  duration: number
}

/** The player's job (`westplay_shared::JobInfo`): names localized by the game. */
export interface JobInfo {
  /** There is a job. */
  active: boolean
  /** The cargo is on: delivering it (otherwise on the way to pick it up). */
  cargoLoaded: boolean
  /** A special transport (no companies). */
  special: boolean
  cargo: string
  /** kg. */
  cargoMass: number
  sourceCity: string
  sourceCompany: string
  destinationCity: string
  destinationCompany: string
  /** When the delivery window ends: minutes since day 0, 00:00 (as `Telemetry.gameTime`). */
  deliveryTime: number
  plannedDistanceKm: number
  income: number
}

/** What a keybind does: the music's volume a step up or down, play or pause, previous or next track, or the
 * screen's brightness down or up. */
export type KeybindAction =
  'volumeUp' | 'volumeDown' | 'playPause' | 'nextTrack' | 'previousTrack' | 'brightnessDown' | 'brightnessUp'

export const GAMEPLAY_EVENT_JOB_DELIVERED = 1
export const GAMEPLAY_EVENT_JOB_CANCELLED = 2
export const GAMEPLAY_EVENT_FINED = 3
export const GAMEPLAY_EVENT_TOLLGATE_PAID = 4
export const GAMEPLAY_EVENT_FERRY_USED = 5
export const GAMEPLAY_EVENT_TRAIN_USED = 6

export const GAMEPLAY_FLAG_AUTO_PARK = 1 << 0
export const GAMEPLAY_FLAG_AUTO_LOAD = 1 << 1

/** Discrete SCS gameplay event forwarded from the plugin (`westplay_shared::GameplayEvent`). */
export interface GameplayEvent {
  kind: 1 | 2 | 3 | 4 | 5 | 6
  gameTime: number
  amount: number
  earnedXp: number
  deliveryTime: number
  distanceKm: number
  cargoDamage: number
  flags: number
  code: string
  source: string
  target: string
}

export interface BankLoan {
  amount: number
  originalAmount: number
  interestRate: number
  remainingDays: number
  dailyRepayment: number
}

export interface BankInfo {
  moneyAccount: number
  loans: BankLoan[]
}

export interface GarageSummary {
  cityId: string
  status: number
  vehicleCount: number
  driverCount: number
  isHq: boolean
}

export interface HiredDriver {
  id: string
  garageCity: string
  currentCity: string
  state: number
  onDutyTimer: number
  skillPoints: number
  lastProfit?: number | null
}

export interface PartWear {
  damage: number
  permanent: number
}

export interface TruckWearBreakdown {
  engine: PartWear
  transmission: PartWear
  cabin: PartWear
  chassis: PartWear
  wheels: PartWear
}

export interface UsedTruckSpec {
  brandId?: string | null
  brandName?: string | null
  displayName?: string | null
  engineName?: string | null
  horsepower?: number | null
  torqueNm?: number | null
  transmissionName?: string | null
  gears?: number | null
  retarder?: boolean
  chassisName?: string | null
  axleConfig?: string | null
  tankLiters?: number | null
  cabinName?: string | null
  referencePrice?: number | null
  fromDef?: boolean
}

export interface UsedTruckMarketMeta {
  saveGameTime?: number | null
  nextGenerationGameTime?: number | null
  diagnostic?: string | null
}

export interface UsedTruckOffer {
  id: string
  model: string
  price: number
  odometerKm: number
  integrityOdometerKm?: number | null
  wear: number
  permanentWear?: number
  wearBreakdown?: TruckWearBreakdown
  stars?: number
  expirationTime?: number | null
  accessoryPaths?: string[]
  spec?: UsedTruckSpec | null
}

export interface CompanySnapshot {
  companyName?: string | null
  playerName?: string | null
  bank: BankInfo
  garages: GarageSummary[]
  drivers: HiredDriver[]
  usedTrucks: UsedTruckOffer[]
  usedTruckMarket?: UsedTruckMarketMeta
}

export interface PlayerSkills {
  experiencePoints: number
  /** 6-bit bitmask of unlocked ADR / Hazmat classes (0..=63). */
  adr: number
  longDist: number
  /** High-value cargo skill (`heavy` in `game.sii`). */
  heavy: number
  fragile: number
  urgent: number
  mechanical: number
}

export interface PayoutBreakdown {
  fixedRevenue: number
  baseRevenue: number
  levelBonus: number
  skillBonus: number
  urgencyBonus: number
  totalReward: number
  unitPricePerKm: number
}

export interface JobMarketOffer {
  id: string
  sourceCompanyId: string
  sourceCompanyName: string
  sourceCityId: string
  sourceCityName: string
  sourceCityNative: string
  destCompanyId: string
  destCompanyName: string
  destCityId: string
  destCityName: string
  destCityNative: string
  cargoId: string
  cargoName: string
  cargoMassKg: number
  unitsCount: number
  distanceKm: number
  urgency: number
  expirationTime: number
  ferryTime: number
  ferryPrice: number
  adrClass: number
  fragile: boolean
  valuable: boolean
  heavy: boolean
  overweight: boolean
  isArticulated: boolean
  hasCompanyTruck: boolean
  companyTruck?: string | null
  trailerDefinition?: string | null
  sourceDiscovered: boolean
  destDiscovered?: boolean
  skillUnlocked: boolean
  estimated: boolean
  freight: PayoutBreakdown
  quick?: PayoutBreakdown | null
}

export interface JobMarketSnapshot {
  saveTimestampMs: number
  saveGameTime: number
  saveSlot: string
  quickSaveBound: boolean
  quickSaveKeyLabel?: string | null
  playerLevel: number
  skills: PlayerSkills
  offers: JobMarketOffer[]
}

export type GameActionKind =
  | 'roadsideTowToService'
  | 'roadsideTowToRoad'
  | 'roadsideEmergencyRefuel'
  | 'openAssistanceMenu'
  | 'toggleHazardLights'
  | 'openGarageManager'
  | 'openGameDesktop'
  | 'quickSave'

export type GameActionAnswer = 'done' | 'gamePaused' | 'notInGame' | 'busy' | 'unsupported' | 'keyUnbound' | 'noAnswer'

export type PerformanceMode = 'auto' | 'lite' | 'quality'

export function isPerformanceMode(value: unknown): value is PerformanceMode {
  return value === 'auto' || value === 'lite' || value === 'quality'
}

export type HostMessage =
  | { type: 'mediaResource'; app: MediaApp; generation: number; resident: boolean }
  | { type: 'telemetry'; data: Telemetry }
  | { type: 'truck'; data: TruckInfo }
  | { type: 'truckEngine'; data: EngineProfile | null }
  | { type: 'job'; data: JobInfo }
  | { type: 'gameplayEvent'; data: GameplayEvent }
  /** `null` until the game has drawn a WestPlay screen. Checked against the known ids on arrival. */
  | { type: 'screen'; layout: string | null }
  /** The settings the page applies: whether the truck's own strip stays beside WestPlay
   * (`westplay_host::settings::TruckStrip`), the wallpaper (`null`: none chosen yet) and the player's icon set
   * (`null`: WestPlay's own). Sent as the page loads and whenever they change. */
  | {
      type: 'settings'
      truckStrip: string
      wallpaper?: string | null
      iconSet?: string | null
      /** Light or dark icons, or as the screen is (`IconStyle`). */
      iconStyle?: string
      /** Whether the map's buildings rise from it. */
      buildings?: boolean
      /** Whether its roads rise to their real heights. */
      roads?: boolean
      /** The player's own tone curve (Settings › Equalizer), and whether it plays (Custom) or not (Recommended). */
      equalizer?: Equalizer
      equalizerCustom?: boolean
      /** The language chosen in the companion (a game code, `de_de`); `null`: the game's. */
      language?: string | null
      /** Configured performance mode (`auto`, `lite`, `quality`). */
      performance?: PerformanceMode
      /** Whether low-spec / lite rendering is currently active (resolved from `performance` + GPU/FPS telemetry). */
      lite?: boolean
      /** Digital instrument cluster configuration (`westplay_host::settings::ClusterSettings`). */
      cluster?: ClusterSettings
    }
  | ({ type: 'clusterProfile' } & ClusterProfile)
  | ({ type: 'clusterStatus' } & ClusterStatus)
  | { type: 'clusterDev'; enabled: boolean }
  | { type: 'devKey'; key: string }
  | { type: 'traffic'; vehicles: TrafficVehicle[] }
  | { type: 'clusterMedia'; data: ClusterMediaSnapshot | null }
  | { type: 'clusterNav'; data: ClusterNavSnapshot | null }
  | { type: 'clusterTripReset'; target: 'a' | 'b' | 'all' }
  /** The player's own wallpapers and icon sets (shared/customize.ts), their files at `CABIN_FILES`. */
  | { type: 'customize'; wallpapers: CustomWallpaper[]; iconSets: IconSet[] }
  /** The music's spectrum as it plays, while the page asks for it (`spectrum`): bars from the lows to the
   * highs, spaced by octaves, each 0 (silent) to 255; all 0 when it stops. */
  | { type: 'spectrum'; bars: number[] }
  /** Whether the host draws the screen's cursor (into the frames the game takes, where the mouse is at once), or
   * the page draws its own (crates/host cursor.rs). */
  | { type: 'cursor'; host: boolean }
  /** The cities whose garages the player owns, and their headquarters', from their latest save. */
  | { type: 'garages'; owned: string[]; headquarters: string | null }
  /** Company financial, garage, hired driver, and used truck snapshot from the latest save. */
  | { type: 'company'; data: CompanySnapshot }
  /** Priced, localized Freight Market / Quick Jobs pool parsed from the latest save and game definitions. */
  | { type: 'jobMarket'; data: JobMarketSnapshot }
  /** The game plugin's answer to a `gameAction` request `id`. */
  | { type: 'gameActionAnswer'; id: number; answer: GameActionAnswer }
  /** The game's answer to the page's `route` request `id`. */
  | { type: 'routeAnswer'; id: number; answer: RouteAnswer }
  /** WestPlay's own routes for the page's `routes` request `id` (none: no road graph, or no way there). */
  | { type: 'routes'; id: number; routes: PlannedRoute[] }
  /** What route `index` offered for the page's `routes` request `id` is drawn from, read from the game's files as the
   * game's route is (`route` and `routePaths`): its map nodes, `[x, z, forward x, forward z]`, the ways through its
   * junctions and how far right of its way it runs. Each as it's read: one across the map takes seconds. */
  | {
      type: 'offeredWays'
      id: number
      index: number
      nodes: [number, number, number, number][]
      paths: [number, [number, number][]][]
      shifts: [number, number][]
    }
  /** Whether the game's GPS follows the route picked (`follow` request `id`): `answer` "ownWay" when the
   * game takes another way however held, else the game's answer. */
  | { type: 'followed'; id: number; follows: boolean; answer: string }
  /** What stopping at each place of the page's `detours` request `id` adds to the trip (seconds on the map's
   * ground, in the order asked; `null`: not known). */
  | { type: 'detours'; id: number; seconds: (number | null)[] }
  /** Offline road-graph preview route through ordered stops (`previewStops` request `id`). */
  | {
      type: 'routePreview'
      id: number
      line: [number, number][]
      length: number
      seconds: number
      gameLength?: number
      gameSeconds?: number
    }
  /** Batch fastest-path road distances (`[gameLengthM, gameSeconds, physLengthM]` or legacy `[lengthM, seconds]`). */
  | { type: 'roadDistances'; id: number; distances: ([number, number, number] | [number, number] | null)[] }
  /** What the player typed on their own keyboard, oldest first (a paste comes as its text). */
  | { type: 'typed'; events: TypedEvent[] }
  /** Whether the player's own keyboard types into the field selected. */
  | { type: 'typingState'; state: TypingState }
  /** Whether the player plays on a map by HVT, which WestPlay doesn't allow; and the game's language. */
  | { type: 'mapBlock'; hvt: boolean; language: string | null }
  /** Whether the player's profile has the game's time zones on (its clock the time where the truck is). */
  | { type: 'timeZones'; on: boolean }
  /** The player's profile's units (its `g_mph`): miles and mph (`true`), or kilometres and km/h; `null` when its
   * options don't say. */
  | { type: 'units'; mph: boolean | null }
  /** The game's GPS route: its map nodes in order, `[x, z, forward x, forward z, distance left, height]` (metres;
   * the road's direction, either way along it; the distance left from the node to the destination, as the
   * game counts distances). `null` without a route. */
  | { type: 'route'; id: number | null; nodes: [number, number, number, number, number, number][] | null }
  /** The ways through the route's junctions (the junction's own lanes, from the game's files): each from
   * the node it starts at to the next, as `[x, z]` points; and the turns there, by the same node: the
   * turn (`right`, `exit-left`, `roundabout`…), its angle (degrees, right positive) and a roundabout's
   * exit; and how far to the right of its way the route runs at its nodes on roads (metres: on the
   * carriageway it drives on, where a road is drawn as two), by node. */
  | {
      type: 'routePaths'
      id: number
      paths: [number, [number, number][]][]
      maneuvers: [number, string, number, number | null][]
      shifts: [number, number][]
      laneHints?: LaneHint[]
      /** Upcoming legal speed limit transitions along the route: `[span, t, x, z, limitMps, nativeValue, nativeMph]`. */
      speedLimits?: [number, number, number, number, number, number, boolean][]
    }
  /** The truck's progress along the route: the index of the map node ahead of it. */
  | { type: 'routeNext'; next: number }
  /** Open (or close) WestPlay on the truck's screen: the companion window's switch. */
  | { type: 'westplay'; open: boolean }
  /** The game's weather (`null` when it can't be read: no game, or a game version whose weather the host
   * doesn't know). */
  | { type: 'weather'; weather: GameWeather | null }
  /** How YouTube's player plays (`null`: YouTube isn't running). */
  | { type: 'youtube'; state: YouTubeState | null }
  /** YouTube's answer to the page's question `id` (a `youtube` command with an `id`). */
  | ({ type: 'youtubeAnswer'; id: number } & YouTubeAnswer)
  /** Whether the game's window shows (`false`: minimised, or on another desktop; in front or not: Lossless
   * Scaling's window is in front of it). */
  | { type: 'gameShown'; shown: boolean }
  /** The player's stops along the route `id`: their map nodes' indices in it (in route order), plus the
   * ordered route targets (intermediate stops and trailing destination, with `locked` on a job destination). */
  | { type: 'routeStops'; id: number | null; stops: number[]; targets?: RouteTargetInfo[] }
  /** The game's menu gone while it's still paused: its still picture before the truck moves on. */
  | { type: 'menuGone'; gone: boolean }
  /** A keybind of the player's (the companion's Controls), pressed in the game. */
  | { type: 'keybind'; action: KeybindAction }
  /** Whether the game runs, and which game it is (`ets2`, `ats`, or `null` when stopped / not yet reported).
   * As it closes, the host closes the web players; the page powers off and forgets its last telemetry. */
  | { type: 'game'; running: boolean; game?: 'ets2' | 'ats' | null }
  /** Whether the game runs under TruckersMP (the page shows its other players, from TruckersMP's map feed). */
  /** Whether the game runs under TruckersMP, and which game it is (`null`: not said yet). */
  | { type: 'truckersmp'; on: boolean; game?: 'ets2' | 'ats' | null }
  /** Under TruckersMP, the players around the player from its SDK (the plugin's): its game server's id, the
   * player's own number on it, and each other player's number, world x and z (m) and heading (turns); `null`s
   * and none when there are none to tell. */
  | { type: 'nearby'; server: number | null; local: number | null; players: [number, number, number, number][] }
  /** Traffic light semaphores around the player: coordinates, heading, state and countdown timer. */
  | { type: 'semaphores'; data: SemaphoreInfo[] }
  /** Whether YouTube is signed in, and the picture to show for the player: nothing else of the account. */
  | { type: 'youtubeAccount'; signedIn: boolean; avatar: string | null }
  /** Whether Google's sign-in window is open on the PC's desktop. */
  | { type: 'youtubeSignIn'; open: boolean }
  /** The map the cab shows: its folder in WestPlay's maps (served at `https://westplay.maps/`), and when it
   * was built; `null` for none (none built yet). */
  | { type: 'map'; folder: string | null; built: number | null }
  | { type: 'mapPreparation'; state: { state: string }; cached: boolean }
  /** Bilibili: whether it's signed in and playing, and whether its sign-in QR window is open. */
  | {
      type: 'bilibili'
      signedIn: boolean | null
      playing: boolean | null
      signingIn: boolean
      mid?: string | null
      name?: string | null
      avatar?: string | null
    }
  | ({ type: 'bilibiliAnswer'; id: number; failed?: boolean; error?: string } & Partial<BilibiliAnswers>)
  | { type: 'bilibiliPlayback'; playback: BilibiliPlayback | null }
  /** Ximalaya: whether it's signed in and playing, and whether its sign-in QR window is open. */
  | { type: 'ximalaya'; signedIn: boolean | null; playing: boolean | null; signingIn: boolean }
  | ({ type: 'ximalayaAnswer'; id: number; failed?: boolean; error?: string } & Partial<XimalayaAnswers>)
  | { type: 'ximalayaPlayback'; playback: XimalayaPlayback | null }
  /** NetEase Cloud Music: whether it's signed in and playing, and whether its sign-in QR window is open. */
  | {
      type: 'netease'
      signedIn: boolean | null
      playing: boolean | null
      signingIn: boolean
      nickname?: string | null
      avatarUrl?: string | null
      vipType?: number | null
    }
  | ({ type: 'neteaseAnswer'; id: number; failed?: boolean; error?: string } & Partial<NeteaseAnswers>)
  | { type: 'neteasePlayback'; playback: NeteasePlayback | null }
  /** QQ Music: whether it's signed in and playing, and whether its sign-in QR window is open. */
  | {
      type: 'qqmusic'
      signedIn: boolean | null
      playing: boolean | null
      signingIn: boolean
      nickname?: string | null
      avatarUrl?: string | null
      vipType?: number | null
    }
  | ({ type: 'qqmusicAnswer'; id: number; failed?: boolean; error?: string } & Partial<QqmusicAnswers>)
  | { type: 'qqmusicPlayback'; playback: QqmusicPlayback | null }
  /** Douyin: whether it's signed in and playing, and whether its sign-in QR window is open. */
  | {
      type: 'douyin'
      signedIn: boolean | null
      playing: boolean | null
      signingIn: boolean
      nickname?: string | null
      avatar?: string | null
    }
  | ({ type: 'douyinAnswer'; id: number; failed?: boolean; error?: string } & Partial<DouyinAnswers>)
  | { type: 'douyinPlayback'; playback: DouyinPlayback | null }
  /** Hongguo: whether it's signed in and playing, and whether its sign-in QR window is open. */
  | { type: 'hongguo'; signedIn: boolean | null; playing: boolean | null; signingIn: boolean }
  | ({ type: 'hongguoAnswer'; id: number; failed?: boolean; error?: string } & Partial<HongguoAnswers>)
  | { type: 'hongguoPlayback'; playback: HongguoPlayback | null }
  /** Apple Music's web player: whether it's signed in and playing (`null`: not running), and whether its
   * sign-in window is open on the PC. */
  | {
      type: 'appleMusic'
      signedIn: boolean | null
      playing: boolean | null
      signingIn: boolean
      /** The account's picture (its Apple Music profile's), if it has one. */
      avatar: string | null
    }
  /** Apple Music's answer to the Music app's question `id` (`failed`: Apple Music didn't answer). */
  | ({ type: 'appleMusicAnswer'; id: number; failed?: boolean } & Partial<AppleMusicAnswers>)
  /** What Apple Music plays; `null`: nothing. */
  | { type: 'appleMusicPlayback'; playback: AppleMusicPlayback | null }
  /** The game's music and videos folders (Player): where they are (`null`: not known) and their items. */
  | {
      type: 'musicFolder'
      folder: string | null
      videosFolder?: string | null
      songs: PlayerSong[]
      videos?: PlayerSong[]
    }
  /** What Player plays; `null`: nothing. */
  | { type: 'playerPlayback'; playback: PlayerPlayback | null }
  /** A Safari tab's page as it is now (`westplay_host::safari::TabState`). */
  | { type: 'safariTab'; tab: number; state: SafariTabState }
  /** A page opened a new window: a new tab `tab`, after the page's own (`opener`), its page already live. */
  | { type: 'safariOpened'; tab: number; opener: number }
  /** A page closed its own window (`window.close()`). */
  | { type: 'safariClosed'; tab: number }
  /** A tab's page let go (not live): loaded again from its address when shown. */
  | { type: 'safariLetGo'; tab: number }
  /** A page's dialog, waiting for the player's answer (an `answer` command). */
  | { type: 'safariDialog'; tab: number; dialog: SafariDialog }
  /** A tab's picture written, at `https://westplay.safari-tabs/tab-<tab>.png` (`version` new with each). */
  | { type: 'safariPicture'; tab: number; version: number }
  /** A page tried to download a file (a cab downloads nothing). */
  | { type: 'safariNoDownload'; tab: number }
  /** Whether any of Safari's pages plays sound. */
  | { type: 'safariPlaying'; playing: boolean }

/** The game's weather: the one there is and the one it's turning to (the same once it has); in game minutes,
 * how long until the game changes it next; and how wet the roads are, percent. Each of the last two `null`
 * (or missing, from an older host) when the host can't read it. */
export interface GameWeather {
  now: Sky
  coming: Sky
  changeIn?: number | null
  wetness?: number | null
}

/** One of the game's two weathers. */
export type Sky = 'clear' | 'rain'

/** Messages from the cabin page to the host. */
/** The players' tone controls, as a car stereo's: bass, mid and treble, in dB each (`EQUALIZER_MOST` either way;
 * the host's `speakers::Equalizer`). */
export interface Equalizer {
  bass: number
  mid: number
  treble: number
}

export const EQUALIZER_BANDS = ['bass', 'mid', 'treble'] as const satisfies readonly (keyof Equalizer)[]

/** How far each band goes, dB (the host's `Equalizer::MOST`). */
export const EQUALIZER_MOST = 6

export const FLAT: Equalizer = { bass: 0, mid: 0, treble: 0 }

/** The tone as the host may send it: each band a whole number of dB within the range (anything else flat). */
export function toEqualizer(value: unknown): Equalizer {
  const told = (value ?? {}) as Partial<Record<keyof Equalizer, unknown>>
  const band = (db: unknown) =>
    typeof db === 'number' && Number.isFinite(db)
      ? Math.max(-EQUALIZER_MOST, Math.min(EQUALIZER_MOST, Math.round(db)))
      : 0
  return { bass: band(told.bass), mid: band(told.mid), treble: band(told.treble) }
}

export type PageMessage =
  | { type: 'mediaActivity'; app: MediaApp; foreground?: boolean; resumePending?: boolean }
  | { type: 'mapResource'; resident: boolean }
  | { type: 'ready' }
  /** A startup stage reached (the boot screens shown), for the host's startup log. */
  | { type: 'startup'; stage: string }
  /** The cab's guidance (the next turn it shows and how far), every 30 s while there's a route, for the host's log
   * (cabin/maps/guidanceLog.ts). */
  | { type: 'guidance'; line: string }
  /** Whether WestPlay is open on the truck's screen (or the truck's original screen shows): posted as the
   * page connects and whenever it changes, for the companion window. */
  | { type: 'westplay'; open: boolean }
  /** The wallpaper chosen in Settings (wallpapers.ts), kept with WestPlay's settings (the companion's too). */
  | { type: 'wallpaper'; id: string }
  /** The Vehicle Bar (the truck's strip) kept or not, chosen in Settings › Appearance, kept the same way. */
  | { type: 'truckStrip'; strip: 'auto' | 'off' }
  /** Performance mode chosen in Settings › Appearance (`auto`, `lite`, `quality`). */
  | { type: 'performance'; mode: PerformanceMode }
  /** Updated digital instrument cluster settings from the in-cabin Cluster app. */
  | { type: 'clusterSettings'; settings: ClusterSettings }
  /** Manually advance to the next enabled cluster design from the in-cabin Cluster app. */
  | { type: 'clusterCycle' }
  /** Step backward to the previous enabled cluster design (e.g. from Cluster DevWindow). */
  | { type: 'clusterCyclePrev' }
  /** Unified media snapshot bridged from cabin UI to cluster.html. */
  | { type: 'clusterMedia'; data: ClusterMediaSnapshot | null }
  /** Active navigation guidance snapshot bridged from cabin UI to cluster.html. */
  | { type: 'clusterNav'; data: ClusterNavSnapshot | null }
  /** Resets Trip A, Trip B, or both on the live digital instrument cluster. */
  | { type: 'clusterTripReset'; target: 'a' | 'b' | 'all' }
  /** The players' tone, set in Settings › Equalizer: the player's curve, and whether it plays (Custom) or the
   * speakers as tuned (Recommended); kept with WestPlay's settings and played by every player. */
  | ({ type: 'equalizer'; custom: boolean } & Equalizer)
  /** The music's spectrum wanted (Settings › Equalizer open) or not: the host answers `spectrum` as it plays. */
  | { type: 'spectrum'; on: boolean }
  /** The screen's brightness, set in Settings › Appearance: the slider's place, 0 to 1. The host scales the light of
   * the whole frame the game shows with it (crates/host brightness.rs). */
  | { type: 'brightness'; level: number }
  /** Whether what's under the cursor is light: the host draws it dark there. */
  | { type: 'cursorLight'; light: boolean }
  /** Where the host's cursor may be seen (page pixels): the CarPlay area, its corners round as its black ones, a
   * little inside the frame's edge (shell/cursorArea.ts). */
  | { type: 'cursorArea'; area: { left: number; top: number; right: number; bottom: number; radius: number } }
  /** A change to the game's GPS route (Maps' search / overview stops): at a map node (its uid, hex) for going
   * or adding a stop, or an ordered `nodes` list for `setStops`; the host answers with `routeAnswer` and `id`. */
  | { type: 'route'; id: number; action: RouteAction; node?: string; nodes?: string[] }
  /** The routes to a map node (its uid, hex; or to `also`, if a route comes to that last) from where the truck is, to
   * offer before Go (Directions). */
  | { type: 'routes'; id: number; node: string; also?: string }
  /** Go along the route at `index` of those offered for `routes` request `id`: the host hands it to the
   * game's GPS and answers `followed`. */
  | { type: 'follow'; id: number; index: number }
  /** What stopping at each of these map nodes (uids, hex) would add to the trip the game's route makes. */
  | { type: 'detours'; id: number; nodes: string[] }
  /** Ask the host planner for an offline multi-stop route preview without touching the game's GPS. */
  | { type: 'previewStops'; id: number; nodes: string[]; positions?: [number, number][] }
  /** Ask the host planner for batch fastest-path road lengths & times from the truck to each map node UID (hex). */
  | { type: 'roadDistances'; id: number; nodes: string[] }
  /** The text field selected, a number that changes with every selection (0: none), for the player's own
   * keyboard to type into while the truck stands still. */
  | { type: 'typing'; selection: number }
  /** A command for YouTube's player, or a question for YouTube (answered with `youtubeAnswer`). */
  | { type: 'youtube'; command: YouTubeCommand }
  /** A command for Bilibili's web player (`westplay_host::bilibili::Command`). */
  | { type: 'bilibili'; command: BilibiliCommand }
  /** A command for Ximalaya's web player (`westplay_host::ximalaya::Command`). */
  | { type: 'ximalaya'; command: XimalayaCommand }
  /** A command for NetEase Cloud Music's web player (`westplay_host::netease::Command`). */
  | { type: 'netease'; command: NeteaseCommand }
  /** A command for QQ Music's web player (`westplay_host::qqmusic::Command`). */
  | { type: 'qqmusic'; command: QqmusicCommand }
  /** A command for Douyin's web player (`westplay_host::douyin::Command`). */
  | { type: 'douyin'; command: DouyinCommand }
  /** A command for Hongguo's web player (`westplay_host::hongguo::Command`). */
  | { type: 'hongguo'; command: HongguoCommand }
  /** A command for Apple Music's web player (`westplay_host::apple_music::Command`). */
  | { type: 'appleMusic'; command: AppleMusicCommand }
  /** A command for Player's own player (`westplay_host::music_folder::Command`). */
  | { type: 'player'; command: PlayerCommand }
  /** What the Safari app asks of its pages (`westplay_host::safari::Command`). */
  | { type: 'safari'; command: SafariCommand }
  /** An in-game action triggered by the Phone / Freight apps (F7 assistance, hazards, garage/desktop, quick save). */
  | { type: 'gameAction'; id: number; action: GameActionKind; autoConfirm?: boolean }
  /** Requests a Freight Market snapshot refresh (optionally firing the bound Quick Save key). */
  | { type: 'refreshJobMarket'; id: number; triggerQuickSave?: boolean }

/** A Safari tab's page (`westplay_host::safari::TabState`): its address and title, whether it loads, whether it
 * can go back or forward, its icon's address, its colour at the top (a CSS colour), whether it's full screen,
 * the field pressed in it (a password's value as dots) and why it failed to load. */
export interface SafariTabState {
  url: string
  title: string
  loading: boolean
  back: boolean
  forward: boolean
  favicon?: string
  theme?: string
  /** The page's own ground (its background): what of the cab edges the page takes it. */
  ground?: string
  fullScreen: boolean
  /** The page has drawn something (its content loaded): the cab is cut open over it only then. */
  painted?: boolean
  /** `n`: which press of a field it is (a field pressed again is told again). */
  field?: { kind: string; value: string; n?: number }
  failed?: string
  /** A drop-down list pressed in the page: the cab shows its options (the browser's would be a window on the PC). */
  list?: SafariList
}

/** A page's drop-down list (`westplay_host::safari::List`): its options, the one picked (-1: none), and where it is
 * (frame pixels from the page's top left; none: not known). */
export interface SafariList {
  id: string
  options: { label: string; group?: string; disabled?: boolean }[]
  selected: number
  rect?: { x: number; y: number; width: number; height: number }
}

/** A page's dialog: `alert` (OK), `confirm` (OK or Cancel), `prompt` (text, with OK or Cancel). */
export interface SafariDialog {
  kind: 'alert' | 'confirm' | 'prompt'
  message: string
  text?: string
}

/** What the Safari app asks of its pages (`westplay_host::safari::Command`): a tab shown at a rectangle of the
 * frame (pixels; `covers`: where the cab draws over it there, its own and the mouse's), and the rest. */
export type SafariCommand =
  | {
      action: 'show'
      tab: number
      url: string
      x: number
      y: number
      width: number
      height: number
      zoom: number
      covers?: { x: number; y: number; width: number; height: number }[]
      /** The cab's appearance: the pages see it as the system's. */
      dark?: boolean
      /** Its bottom corners' rounding (frame pixels): the page cut to it. */
      radius?: number
      /** The cab's language (`tr-TR`): the pages are asked for in it. */
      language?: string
    }
  /** The cab's appearance changed: every page sees it (CSS `prefers-color-scheme`). */
  | { action: 'appearance'; dark: boolean }
  | { action: 'hide'; tab?: number }
  | { action: 'open'; tab: number; url: string }
  | { action: 'close'; tab: number }
  | { action: 'back'; tab: number }
  | { action: 'forward'; tab: number }
  | { action: 'reload'; tab: number }
  | { action: 'stop'; tab: number }
  | { action: 'type'; text: string }
  | { action: 'key'; key: 'backspace' | 'enter' }
  | { action: 'pause' }
  | { action: 'resume' }
  | { action: 'level'; level: number }
  | { action: 'answer'; tab: number; accept: boolean; text?: string }
  | { action: 'exitFullScreen'; tab: number }
  /** The option picked from the page's drop-down list (`index` left out: the list put away). */
  | { action: 'pick'; tab: number; list: string; index?: number }
  | { action: 'picture'; tab: number }
  /** The websites' data from `since` on (ms since 1970; 0: all of it). */
  | { action: 'forgetWebsites'; since?: number }

export type PlayerMediaKind = 'audio' | 'video'

/** A media item of the game's music or videos folder (`westplay_host::music_folder::Song`): its file's name,
 * media kind, and what its tags say (none on a file without them): title, artist, length (seconds; 0: not known),
 * cover (a file at `https://westplay.music-covers/`). */
export interface PlayerSong {
  file: string
  kind?: PlayerMediaKind
  title?: string
  artist?: string
  seconds: number
  cover?: string
}

export type PlayerRepeat = 'off' | 'all' | 'one'

/** What Player plays (`westplay_host::music_folder::Playback`): the file, media kind, playing/loading/ended
 * state, where and how long (seconds), options, volume (0 to 1), speed, queue index/count, optional video
 * dimensions, error code, and captured video poster. */
export interface PlayerPlayback {
  file: string
  kind?: PlayerMediaKind
  playing: boolean
  loading: boolean
  ended?: boolean
  position: number
  duration: number
  shuffle: boolean
  repeat: PlayerRepeat
  volume: number | null
  rate?: number
  index: number
  count: number
  videoWidth?: number
  videoHeight?: number
  error?: string | null
  poster?: string | null
}

/** What Player asks of its player: the folder's songs or videos (by file name, in its order) from `index`
 * (shuffled: from any when there's no index), or play on (`play` alone); playback & video surface controls. */
export type PlayerCommand =
  | { action: 'play'; files?: string[]; index?: number; shuffle?: boolean; kind?: PlayerMediaKind }
  | { action: 'pause' }
  | { action: 'stop' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'rate'; rate: number }
  | { action: 'shuffle'; on: boolean }
  | { action: 'repeat'; mode: PlayerRepeat }
  | { action: 'show'; x: number; y: number; width: number; height: number; crop?: boolean }
  | { action: 'crop'; on: boolean }
  | { action: 'hide' }

/** What the Bilibili app asks of Bilibili's web player (`westplay_host::bilibili::Command`). */
export type BilibiliCommand =
  | { action: 'start' }
  | { action: 'signIn' }
  | { action: 'signOut' }
  | { action: 'play'; video?: BilibiliVideo; page?: number; startSeconds?: number }
  | { action: 'pause' }
  | { action: 'stop' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'quality'; quality: number; isLive?: boolean }
  | { action: 'rate'; rate: number }
  | { action: 'audioOnly'; on: boolean }
  | { action: 'show'; x: number; y: number; width: number; height: number; crop?: boolean }
  | { action: 'crop'; on: boolean }
  | { action: 'hide' }
  | { action: 'ask'; id: number; question: BilibiliQuestion }

export type BilibiliQuestion =
  | {
      ask: 'search'
      query: string
      page?: number
      filter?: 'videos' | 'users' | 'bangumi' | 'live'
      order?: 'totalrank' | 'click' | 'pubdate' | 'dm'
    }
  | { ask: 'suggest'; query: string }
  | { ask: 'hotSearch' }
  | { ask: 'popular'; page?: number; freshIdx?: number }
  | { ask: 'recommend'; page?: number; freshIdx?: number }
  | { ask: 'feed'; which?: 'recommend' | 'popular' | 'dynamic'; page?: number; freshIdx?: number }
  | { ask: 'history'; cursorMax?: number; cursorViewAt?: number; cursorBusiness?: string }
  | { ask: 'watchLater' }
  | { ask: 'favorites'; mediaId?: number; isSeason?: boolean; page?: number }
  | { ask: 'myBangumi'; followType?: 0 | 1 | 2; page?: number }
  | { ask: 'channel'; mid: string; order?: 'pubdate' | 'click'; page?: number }
  | { ask: 'playlist'; bvid: string }
  | { ask: 'bangumiDetail'; seasonId?: number; epId?: number }
  | { ask: 'related'; bvid: string }
  | { ask: 'subscribe'; mid: string; on: boolean }
  | { ask: 'live'; parentAreaId?: number; page?: number }
  | { ask: 'movie'; seasonType?: number; order?: number; page?: number }

export interface BilibiliVideo {
  bvid: string
  title: string
  author: string
  mid?: string
  cid?: number
  artwork?: string | null
  duration?: number
  progress?: number
  playCount?: string
  pubdate?: string
  badge?: string
  url?: string
  roomId?: number
  isLive?: boolean
  seasonId?: number
  epId?: number
}

export interface BilibiliHotSearchItem {
  keyword: string
  showName: string
  isHot: boolean
  isNew: boolean
}

export interface BilibiliFavoriteFolder {
  id: number
  title: string
  mediaCount: number
  isCollected?: boolean
  folderType?: number
  cover?: string | null
}

export interface BilibiliBangumiEpisode {
  epId: number
  cid: number
  bvid?: string
  title: string
  longTitle?: string
  cover?: string | null
  duration: number
  badge?: string
  isPreview?: boolean
}

export interface BilibiliHistoryCursor {
  max: number
  viewAt: number
  business: string
}

export interface BilibiliMovieItem {
  seasonId: number
  title: string
  subTitle?: string
  cover?: string | null
  badge?: string
  score?: string
  indexShow?: string
  order?: string
  link?: string
  epId?: number
  progressText?: string
  lastEpId?: number
  lastEpIndex?: string
  lastTime?: number
}

export interface BilibiliLiveRoom {
  roomId: number
  uid: number
  title: string
  uname: string
  avatar?: string | null
  cover?: string | null
  areaName?: string
  parentAreaName?: string
  online?: string
  isFollowing?: boolean
}

export interface BilibiliChannel {
  mid: string
  name: string
  avatar?: string | null
  banner?: string | null
  sign?: string
  fans?: string
  videos?: string
  subscribed?: boolean | null
}

export interface BilibiliDynamicAuthor {
  mid: string
  name: string
  avatar?: string | null
  pubTime: string
  pubAction?: string | null
}

export interface BilibiliDynamicItem {
  id: string
  author: BilibiliDynamicAuthor
  desc?: string | null
  video?: BilibiliVideo | null
  origAuthor?: string | null
  origDesc?: string | null
}

export interface BilibiliVideoPage {
  cid: number
  page: number
  part: string
  duration?: number
}

export interface BilibiliQualityOption {
  quality: number
  label: string
}

export type BilibiliErrorCode =
  'offline' | 'vip_required' | 'login_required' | 'region_blocked' | 'network' | 'decode' | 'unavailable'

export interface BilibiliPlayback {
  bvid?: string | null
  title: string
  artist: string
  artwork?: string | null
  mid?: string | null
  duration: number
  position: number
  status: string
  engine?: 'mse' | 'hls' | 'mp4'
  error?: string | null
  errorCode?: BilibiliErrorCode | string | null
  quality?: number
  qualities?: BilibiliQualityOption[]
  rate?: number
  audioOnly?: boolean
  page?: number
  pages?: BilibiliVideoPage[]
  episodes?: BilibiliBangumiEpisode[]
  isLive?: boolean
  roomId?: number
  seasonId?: number
  epId?: number
  ready?: boolean
  buffering?: boolean
}

export interface BilibiliAnswers {
  videos?: BilibiliVideo[]
  dynamics?: BilibiliDynamicItem[]
  liveRooms?: BilibiliLiveRoom[]
  followingLiveRooms?: BilibiliLiveRoom[]
  movies?: BilibiliMovieItem[]
  folders?: BilibiliFavoriteFolder[]
  channels?: BilibiliChannel[]
  channel?: BilibiliChannel | null
  suggestions?: string[]
  hotSearches?: BilibiliHotSearchItem[]
  pages?: BilibiliVideoPage[]
  episodes?: BilibiliBangumiEpisode[]
  historyCursor?: BilibiliHistoryCursor | null
  mediaId?: number
  total?: number
  hasMore?: boolean
  failed?: boolean
  error?: string
}

/** What the Ximalaya app asks of Ximalaya's web player (`westplay_host::ximalaya::Command`). */
export type XimalayaCommand =
  | { action: 'start' }
  | { action: 'signIn' }
  | { action: 'signOut' }
  | { action: 'play'; track?: XimalayaTrack; requestId?: number }
  | { action: 'pause'; requestId?: number }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; seconds: number }
  | { action: 'speed'; rate: number }
  | { action: 'volume'; percent: number }
  | { action: 'ask'; id: number; question: XimalayaQuestion }

export type XimalayaQuestion =
  | { ask: 'search'; query: string; page?: number }
  | { ask: 'home' }
  | { ask: 'categories' }
  | { ask: 'recommend' }
  | { ask: 'category'; categoryId?: number; category?: string; sort?: number; page?: number }
  | { ask: 'rank'; cluster: string; categoryCode?: string; page?: number }
  | { ask: 'albumDetail'; albumId: string }
  | { ask: 'albumTracks'; albumId: string; page?: number; asc?: boolean }
  | { ask: 'hotSearch' }
  | { ask: 'userProfile' }
  | { ask: 'mySection'; section: 'subscribed' | 'listened' | 'like' | 'buy'; page?: number }
  | { ask: 'radioHome' }
  | { ask: 'radioList'; locationId: number; locationTypeId: number; categoryId: number; pageNum: number }
  | { ask: 'radioDetail'; radioId: number }
  | { ask: 'radioSchedule'; radioId: number }

export interface XimalayaTrack {
  id: string
  title: string
  artist: string
  album?: string
  albumId?: string
  artwork?: string
  duration?: number
  url?: string
  episodeNumber?: number
  playCount?: string
  isPaid?: boolean
  isFree?: boolean
  isAuthorized?: boolean
  radio?: boolean
  radioId?: number
}

export interface XimalayaAlbum {
  id: string
  title: string
  artist: string
  artwork?: string
  description?: string
  episodeCount?: number
  playCount?: string
  tag?: string
  category?: string
  completed?: boolean
  isPaid?: boolean
  vipType?: number
}

export interface XimalayaCategory {
  id: number
  name: string
  code: string
  group?: string
}

export interface XimalayaUser {
  uid?: string
  nickname: string
  avatar?: string
  isVip?: boolean
}

export interface XimalayaPlayback {
  title: string
  artist: string
  artwork?: string
  duration: number
  position: number
  status: string
  owner?: 'ximalaya' | 'radio'
  trackId?: string
  albumId?: string
  isSample?: boolean
  radioId?: number
  isLive?: boolean
  requestId?: number
  error?: string | null
}

export interface XimalayaAnswers {
  failed?: boolean
  error?: string
  tracks?: XimalayaTrack[]
  albums?: XimalayaAlbum[]
  album?: XimalayaAlbum
  riseAlbums?: XimalayaAlbum[]
  categories?: XimalayaCategory[]
  hotWords?: string[]
  user?: XimalayaUser
  totalCount?: number
  page?: number
  maxPage?: number
  needLogin?: boolean
  radio?: { kind: string; data: unknown }
}

/** What the NetEase Cloud Music app asks of NetEase's web player (`westplay_host::netease::Command`). */
export type NeteaseCommand =
  | { action: 'start' }
  | { action: 'signIn' }
  | { action: 'signOut' }
  | { action: 'play'; track?: NeteaseTrack }
  | { action: 'pause' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'ask'; id: number; question: NeteaseQuestion }

export type NeteaseQuestion =
  | { ask: 'search'; query: string }
  | { ask: 'recommend' }
  | { ask: 'top' }
  | { ask: 'chart'; id: string }
  | { ask: 'userPlaylists' }
  | { ask: 'playlistTracks'; playlistId: string }
  | { ask: 'userRadios' }
  | { ask: 'radioPrograms'; radioId: string }
  | { ask: 'userArtists' }
  | { ask: 'artistSongs'; artistId: string }
  | { ask: 'lyrics'; id: string }

export interface NeteasePlaylist {
  id: string
  name: string
  coverImgUrl?: string
  trackCount: number
  playCount?: number
  subscribed?: boolean
}

export interface NeteaseRadio {
  id: string
  name: string
  picUrl?: string
  djName?: string
  programCount: number
  subCount?: number
}

export interface NeteaseArtist {
  id: string
  name: string
  picUrl?: string
  albumSize?: number
  musicSize?: number
}

export interface NeteaseTrack {
  id: string
  title: string
  artist: string
  album?: string
  artwork?: string
  duration?: number
  url?: string
  fee?: number
  playable?: boolean
}

export interface NeteasePlayback {
  title: string
  artist: string
  artwork?: string
  duration: number
  position: number
  status: string
  trackId?: string
  error?: string
}

export interface NeteaseAnswers {
  songs?: NeteaseTrack[]
  playlists?: NeteasePlaylist[]
  radios?: NeteaseRadio[]
  artists?: NeteaseArtist[]
  lyric?: string
}

/** What the QQ Music app asks of QQ Music's web player (`westplay_host::qqmusic::Command`). */
export type QqmusicCommand =
  | { action: 'start' }
  | { action: 'signIn' }
  | { action: 'signOut' }
  | { action: 'play'; track?: QqmusicTrack }
  | { action: 'pause' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'ask'; id: number; question: QqmusicQuestion }

export type QqmusicQuestion =
  | { ask: 'search'; query: string }
  | { ask: 'recommend' }
  | { ask: 'chart'; id: string }
  | { ask: 'userPlaylists' }
  | { ask: 'playlistTracks'; playlistId: string }
  | { ask: 'radios' }
  | { ask: 'radioSongs'; radioId: string }
  | { ask: 'userArtists' }
  | { ask: 'artistSongs'; artistId: string }
  | { ask: 'lyrics'; id: string; songId?: string }

export interface QqmusicPlaylist {
  id: string
  name: string
  coverImgUrl?: string
  trackCount: number
  playCount?: number
  subscribed?: boolean
}

export interface QqmusicRadio {
  id: string
  name: string
  picUrl?: string
  djName?: string
  programCount: number
  subCount?: number
}

export interface QqmusicArtist {
  id: string
  name: string
  picUrl?: string
  albumSize?: number
  musicSize?: number
}

export interface QqmusicTrack {
  id: string
  songId?: string
  mediaMid?: string
  title: string
  artist: string
  album?: string
  artwork?: string
  duration?: number
  url?: string
  payPlay?: number
  playable?: boolean
}

export interface QqmusicPlayback {
  title: string
  artist: string
  artwork?: string
  duration: number
  position: number
  status: string
  trackId?: string
  error?: string
}

export interface QqmusicAnswers {
  songs?: QqmusicTrack[]
  playlists?: QqmusicPlaylist[]
  radios?: QqmusicRadio[]
  artists?: QqmusicArtist[]
  lyric?: string
}

/** What the Douyin app asks of Douyin's web player (`westplay_host::douyin::Command`). */
export type DouyinCommand =
  | { action: 'start'; autoPlay?: boolean }
  | { action: 'signIn' }
  | { action: 'signOut' }
  | { action: 'play'; video?: DouyinVideo; index?: number; source?: string; queueIds?: string[] }
  | { action: 'pause' }
  | { action: 'toggle' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'mute'; muted: boolean }
  | { action: 'rate'; rate: number }
  | { action: 'autoScroll'; on: boolean }
  | { action: 'channel'; channel: string }
  | { action: 'refresh'; channel?: string }
  | { action: 'like'; id?: string }
  | { action: 'collect'; id?: string }
  | { action: 'show'; x: number; y: number; width: number; height: number; crop?: boolean }
  | { action: 'crop'; on: boolean }
  | { action: 'hide' }
  | { action: 'ask'; id: number; question: DouyinQuestion }

export type DouyinQuestion = { ask: 'feed'; channel?: string } | { ask: 'search'; query: string } | { ask: 'profile' }

export interface DouyinVideo {
  id: string
  title: string
  author: string
  avatar?: string
  artwork?: string
  duration?: number
  url?: string
  liked?: boolean
  collected?: boolean
  likes?: number
  comments?: number
  collects?: number
  shares?: number
  music?: string
  width?: number
  height?: number
  channel?: string
  isLive?: boolean
}

export interface DouyinPlayback {
  id?: string
  title: string
  artist: string
  author?: string
  avatar?: string
  artwork?: string
  duration: number
  position: number
  status: string
  liked?: boolean
  collected?: boolean
  likes?: number
  comments?: number
  music?: string
  rate?: number
  muted?: boolean
  autoScroll?: boolean
  buffering?: boolean
  hostReady?: boolean
  isVertical?: boolean
  channel?: string
  queueSource?: string
  error?: string
}

export interface DouyinAnswers {
  videos?: DouyinVideo[]
  channel?: string
}

/** What the Hongguo app asks of Hongguo's web player (`westplay_host::hongguo::Command`). */
export type HongguoCommand =
  | { action: 'start' }
  | { action: 'signIn' }
  | { action: 'signOut' }
  | { action: 'play'; drama?: HongguoDrama; episode?: number; vid?: string }
  | { action: 'pause' }
  | { action: 'stop' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'selectEpisode'; episode: number; vid?: string }
  | { action: 'setSpeed'; speed: number }
  | { action: 'setAutoNext'; on: boolean }
  | { action: 'toggleAutoNext' }
  | { action: 'show'; x: number; y: number; width: number; height: number; crop?: boolean }
  | { action: 'crop'; on: boolean }
  | { action: 'hide' }
  | { action: 'ask'; id: number; question: HongguoQuestion }

export type HongguoQuestion =
  | { ask: 'home' }
  | { ask: 'feed'; cursor?: string; sessionId?: string; shownEntryIds?: string[] }
  | { ask: 'category'; contentType?: string; slug?: string; page?: number }
  | { ask: 'rank'; kind?: string; page?: number }
  | { ask: 'search'; query: string }
  | { ask: 'suggest'; query: string }
  | { ask: 'detail'; dramaId: string }
  | { ask: 'catalog' }
  | { ask: 'featured' }
  | { ask: 'episodes'; dramaId: string }

export interface HongguoCelebrity {
  id?: string
  name: string
  role?: string
  avatar?: string
}

export interface HongguoDrama {
  id: string
  title: string
  category?: string
  tags?: string[]
  author?: string
  cover?: string
  backdrop?: string
  titleArt?: string
  totalEpisodes: number
  accessibleEpisodes?: number
  episodeText?: string
  synopsis?: string
  heatText?: string
  scoreText?: string
  favoriteText?: string
  likeText?: string
  rank?: number
  statusTags?: string[]
  genre?: string
  vidList?: string[]
  entryId?: string
  sessionId?: string
}

export interface HongguoHomeSection {
  tabType: string
  tabName: string
  dramas: HongguoDrama[]
}

export interface HongguoCategorySelector {
  id: string
  name: string
}

export interface HongguoDramaDetail {
  drama: HongguoDrama
  celebrities: HongguoCelebrity[]
  vidList: string[]
  accessibleEpisodes: number
  favoriteCount?: string
  likeCount?: string
  reviewCount?: string
  recordNumber?: string
  recommendations: HongguoDrama[]
}

export interface HongguoEpisode {
  episode: number
  vid?: string
  title: string
  duration?: number
  accessible?: boolean
}

export interface HongguoPlayback {
  dramaId?: string
  vid?: string
  title: string
  dramaTitle?: string
  artist?: string
  author?: string
  episodeTitle?: string
  episode?: number
  episodeNumber?: number
  totalEpisodes?: number
  accessibleEpisodes?: number
  artwork?: string
  duration: number
  position: number
  status: string
  speed?: number
  autoNext?: boolean
  error?: string
}

export interface HongguoAnswers {
  banners?: HongguoDrama[]
  sections?: HongguoHomeSection[]
  dramas?: HongguoDrama[]
  selectors?: HongguoCategorySelector[]
  detail?: HongguoDramaDetail
  episodes?: HongguoEpisode[]
  suggestions?: string[]
  updatedText?: string
  sessionId?: string
  nextCursor?: string
  pageNum?: number
  totalPages?: number
  total?: number
  hasMore?: boolean
  failed?: boolean
  error?: string
}

/** What the Music app asks of Apple Music's web player (`westplay_host::apple_music::Command`), run hidden by
 * the host: its sign-in (MusicKit's own window, on the PC), a question (answered with `appleMusicAnswer` and
 * the same `id`), and the player's controls. Ids are Apple Music's type and its own id: `albums:1440…`. */
export type AppleMusicCommand =
  /** Run (hidden), saying whether it's signed in (the Music app opened). */
  | { action: 'start' }
  | { action: 'signIn' }
  | { action: 'signOut' }
  | { action: 'ask'; id: number; question: AppleMusicQuestion }
  /** An album, playlist, station, artist or song (`id`), or a list of songs (`songs`), from `index` (or `songId`),
   * optionally at `position` seconds and with `repeat`; with neither `id` nor `songs`, play on. */
  | {
      action: 'play'
      id?: string
      songs?: string[]
      index?: number
      shuffle?: boolean
      position?: number
      repeat?: AppleMusicRepeat
      songId?: string
    }
  | { action: 'pause' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'shuffle'; on: boolean }
  | { action: 'repeat'; mode: AppleMusicRepeat }
  /** A song of the queue, `offset` songs on. */
  | { action: 'jump'; offset: number }
  | { action: 'favorite'; id: string; on: boolean }
  | { action: 'add'; id: string }

export type AppleMusicRepeat = 'off' | 'all' | 'one'
export type AppleMusicShelf = 'recent' | 'playlists' | 'artists' | 'albums' | 'songs'

/** A card or row: what it is, its name, who it's by (an album's artist, a playlist's curator, a station's
 * tagline), Apple's editors' note, its cover (and a wide picture, Apple's editors' own) and the cover's
 * colour. */
export interface AppleMusicItem {
  id: string
  /** A folder: of the Library's playlists. */
  kind: 'album' | 'playlist' | 'artist' | 'station' | 'song' | 'curator' | 'folder'
  name: string
  by: string
  note: string
  image: string | null
  wide: string | null
  color: string
  explicit: boolean
  /** A live station (Apple Music 1…). */
  live: boolean
  /** A big card's label ("UPDATED PLAYLIST"). */
  label?: string
  /** A favourite (the Library's lists say). */
  favorite?: boolean
}

export interface AppleMusicTrack {
  id: string
  name: string
  artist: string
  album: string
  albumId: string | null
  artistId: string | null
  image: string | null
  color: string
  /** Seconds. */
  duration: number
  explicit: boolean
  /** Its number on its album. */
  number: number | null
  /** A favourite (Apple Music says, signed in, for the song playing). */
  favorite?: boolean
}

export interface AppleMusicSection {
  title: string
  /** Big cards with the editors' pictures, Home's Top Picks, a shelf of covers, what was played lately, or songs. */
  style: 'hero' | 'picks' | 'shelf' | 'recent' | 'songs'
  items: AppleMusicItem[]
  songs: AppleMusicTrack[]
}

/** Home, New, Radio or a category's page. */
export interface AppleMusicPage {
  sections: AppleMusicSection[]
}

export interface AppleMusicCollection {
  item: AppleMusicItem
  description: string
  genre: string
  year: number | null
  tracks: AppleMusicTrack[]
}

export interface AppleMusicArtist {
  item: AppleMusicItem
  top: AppleMusicTrack[]
  sections: AppleMusicSection[]
}

export interface AppleMusicResults {
  top: AppleMusicItem[]
  songs: AppleMusicTrack[]
  artists: AppleMusicItem[]
  albums: AppleMusicItem[]
  playlists: AppleMusicItem[]
  stations: AppleMusicItem[]
}

export interface AppleMusicLibrary {
  items: AppleMusicItem[]
  songs: AppleMusicTrack[]
  /** The sorts the list has (Apple Music's own, named in the cab's language; a playlist's unnamed: the cab
   * names them), and the one it's in. */
  sorts: { id: string; label: string }[]
  sort: string | null
}

/** What the Music app asks Apple Music: Home (signed in), New, Radio, Search's categories, a category's page,
 * a search, an album's or playlist's page, an artist's, a list of the Library. */
export type AppleMusicQuestion =
  | { ask: 'home' }
  | { ask: 'new' }
  | { ask: 'radio' }
  | { ask: 'browse' }
  | { ask: 'curator'; id: string }
  | { ask: 'search'; query: string }
  | { ask: 'collection'; id: string }
  | { ask: 'artist'; id: string }
  | { ask: 'library'; shelf: AppleMusicShelf; sort?: string; folder?: string; language?: string }
  | { ask: 'lyrics'; id: string }
  | { ask: 'station'; id: string; language?: string }

export interface AppleMusicAnswers {
  home: AppleMusicPage
  new: AppleMusicPage
  radio: AppleMusicPage
  browse: AppleMusicItem[]
  curator: AppleMusicPage
  search: AppleMusicResults
  collection: AppleMusicCollection
  artist: AppleMusicArtist
  library: AppleMusicLibrary
  lyrics: Lyrics
  station: AppleMusicItem
}

/** A song's words, as answered by the music services (`westplay_host::lyrics::Lyrics`): line by line with
 * when each is sung (`synced`; seconds, `end` 0: until the next), where a stanza starts, where they're from,
 * their colours, and whether they're written right to left. No lines: no words for the song. */
export interface Lyrics {
  synced: boolean
  lines: { start: number; end: number; text: string; stanza?: boolean }[]
  provider?: string
  writers?: string[]
  colors?: { background: string; text: string; highlight: string }
  rtl?: boolean
}

/** What Apple Music plays: the song, where from (as the app asked for it), how far (seconds), whether it's
 * the song's 90-second preview (signed out, or no subscription), the options, the volume and what's next. */
export interface AppleMusicPlayback {
  track: AppleMusicTrack | null
  context: { id: string; name: string; kind: AppleMusicItem['kind'] } | null
  playing: boolean
  /** Playing as asked, its sound not come yet (loading, waiting for its stream, seeking): its time still. */
  loading?: boolean
  position: number
  duration: number
  preview: boolean
  shuffle: boolean
  repeat: AppleMusicRepeat
  /** The player's volume, 0 to 1. */
  volume: number | null
  /** Current track's index in MusicKit's queue (for resuming from the same place). */
  queueIndex?: number
  next: AppleMusicTrack[]
}

/** What the YouTube app asks of YouTube's player (hidden, under the page) or of YouTube (`westplay_host::
 * youtube::Command`). `show` places the video, in the frame's pixels. */
export type YouTubeCommand =
  | { action: 'load'; video: string; start?: number }
  | { action: 'play' }
  | { action: 'pause' }
  | { action: 'seek'; seconds: number }
  | { action: 'volume'; percent: number }
  | { action: 'captions'; track: string | null }
  | { action: 'quality'; quality: string }
  | { action: 'rate'; rate: number }
  | { action: 'audioTrack'; id: string }
  | { action: 'stableVolume'; on: boolean }
  | { action: 'voiceBoost'; on: boolean }
  | { action: 'show'; x: number; y: number; width: number; height: number; crop?: boolean }
  | { action: 'hide' }
  | { action: 'close' }
  | { action: 'language'; code: string }
  | { action: 'search'; id: number; query: string; more?: string; filter?: 'channels' | 'playlists' }
  | { action: 'playlist'; id: number; playlist: string; more?: string }
  | { action: 'channel'; id: number; channel: string; more?: string }
  | { action: 'subscribe'; id: number; channel: string; on: boolean }
  | { action: 'suggest'; id: number; query: string }
  | { action: 'related'; id: number; video: string }
  | { action: 'feed'; id: number; which: 'home' | 'subscriptions'; more?: string }
  | { action: 'signIn' }
  | { action: 'signOut' }

/** How YouTube's player plays. `state`: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued. */
export interface YouTubeState {
  video: string | null
  title: string
  author: string
  live: boolean
  state: number
  /** Seconds. */
  time: number
  duration: number
  volume: number
  ad: boolean
  /** The video's captions (YouTube's id for each: `.en`, `a.en` automatic) and the one shown (`null`: none). */
  captions: { track: string; name: string }[]
  caption: string | null
  /** The qualities the video has, best first (`hd1080`, "1080p60"); the one chosen (`auto`: YouTube's own
   * choice), and the one playing ("720p"). */
  qualities: { quality: string; label: string }[]
  quality: string
  qualityLabel: string
  /** The speeds it can play at and the one it plays at; its audio tracks (none: only its own) and the one
   * playing; YouTube's Stable volume and Voice boost (`null`: the video doesn't offer it). */
  rates: number[]
  rate: number
  audioTracks: { id: string; name: string; original: boolean }[]
  audioTrack: string | null
  stableVolume: boolean | null
  voiceBoost: boolean | null
}

/** A video as the YouTube app lists it; its texts are YouTube's own, in the cabin's language. */
export interface YouTubeVideo {
  video: string
  title: string
  channel: string
  avatar: string | null
  thumbnail: string | null
  /** "13:34"; empty for a live video. */
  duration: string
  /** "17K", "14 Mn" */
  views: string
  /** "2 days ago" */
  age: string
  live: boolean
  /** Its channel's id, to open the channel (absent: not known). */
  channelId?: string
}

/** A channel; its texts are YouTube's ("@LofiGirl", "15.8M subscribers", "468 videos"). */
export interface YouTubeChannel {
  channel: string
  name: string
  avatar: string | null
  banner: string | null
  handle: string
  subscribers: string
  videos: string
  /** Whether the signed-in player is subscribed (`null`: not signed in, or not known). */
  subscribed?: boolean | null
}

/** A playlist; its texts are YouTube's ("13 videos", "2M views"). In a search, `after`: how many of the
 * search's videos come before it. */
export interface YouTubePlaylist {
  playlist: string
  title: string
  channel: string
  channelId?: string
  thumbnail: string | null
  count: string
  views: string
  after: number
}

/** YouTube's answer: videos (and the token for more), suggestions, or that it didn't answer. */
export interface YouTubeAnswer {
  videos?: YouTubeVideo[]
  more?: string | null
  suggestions?: string[]
  /** Channels a search found; the channel a channel's page is. */
  channels?: YouTubeChannel[]
  channel?: YouTubeChannel | null
  /** Playlists a search found; the playlist a playlist's page is. */
  playlists?: YouTubePlaylist[]
  playlist?: YouTubePlaylist | null
  failed?: boolean
}

/** Text typed, or a key with a meaning of its own. */
export type TypedEvent = { text: string } | { key: 'backspace' | 'wordBackspace' | 'enter' | 'escape' }

/** Whether the player's own keyboard types into the field selected: no field selected (`off`), typing, or
 * the keys the game's (`paused`: the truck moved, or the field was selected while it moved). */
export type TypingState = 'off' | 'typing' | 'paused'

/** One ordered target on the game's GPS route (intermediate stop or final destination). */
export interface RouteTargetInfo {
  /** Map node uid in lowercase hex (matches `Destination.node` / `Destination.also`). */
  uid: string
  /** World coordinates `[x, z]` in game metres. */
  position: [number, number]
  /** Matched node index along `route.nodes`, or `null` if off the road node list. */
  nodeIndex: number | null
  /** True when this target is an active freight job's destination (cannot be moved or deleted). */
  locked: boolean
}

/** What the page asks of the game's route: a stop added (before a job's destination), the route to a place
 * alone (not on a job), no more stops, or replacing the ordered stops list (`setStops`). */
export type RouteAction = 'addStop' | 'go' | 'end' | 'setStops'

/** A route WestPlay planned (crates/host planner.rs): what it's planned for, its length (metres) and time
 * (seconds), both on the map's ground (the page gives them in the game's scale), and its line through its
 * map nodes (`[x, z]`, metres). */
export interface PlannedRoute {
  plan: 'fastest' | 'shortest' | 'smallRoads' | 'other'
  length: number
  seconds: number
  gameLength?: number
  gameSeconds?: number
  line: [number, number][]
}

/** How the game answered: done, or why not (`noAnswer`: no game to ask, or it didn't answer in time;
 * `elevated`: the game runs as administrator, so WestPlay can't see its route, a `followed` answer's). */
export type RouteAnswer =
  'done' | 'alreadyThere' | 'onJob' | 'full' | 'noSuchNode' | 'unsupported' | 'unexpected' | 'noAnswer' | 'elevated'

interface WebViewBridge {
  addEventListener(type: 'message', listener: (event: { data: HostMessage }) => void): void
  removeEventListener(type: 'message', listener: (event: { data: HostMessage }) => void): void
  postMessage(message: PageMessage): void
}

declare global {
  interface Window {
    chrome?: { webview?: WebViewBridge }
  }
}

/** The cabin page as a live demo in the companion's onboarding (`cabin.html?demo`): never the host's page,
 * even inside a WebView2 (the companion's own). See cabin/demo.ts. */
export const IS_DEMO = typeof location !== 'undefined' && new URLSearchParams(location.search).has('demo')

/** Whether the page runs inside the WestPlay host (and not in a plain browser preview, nor as the demo). */
export function isInHost(): boolean {
  return !IS_DEMO && typeof window !== 'undefined' && window.chrome?.webview !== undefined
}

/**
 * Calls `listener` for every host message. Returns the unsubscribe function.
 *
 * Subscribing also tells the host the page is ready, so it sends the current state again: anything it
 * sent before this page (re)loaded was lost, and some state (like the truck) is only sent on change.
 */
export function subscribeHostMessages(listener: (message: HostMessage) => void): () => void {
  const webview = typeof window !== 'undefined' ? window.chrome?.webview : undefined
  if (!webview) return () => {}
  const generations = new MediaGenerations()
  mediaGenerations = generations
  const onMessage = (event: { data: HostMessage & { generation?: number } }) => {
    if (generations.accept(event.data)) listener(event.data)
  }
  webview.addEventListener('message', onMessage)
  webview.postMessage({ type: 'ready' })
  return () => webview.removeEventListener('message', onMessage)
}

let mediaGenerations = new MediaGenerations()
let automaticMediaDepth = 0
/** Safari participates in playback intent, but has its own tab lifecycle instead of idle-media generations. */
export type PlaybackApp = MediaApp | 'safari'
const mediaIntents = new Set<(app: PlaybackApp, action: string) => void>()

/** Marks only the synchronous command; delayed fades wrap their actual pause/play callback. */
export function automaticMediaCommand(action: () => void): void {
  automaticMediaDepth++
  try {
    action()
  } finally {
    automaticMediaDepth--
  }
}

export function subscribeMediaIntent(listener: (app: PlaybackApp, action: string) => void): () => void {
  mediaIntents.add(listener)
  return () => mediaIntents.delete(listener)
}

/** Actual playback can start inside a web page without a cab command (Safari's own video controls). */
export function notifyPlaybackStarted(name: string): void {
  const app = name === 'safari' ? 'safari' : mediaApp(name === 'apple music' ? 'appleMusic' : name)
  if (app) for (const listener of mediaIntents) listener(app, 'started')
}

/** Sends a message to the host (nothing happens in a plain browser preview). */
export function postToHost(message: PageMessage): void {
  const app = mediaApp(message.type)
  const playbackApp = app ?? (message.type === 'safari' ? 'safari' : undefined)
  if (playbackApp && 'command' in message) {
    const action = message.command.action
    if (
      !automaticMediaDepth &&
      ['pause', 'stop', 'close', 'play', 'resume', 'load', 'next', 'previous', 'signOut', 'selectEpisode'].includes(
        action,
      )
    ) {
      for (const listener of mediaIntents) listener(playbackApp, action)
    }
  }
  if (app && 'command' in message) {
    const generation = mediaGenerations.generation(app)
    const stamped = generation === undefined ? message : { ...message, generation }
    window.chrome?.webview?.postMessage(stamped)
    return
  }
  window.chrome?.webview?.postMessage(message)
}

/** A truck with no identity (the SDK reports empty strings when there is no truck). */
export function hasTruck(truck: TruckInfo | null): truck is TruckInfo {
  return truck !== null && truck.brandId !== ''
}

/** Lane advice, from actual truck-permitted prefab connections, left to right in travel direction. */
export type LaneDirection = 'straight' | 'left' | 'right' | 'slight-left' | 'slight-right' | 'u-turn'
export interface LaneHint {
  node: number
  start: number
  end: number
  lanes: { directions: LaneDirection[]; recommended: boolean }[]
}

/** An upcoming speed-limit transition along the active navigation route. */
export interface SpeedLimitChange {
  span: number
  t: number
  x: number
  z: number
  limitMps: number
  nativeValue: number
  nativeMph: boolean
}
