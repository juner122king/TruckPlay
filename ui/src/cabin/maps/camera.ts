/**
 * The driving camera: follows the truck smoothly between telemetry updates (~20 a second), heading up,
 * with the map's rotation damped so it never twitches, and zoomed out as the truck speeds up.
 */

import type { Guidance, TurnKind } from './guidance'

export interface TruckSample {
  /** When it arrived, ms (performance.now()). */
  time: number
  x: number
  /** How high it is in the game, metres. */
  y: number
  z: number
  /** Turns, counter-clockwise from north (the game's telemetry). */
  heading: number
  /** m/s */
  speed: number
}

/** How far behind the latest sample the camera runs, so it always has two samples to move between. */
export const FOLLOW_DELAY_MS = 70

/** The truck's compass bearing in degrees (clockwise from north, as MapLibre's), from its heading. */
export function bearingOf(heading: number): number {
  return ((((1 - heading) * 360) % 360) + 360) % 360
}

/** The signed difference `to - from` between two bearings, -180..180. */
export function bearingDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180
}

/** The truck at `time`, between the samples around it (the last one if `time` is past it). */
export function truckAt(samples: readonly TruckSample[], time: number): TruckSample | null {
  if (samples.length === 0) return null
  const last = samples[samples.length - 1]
  if (time >= last.time) return last
  for (let i = samples.length - 1; i > 0; i--) {
    const a = samples[i - 1]
    const b = samples[i]
    if (time >= a.time) {
      const t = b.time === a.time ? 1 : (time - a.time) / (b.time - a.time)
      const lerp = (u: number, v: number) => u + (v - u) * t
      // Turn the short way round.
      const turn = ((((b.heading - a.heading) % 1) + 1.5) % 1) - 0.5
      return {
        time,
        x: lerp(a.x, b.x),
        y: lerp(a.y, b.y),
        z: lerp(a.z, b.z),
        heading: (((a.heading + turn * t) % 1) + 1) % 1,
        speed: lerp(a.speed, b.speed),
      }
    }
  }
  return samples[0]
}

export function smoothstep(t: number): number {
  const u = Math.min(1, Math.max(0, t))
  return u * u * (3 - 2 * u)
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Allowed MapLibre zoom bounds for the driving camera. */
export const MIN_CAMERA_ZOOM = 9
export const MAX_CAMERA_ZOOM = 19.5

/** Zoom for a speed (Dashboard baseline): close in town, wider on motorways while keeping 3D roads raised (> 15.5). */
export function zoomForSpeed(speed: number): number {
  const kmh = Number.isFinite(speed) ? Math.abs(speed) * 3.6 : 0
  const eased = smoothstep((kmh - 15) / 80)
  return 17.2 - eased * 1.6
}

/** How strongly the standalone Maps app's camera reacts to speed and junctions. */
export const MAP_ZOOM_INTENSITIES = ['gentle', 'standard', 'dynamic'] as const
export type MapZoomIntensity = (typeof MAP_ZOOM_INTENSITIES)[number]

export function isMapZoomIntensity(value: unknown): value is MapZoomIntensity {
  return typeof value === 'string' && (MAP_ZOOM_INTENSITIES as readonly string[]).includes(value)
}

/** Overall HUD UI scale presets for the standalone Maps app. */
export const MAP_UI_SIZES = ['standard', 'large', 'xlarge'] as const
export type MapUiSize = (typeof MAP_UI_SIZES)[number]

export const MAP_UI_SCALE: Record<MapUiSize, number> = {
  standard: 1,
  large: 1.15,
  xlarge: 1.3,
}

export function isMapUiSize(value: unknown): value is MapUiSize {
  return typeof value === 'string' && (MAP_UI_SIZES as readonly string[]).includes(value)
}

export function mapUiScaleOf(size: MapUiSize): number {
  return MAP_UI_SCALE[size]
}

/** Driving camera perspective modes in the standalone Maps app: 3D tilted chase, 2D heading-up, 2D north-up. */
export const MAP_CAMERA_MODES = ['3d-heading', '2d-heading', '2d-north'] as const
export type MapCameraMode = (typeof MAP_CAMERA_MODES)[number]

export function isMapCameraMode(value: unknown): value is MapCameraMode {
  return typeof value === 'string' && (MAP_CAMERA_MODES as readonly string[]).includes(value)
}

export function nextCameraMode(mode: MapCameraMode): MapCameraMode {
  const index = MAP_CAMERA_MODES.indexOf(mode)
  return MAP_CAMERA_MODES[(index + 1) % MAP_CAMERA_MODES.length]
}

export interface DynamicCameraSettings {
  autoZoom: boolean
  intensity: MapZoomIntensity
  junctionZoom: boolean
}

export interface CameraTarget {
  zoom: number
  pitch: number
}

/** Road environment signals from telemetry for city vs motorway viewport adaptation. */
export interface RoadContext {
  /** Game world local map scale (`telemetry.localScale`: ~3 in cities/depots, 15..20 on highways). */
  localScale?: number
  /** Current road speed limit in m/s (`telemetry.navigationSpeedLimit`, 0 when unknown). */
  speedLimit?: number
}

/** Unobstructed viewport dimensions in container CSS pixels. */
export interface ViewportMetrics {
  width: number
  height: number
  leftOcc: number
  rightOcc: number
}

/** Guidance fields consumed by the dynamic camera. */
export type CameraGuidance = Pick<Guidance, 'step' | 'distance'> & { then?: Guidance['then'] }

/** Optional situational context for `navigationCameraFor` / `navSpeedZoom`. */
export interface NavigationCameraContext {
  road?: RoadContext | null
  viewport?: ViewportMetrics | null
  cameraMode?: MapCameraMode
  /** Pre-computed junction focus weight (0..1) from `DynamicZoomController` (with TTC ratchet & hold). */
  junctionWeight?: number
}

/** Fixed baseline zoom when dynamic speed view is turned off in the Maps app. */
export const FIXED_FOLLOW_ZOOM = 16.6
/** Default driving tilt (degrees) used by the Dashboard and when dynamic view is off. */
export const BASE_FOLLOW_PITCH = 52
/** Upper tilt clamp (degrees) to keep horizon framing safely inside MapLibre's 70° maxPitch. */
const MAX_FOLLOW_PITCH = 64
/** Minimum 3D auto-zoom before perspective/viewport/manual adjustments (above corridor marker threshold 13.5). */
export const AUTO_ZOOM_MIN_3D = 13.6

/** Truck-calibrated speed curve: core 12..95 km/h covers ETS2 cruising, 95..125 km/h extends ATS interstates. */
const NAV_MIN_KMH = 12
const NAV_CORE_MAX_KMH = 95
const NAV_EXTRA_MAX_KMH = 125

/** Highway road-context zoom expansion while moving (m/s speed fades in between 15 and 40 km/h). */
const HIGHWAY_MOVING_BIAS = 0.18
/** Long-stretch cruise expansion thresholds (km/h and physical metres to next maneuver). */
const CRUISE_MIN_KMH = 55
const CRUISE_FULL_KMH = 85
const CRUISE_CLEAR_START_M = 650
const CRUISE_CLEAR_FULL_M = 1400

/** Speed-adaptive TTC junction approach window (clamped to physical metres). */
const JUNCTION_TTC_START_S = 12
const JUNCTION_TTC_FULL_S = 2.5
const JUNCTION_START_MIN_M = 140
const JUNCTION_START_MAX_M = 480
const JUNCTION_FULL_MIN_M = 35
const JUNCTION_FULL_MAX_M = 100

/** Two-stage arrival framing: broad flag/entrance preview (450m -> 110m), then overhead yard close-up (110m -> 25m). */
const ARRIVAL_PREVIEW_START_M = 450
const ARRIVAL_YARD_START_M = 110
const ARRIVAL_YARD_FULL_M = 25

/** Reference cabin viewport dimensions for responsive zoom compensation. */
const REF_VIEWPORT_HEIGHT = 720
const REF_CORRIDOR_WIDTH = 680

interface IntensityProfile {
  lowZoom: number
  highZoom: number
  extraHighExpand: number
  cruiseExpand: number
  lowPitch: number
  highPitch: number
  cruisePitchBoost: number
  junctionZoom: number
  junctionPitch: number
}

const INTENSITY_PROFILES: Record<MapZoomIntensity, IntensityProfile> = {
  gentle: {
    lowZoom: 17.3,
    highZoom: 15.7,
    extraHighExpand: 0.15,
    cruiseExpand: 0.2,
    lowPitch: 49,
    highPitch: 56,
    cruisePitchBoost: 1.5,
    junctionZoom: 17.6,
    junctionPitch: 44,
  },
  standard: {
    lowZoom: 17.5,
    highZoom: 15.15,
    extraHighExpand: 0.25,
    cruiseExpand: 0.35,
    lowPitch: 46,
    highPitch: 59,
    cruisePitchBoost: 2.5,
    junctionZoom: 17.85,
    junctionPitch: 41,
  },
  dynamic: {
    lowZoom: 17.8,
    highZoom: 14.5,
    extraHighExpand: 0.35,
    cruiseExpand: 0.5,
    lowPitch: 43,
    highPitch: 62,
    cruisePitchBoost: 3.0,
    junctionZoom: 18.1,
    junctionPitch: 38,
  },
}

function speedKmhOf(speed: number): number {
  return Number.isFinite(speed) ? Math.abs(speed) * 3.6 : 0
}

function speedFactor(speed: number): number {
  return smoothstep((speedKmhOf(speed) - NAV_MIN_KMH) / (NAV_CORE_MAX_KMH - NAV_MIN_KMH))
}

function extraHighSpeedFactor(speed: number): number {
  return smoothstep((speedKmhOf(speed) - NAV_CORE_MAX_KMH) / (NAV_EXTRA_MAX_KMH - NAV_CORE_MAX_KMH))
}

/**
 * Estimates how open/highway-like the current road is (0 = city/depot, 1 = open motorway) from
 * `localScale` and road `speedLimit`, falling back smoothly to current speed when metadata is absent.
 */
export function highwayFactorOf(road: RoadContext | null | undefined, speed: number): number {
  const scale = road?.localScale
  const limit = road?.speedLimit
  const hasScale = typeof scale === 'number' && Number.isFinite(scale) && scale > 0
  const hasLimit = typeof limit === 'number' && Number.isFinite(limit) && limit > 0
  const scaleFactor = hasScale ? smoothstep((scale - 4) / 8) : 0
  const limitFactor = hasLimit ? smoothstep((limit * 3.6 - 55) / 30) : 0
  if (hasScale && hasLimit) return 0.65 * scaleFactor + 0.35 * limitFactor
  if (hasScale) return scaleFactor
  if (hasLimit) return limitFactor
  return smoothstep((speedKmhOf(speed) - 55) / 35)
}

/** How strongly to expand the viewport on long, uninterrupted open-road cruise stretches (0..1). */
export function cruiseExpansionFactor(
  speed: number,
  road: RoadContext | null | undefined,
  guidance: CameraGuidance | null | undefined,
): number {
  const speedReady = smoothstep((speedKmhOf(speed) - CRUISE_MIN_KMH) / (CRUISE_FULL_KMH - CRUISE_MIN_KMH))
  if (speedReady <= 0) return 0
  const highway = highwayFactorOf(road, speed)
  if (highway <= 0) return 0
  let routeClear = 1
  if (guidance && Number.isFinite(guidance.distance)) {
    const isStraight = guidance.step.kind === 'turn' && guidance.step.maneuver.turn === 'straight'
    if (!isStraight) {
      routeClear = smoothstep((guidance.distance - CRUISE_CLEAR_START_M) / (CRUISE_CLEAR_FULL_M - CRUISE_CLEAR_START_M))
    }
  }
  return speedReady * highway * routeClear
}

/** Speed-adaptive physical distance window `[startM, fullM]` for approaching a turn or interchange. */
export function junctionDistanceRange(speed: number, turn?: TurnKind): { startM: number; fullM: number } {
  const v = Number.isFinite(speed) ? Math.abs(speed) : 0
  const leadScale = turn === 'exit-left' || turn === 'exit-right' || turn === 'roundabout' ? 1.15 : 1
  const fullM = clamp(v * JUNCTION_TTC_FULL_S * leadScale, JUNCTION_FULL_MIN_M, JUNCTION_FULL_MAX_M)
  const startM = Math.max(
    fullM + 40,
    clamp(v * JUNCTION_TTC_START_S * leadScale, JUNCTION_START_MIN_M, JUNCTION_START_MAX_M),
  )
  return { startM, fullM }
}

function turnApproachWeight(turn: TurnKind): number {
  if (turn === 'straight') return 0
  if (turn === 'keep-left' || turn === 'keep-right' || turn === 'slight-left' || turn === 'slight-right') return 0.55
  if (turn === 'exit-left' || turn === 'exit-right') return 0.85
  if (turn === 'roundabout') return 0.9
  return 1
}

/** Computes single-frame junction approach weight (0..1) using speed-adaptive TTC distances. */
export function junctionApproachWeight(guidance: CameraGuidance | null, speed = 20, minStartM = 0): number {
  if (!guidance || !Number.isFinite(guidance.distance) || guidance.distance < 0) return 0
  if (guidance.step.kind === 'arrive') {
    const previewT = smoothstep(
      (ARRIVAL_PREVIEW_START_M - guidance.distance) / (ARRIVAL_PREVIEW_START_M - ARRIVAL_YARD_START_M),
    )
    const yardT = smoothstep((ARRIVAL_YARD_START_M - guidance.distance) / (ARRIVAL_YARD_START_M - ARRIVAL_YARD_FULL_M))
    return 0.35 * previewT + 0.65 * yardT
  }
  if (guidance.step.kind === 'stop') return 0
  const turn = guidance.step.maneuver.turn
  const kindWeight = turnApproachWeight(turn)
  if (kindWeight === 0) return 0
  const range = junctionDistanceRange(speed, turn)
  const startM = Math.max(range.startM, minStartM)
  const proximity = smoothstep((startM - guidance.distance) / (startM - range.fullM))
  return proximity * kindWeight
}

/**
 * Compensates for lost 3D perspective lookahead in flat 2D modes:
 * - `3d-heading`: 0 (baseline tilted perspective).
 * - `2d-heading`: moderate zoom-out so flat top-down keeps comparable forward lookahead at 66% puck anchor.
 * - `2d-north`: stronger zoom-out to compensate for both `pitch = 0°` and centered 50% puck anchor.
 */
export function cameraModeZoomAdjustment(mode: MapCameraMode, speed: number, focusWeight = 0): number {
  if (mode === '3d-heading') return 0
  const t = speedFactor(speed)
  const focusScale = 1 - 0.35 * clamp(focusWeight, 0, 1)
  if (mode === '2d-heading') return -lerp(0.45, 0.75, t) * focusScale
  return -lerp(0.75, 1.15, t) * focusScale
}

/**
 * Compensates for short cabin screens (e.g. 1280×480) or severely narrowed unobstructed corridors, while
 * remaining `0` on standard 1280×720 screens so toggling side cards produces zero zoom jitter.
 */
export function viewportZoomAdjustment(viewport: ViewportMetrics | null | undefined): number {
  if (!viewport) return 0
  const { width, height, leftOcc, rightOcc } = viewport
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 0
  const safeLeft = Number.isFinite(leftOcc) ? Math.max(0, leftOcc) : 0
  const safeRight = Number.isFinite(rightOcc) ? Math.max(0, rightOcc) : 0
  const hRatio = clamp(height / REF_VIEWPORT_HEIGHT, 0.55, 1.35)
  const freeW = Math.max(200, width - safeLeft - safeRight)
  const wRatio = clamp(freeW / REF_CORRIDOR_WIDTH, 0.55, 1.25)
  const controlling = Math.min(hRatio, Math.max(wRatio, 0.72))
  if (Math.abs(controlling - 1) < 0.02) return 0
  return clamp(Math.log2(controlling) * 0.65, -0.65, 0.2)
}

/**
 * Softens a persisted manual `zoomOffset` while focused on a junction, yard arrival, or reversing maneuver,
 * without altering the stored preference so it restores seamlessly once clear.
 */
export function effectiveZoomOffset(zoomOffset: number, focusWeight: number): number {
  if (!Number.isFinite(zoomOffset) || zoomOffset === 0) return 0
  const w = clamp(focusWeight, 0, 1)
  if (zoomOffset < 0) return zoomOffset * (1 - 0.75 * w)
  return zoomOffset * (1 - 0.35 * w)
}

/** Dashboard camera target combining calibrated speed zoom with compact-screen height compensation. */
export function dashboardCameraFor(speed: number, viewport?: ViewportMetrics | null): CameraTarget {
  const heightAdj = viewport
    ? viewportZoomAdjustment({ width: viewport.width, height: viewport.height, leftOcc: 0, rightOcc: 0 })
    : 0
  return {
    zoom: clamp(zoomForSpeed(speed) + heightAdj, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM),
    pitch: BASE_FOLLOW_PITCH,
  }
}

function speedAndRoadBaseline(
  speed: number,
  profile: IntensityProfile,
  road: RoadContext | null | undefined,
): { zoom: number; pitch: number } {
  const t = speedFactor(speed)
  const extraT = extraHighSpeedFactor(speed)
  const moving = smoothstep((speedKmhOf(speed) - 15) / 25)
  const highway = highwayFactorOf(road, speed)
  const rawZoom =
    lerp(profile.lowZoom, profile.highZoom, t) -
    extraT * profile.extraHighExpand -
    highway * moving * HIGHWAY_MOVING_BIAS
  const pitch = clamp(lerp(profile.lowPitch, profile.highPitch, t), 0, MAX_FOLLOW_PITCH)
  return { zoom: Math.max(AUTO_ZOOM_MIN_3D, rawZoom), pitch }
}

/** Speed-and-context zoom baseline for the standalone Maps app (without temporary junction/departure/arrival pulls). */
export function navSpeedZoom(
  speed: number,
  settings: DynamicCameraSettings,
  context?: Omit<NavigationCameraContext, 'junctionWeight'>,
): number {
  if (!settings.autoZoom) return FIXED_FOLLOW_ZOOM
  const profile = INTENSITY_PROFILES[settings.intensity]
  const base = speedAndRoadBaseline(speed, profile, context?.road)
  const modeAdj = cameraModeZoomAdjustment(context?.cameraMode ?? '3d-heading', speed, 0)
  const viewAdj = viewportZoomAdjustment(context?.viewport)
  return clamp(base.zoom + modeAdj + viewAdj, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM)
}

/** Target zoom and tilt for the standalone Maps app, linking truck speed, road context, cruise lookahead, and junctions/arrival. */
export function navigationCameraFor(
  speed: number,
  settings: DynamicCameraSettings,
  guidance: CameraGuidance | null = null,
  context?: NavigationCameraContext,
): CameraTarget {
  if (!settings.autoZoom) return { zoom: FIXED_FOLLOW_ZOOM, pitch: BASE_FOLLOW_PITCH }
  const profile = INTENSITY_PROFILES[settings.intensity]
  const mode = context?.cameraMode ?? '3d-heading'
  const base = speedAndRoadBaseline(speed, profile, context?.road)

  const cruise = cruiseExpansionFactor(speed, context?.road, guidance)
  const cruiseZoom = Math.max(AUTO_ZOOM_MIN_3D, base.zoom - cruise * profile.cruiseExpand)
  const cruisePitch = clamp(base.pitch + cruise * profile.cruisePitchBoost, 0, MAX_FOLLOW_PITCH)

  let zoom = cruiseZoom
  let pitch = cruisePitch
  let focusWeight = 0

  if (settings.junctionZoom) {
    if (guidance?.step.kind === 'arrive' && context?.junctionWeight === undefined) {
      const dist = Number.isFinite(guidance.distance) ? Math.max(0, guidance.distance) : Infinity
      const previewT = smoothstep((ARRIVAL_PREVIEW_START_M - dist) / (ARRIVAL_PREVIEW_START_M - ARRIVAL_YARD_START_M))
      const yardT = smoothstep((ARRIVAL_YARD_START_M - dist) / (ARRIVAL_YARD_START_M - ARRIVAL_YARD_FULL_M))
      focusWeight = 0.35 * previewT + 0.65 * yardT
      if (previewT > 0) {
        const previewZoom = Math.max(cruiseZoom, profile.lowZoom - 0.15)
        const previewPitch = Math.min(cruisePitch, Math.min(profile.lowPitch - 2, 42))
        zoom = lerp(cruiseZoom, previewZoom, previewT)
        pitch = lerp(cruisePitch, previewPitch, previewT)
      }
      if (yardT > 0) {
        const yardZoom = Math.max(zoom, profile.junctionZoom)
        const yardPitch = Math.min(pitch, Math.min(profile.junctionPitch - 4, 36))
        zoom = lerp(zoom, yardZoom, yardT)
        pitch = lerp(pitch, yardPitch, yardT)
      }
    } else {
      const jWeight = clamp(context?.junctionWeight ?? junctionApproachWeight(guidance, speed), 0, 1)
      focusWeight = jWeight
      if (jWeight > 0) {
        if (guidance?.step.kind === 'arrive') {
          const dist = Number.isFinite(guidance.distance) ? Math.max(0, guidance.distance) : Infinity
          const previewT = smoothstep(
            (ARRIVAL_PREVIEW_START_M - dist) / (ARRIVAL_PREVIEW_START_M - ARRIVAL_YARD_START_M),
          )
          const yardT = smoothstep((ARRIVAL_YARD_START_M - dist) / (ARRIVAL_YARD_START_M - ARRIVAL_YARD_FULL_M))
          const effectivePreview = Math.max(previewT, Math.min(1, jWeight / 0.35))
          const effectiveYard = Math.max(yardT, clamp((jWeight - 0.35) / 0.65, 0, 1))
          const previewZoom = Math.max(cruiseZoom, profile.lowZoom - 0.15)
          const previewPitch = Math.min(cruisePitch, Math.min(profile.lowPitch - 2, 42))
          zoom = lerp(cruiseZoom, previewZoom, effectivePreview)
          pitch = lerp(cruisePitch, previewPitch, effectivePreview)
          if (effectiveYard > 0) {
            const yardZoom = Math.max(zoom, profile.junctionZoom)
            const yardPitch = Math.min(pitch, Math.min(profile.junctionPitch - 4, 36))
            zoom = lerp(zoom, yardZoom, effectiveYard)
            pitch = lerp(pitch, yardPitch, effectiveYard)
          }
        } else {
          zoom = lerp(cruiseZoom, Math.max(cruiseZoom, profile.junctionZoom), jWeight)
          pitch = lerp(cruisePitch, Math.min(cruisePitch, profile.junctionPitch), jWeight)
        }
      }
    }
  }

  const modeAdj = cameraModeZoomAdjustment(mode, speed, focusWeight)
  const viewAdj = viewportZoomAdjustment(context?.viewport)
  return {
    zoom: clamp(zoom + modeAdj + viewAdj, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM),
    pitch: mode === '3d-heading' ? pitch : 0,
  }
}

/** Manual zoom offset kept in the Maps app when returning from browsing to following. */
export function navZoomOffsetFor(
  zoom: number,
  speed: number,
  settings: DynamicCameraSettings,
  context?: Omit<NavigationCameraContext, 'junctionWeight'>,
): number {
  return clampZoomOffset(zoom - navSpeedZoom(speed, settings, context))
}

/** Computes adaptive glide duration (ms) when returning to the truck from browsing, route overview, or route preview. */
export function glideDurationFor(from: Pick<CameraPose, 'zoom'>, to: Pick<CameraPose, 'zoom'>): number {
  const delta = Math.abs(to.zoom - from.zoom)
  return clamp(GLIDE_MS + Math.max(0, delta - 2) * 85, 750, 1300)
}

/** Asymmetric damping & anti-breathing constants for `DynamicZoomController`. */
const SPEED_ACCEL_TAU_MS = 1500
const SPEED_DECEL_TAU_MS = 3200
const SPEED_STOP_TAU_MS = 1800
const SPEED_WOBBLE_KMH = 4
const DECEL_HOLD_MS = 1200
const DECEL_SHARP_DROP_KMH = 22

export const MANUAL_ZOOM_TAU_MS = 140
const MANUAL_ZOOM_WINDOW_MS = 650
export const JUNCTION_ZOOM_IN_TAU_MS = 750
const JUNCTION_PITCH_TAU_MS = 700
export const AUTO_ZOOM_OUT_TAU_MS = 1600
const AUTO_PITCH_OUT_TAU_MS = 1300
export const AUTO_ZOOM_IN_TAU_MS = 2400
const AUTO_PITCH_IN_TAU_MS = 1800
const DASH_ZOOM_OUT_TAU_MS = 1800
const DASH_ZOOM_IN_TAU_MS = 2600

const POST_TURN_HOLD_MS = 1600
const POST_TURN_THEN_HOLD_MS = 2600
const POST_TURN_DECAY_TAU_MS = 1200
const YAW_RATE_TAU_MS = 250
const TELEPORT_JUMP_M = 500
const ZOOM_DEADBAND = 0.05

/** Departure orientation phase thresholds. */
const DEPARTURE_MAX_START_KMH = 15
const DEPARTURE_EXIT_KMH = 22
const DEPARTURE_EXIT_DIST_M = 45
const DEPARTURE_EXIT_MOVING_MS = 8000
const DEPARTURE_DECAY_TAU_MS = 1400

/** Arrival settled & intermediate stop hold thresholds. */
const ARRIVAL_TRIGGER_DIST_M = 140
const ARRIVAL_TRIGGER_STALE_MS = 3000
const ARRIVAL_EXIT_DIST_M = 100
const ARRIVAL_EXIT_KMH = 28
const ARRIVAL_DECAY_TAU_MS = 1600
const STOP_TRIGGER_DIST_M = 90
const STOP_HOLD_MS = 4000
const STOP_EXIT_DIST_M = 35
const STOP_EXIT_KMH = 25

/** Reversing / yard maneuvering hold thresholds. */
const REVERSE_SPEED_THRESHOLD_MS = -0.25
const REVERSE_HOLD_MS = 1200

export type ZoomJourneyPhase =
  | 'departure'
  | 'cruise'
  | 'junction'
  | 'post-turn'
  | 'arrival-preview'
  | 'arrival-yard'
  | 'arrival-settled'
  | 'stop-hold'
  | 'reverse'

export interface ZoomStepInput {
  now: number
  dt: number
  /** Truck speed, m/s (negative when reversing). */
  speed: number
  /** Current gear (`< 0` when reverse gear engaged). */
  gear?: number
  /** Whether parking brake is engaged. */
  parkingBrake?: boolean
  /** Compass bearing, degrees clockwise from north. */
  bearing: number
  /** Current truck world coordinates `[x, z]` in metres (for departure/arrival distance and teleport detection). */
  position?: readonly [number, number] | null
  /** Current rendered camera zoom (for choosing asymmetric zoom-in vs zoom-out tau). */
  currentZoom?: number
  interactive: boolean
  settings: DynamicCameraSettings
  cameraMode: MapCameraMode
  /** Active GPS route ID (`null` when no active route). */
  routeId?: number | null
  /** Number of intermediate stops remaining on the route. */
  routeStopCount?: number
  /** Physical distance (m) to the next intermediate stop, if any. */
  nextStopDistance?: number | null
  guidance: CameraGuidance | null
  road: RoadContext | null
  viewport: ViewportMetrics | null
  zoomOffset: number
}

export interface ZoomStepOutput {
  targetZoom: number
  targetPitch: number
  zoomTauMs: number
  pitchTauMs: number
  focusWeight: number
  filteredSpeed: number
  phase: ZoomJourneyPhase
}

function departureZoomDelta(guidance: CameraGuidance | null): number {
  if (!guidance || !Number.isFinite(guidance.distance)) return -0.7
  if (guidance.step.kind === 'turn' && guidance.step.maneuver.turn === 'straight') return -0.7
  if (guidance.distance < 60) return -0.35
  if (guidance.distance <= 350) return -0.65
  return -0.75
}

function maneuverKeyOf(guidance: CameraGuidance | null): string | null {
  if (!guidance) return null
  if (guidance.step.kind === 'arrive') return 'arrive'
  if (guidance.step.kind === 'stop') return `stop:${guidance.step.node}`
  return `turn:${guidance.step.maneuver.node}`
}

/**
 * Pure stateful driving-camera zoom controller covering the entire truck journey:
 * departure orientation, asymmetric anti-breathing speed filtering, highway cruise expansion,
 * speed-adaptive TTC junction pull-in with braking ratchet & post-turn hold, cornering freeze,
 * yard reversing hold, two-stage arrival & post-arrival anti-bounce settling, and snappy manual zoom.
 */
export class DynamicZoomController {
  private initialized = false
  private filteredSpeedKmh = 0
  private decelHoldStart: number | null = null
  private lastBearing: number | null = null
  private yawRateDegPerSec = 0
  private lastPosition: [number, number] | null = null

  private manualZoomAt = -Infinity
  private settledZoom: number | null = null

  private engagedKey: string | null = null
  private engagedStartM = 0
  private engagedLastDist = Infinity
  private engagedHadThen = false
  private activeJWeight = 0
  private postTurnHoldMs = 0

  private lastRouteId: number | null = null
  private departureActive = false
  private departureWeight = 0
  private departureOrigin: [number, number] | null = null
  private departureMovingMs = 0

  private lastArriveDistance: number | null = null
  private lastArriveAt = -Infinity
  private arrivalSettled = false
  private arrivalWeight = 0
  private arrivalOrigin: [number, number] | null = null

  private lastRouteStopCount = 0
  private lastStopDistance: number | null = null
  private stopHoldMs = 0
  private stopWeight = 0
  private stopOrigin: [number, number] | null = null

  private reverseHoldMs = 0
  private reverseWeight = 0

  /** Marks a manual zoom interaction (`+/-`, wheel, or reset) for snappy ~250ms convergence. */
  notifyManualZoom(now: number): void {
    this.manualZoomAt = now
    this.settledZoom = null
  }

  /** Clears transient departure/arrival/stop/post-turn holds (e.g. when the user explicitly resets the view). */
  clearTransientHolds(now?: number): void {
    this.departureActive = false
    this.departureWeight = 0
    this.departureOrigin = null
    this.departureMovingMs = 0
    this.arrivalSettled = false
    this.arrivalWeight = 0
    this.arrivalOrigin = null
    this.stopHoldMs = 0
    this.stopWeight = 0
    this.stopOrigin = null
    this.engagedKey = null
    this.engagedStartM = 0
    this.engagedLastDist = Infinity
    this.engagedHadThen = false
    this.activeJWeight = 0
    this.postTurnHoldMs = 0
    this.reverseHoldMs = 0
    this.reverseWeight = 0
    this.settledZoom = null
    if (now !== undefined) this.manualZoomAt = now
  }

  /** Resets filter state (e.g. switching Dashboard <-> Maps or teleporting); next `step` seeds cleanly from live speed. */
  reset(): void {
    this.initialized = false
    this.decelHoldStart = null
    this.lastBearing = null
    this.yawRateDegPerSec = 0
    this.lastPosition = null
    this.lastRouteId = null
    this.lastArriveDistance = null
    this.lastArriveAt = -Infinity
    this.lastRouteStopCount = 0
    this.lastStopDistance = null
    this.clearTransientHolds()
  }

  step(input: ZoomStepInput): ZoomStepOutput {
    const dt = clamp(Number.isFinite(input.dt) ? input.dt : 16, 0, 200)
    const rawKmh = speedKmhOf(input.speed)
    const pos =
      input.position && Number.isFinite(input.position[0]) && Number.isFinite(input.position[1]) ? input.position : null
    const routeId = input.routeId ?? null
    const routeStopCount = input.routeStopCount ?? 0
    const nextStopDist =
      typeof input.nextStopDistance === 'number' && Number.isFinite(input.nextStopDistance)
        ? input.nextStopDistance
        : null

    // Detect cold start or teleport/ferry jump (> 500m in a single step).
    const teleported =
      this.initialized &&
      pos !== null &&
      this.lastPosition !== null &&
      Math.hypot(pos[0] - this.lastPosition[0], pos[1] - this.lastPosition[1]) > TELEPORT_JUMP_M

    if (!this.initialized || teleported) {
      this.clearTransientHolds()
      this.initialized = true
      this.filteredSpeedKmh = rawKmh
      this.decelHoldStart = null
      this.lastBearing = input.bearing
      this.yawRateDegPerSec = 0
      this.lastPosition = pos ? [pos[0], pos[1]] : null
      this.lastRouteId = routeId
      this.lastRouteStopCount = routeStopCount
      this.lastStopDistance = nextStopDist
      this.lastArriveDistance = null
      this.lastArriveAt = -Infinity

      // Cold start on an active route while parked/crawling enters Departure orientation cleanly.
      if (input.interactive && input.settings.autoZoom && routeId !== null && rawKmh < DEPARTURE_MAX_START_KMH) {
        this.activateDeparture(pos)
      }
    } else {
      // Smooth angular velocity for cornering guard.
      if (this.lastBearing !== null && dt >= 4) {
        const instantYaw = Math.abs(bearingDelta(this.lastBearing, input.bearing)) / (dt / 1000)
        this.yawRateDegPerSec = damp(this.yawRateDegPerSec, Math.min(instantYaw, 180), dt, YAW_RATE_TAU_MS)
      }
      this.lastBearing = input.bearing

      // Asymmetric speed envelope filter (prevents pumping on brief braking or cruise wobble).
      if (rawKmh >= this.filteredSpeedKmh) {
        this.decelHoldStart = null
        this.filteredSpeedKmh = damp(this.filteredSpeedKmh, rawKmh, dt, SPEED_ACCEL_TAU_MS)
      } else if (rawKmh < 18) {
        this.decelHoldStart = null
        this.filteredSpeedKmh = damp(this.filteredSpeedKmh, rawKmh, dt, SPEED_STOP_TAU_MS)
      } else {
        const drop = this.filteredSpeedKmh - rawKmh
        if (drop > SPEED_WOBBLE_KMH) {
          if (this.decelHoldStart === null) this.decelHoldStart = input.now
          if (drop >= DECEL_SHARP_DROP_KMH || input.now - this.decelHoldStart >= DECEL_HOLD_MS) {
            this.filteredSpeedKmh = damp(this.filteredSpeedKmh, rawKmh, dt, SPEED_DECEL_TAU_MS)
          }
        }
      }

      // Track route lifecycle transitions (departure, arrival settling, intermediate stops).
      if (input.interactive && input.settings.autoZoom) {
        this.updateRouteLifecycle(input, pos, rawKmh, routeId, routeStopCount, nextStopDist)
      } else {
        this.lastRouteId = routeId
        this.lastRouteStopCount = routeStopCount
        this.lastStopDistance = nextStopDist
      }
      if (pos) this.lastPosition = [pos[0], pos[1]]
    }

    const filteredSpeed = this.filteredSpeedKmh / 3.6
    const corneringFactor = smoothstep((this.yawRateDegPerSec - 10) / 16)
    const manualActive = input.now - this.manualZoomAt < MANUAL_ZOOM_WINDOW_MS
    const dynamicActive = input.interactive && input.settings.autoZoom

    if (dynamicActive) {
      this.updateDepartureState(input, pos, rawKmh, dt)
      this.updateArrivalAndStopState(input, pos, rawKmh, dt)
      this.updateReverseState(input, rawKmh, dt)
      this.updateJunctionState(input, filteredSpeed, corneringFactor, dt)
    } else {
      this.departureActive = false
      this.departureWeight = 0
      this.arrivalSettled = false
      this.arrivalWeight = 0
      this.stopHoldMs = 0
      this.stopWeight = 0
      this.reverseHoldMs = 0
      this.reverseWeight = 0
      this.activeJWeight = 0
      this.postTurnHoldMs = 0
      this.engagedKey = null
    }

    // Track last arrival distance while active for GPS-clear detection.
    if (input.guidance?.step.kind === 'arrive' && Number.isFinite(input.guidance.distance)) {
      this.lastArriveDistance = input.guidance.distance
      this.lastArriveAt = input.now
    } else if (routeId !== null && input.guidance && input.guidance.step.kind !== 'arrive') {
      this.lastArriveDistance = null
    }

    let baseZoom: number
    let basePitch: number
    let focusWeight = 0
    let phase: ZoomJourneyPhase = 'cruise'

    if (input.interactive) {
      if (!input.settings.autoZoom) {
        baseZoom = FIXED_FOLLOW_ZOOM
        basePitch = input.cameraMode === '3d-heading' ? BASE_FOLLOW_PITCH : 0
      } else {
        const profile = INTENSITY_PROFILES[input.settings.intensity]
        // While parked in departure orientation, suppress close-gate junction zoom-in so yard exit stays legible.
        const effectiveJWeight =
          this.departureActive && rawKmh < 10 ? this.activeJWeight * (1 - this.departureWeight) : this.activeJWeight
        const cam = navigationCameraFor(filteredSpeed, input.settings, input.guidance, {
          road: input.road,
          viewport: input.viewport,
          cameraMode: input.cameraMode,
          junctionWeight: effectiveJWeight,
        })
        baseZoom = cam.zoom
        basePitch = cam.pitch
        focusWeight = effectiveJWeight

        if (effectiveJWeight > 0.05) {
          if (input.guidance?.step.kind === 'arrive') {
            phase = input.guidance.distance <= ARRIVAL_YARD_START_M ? 'arrival-yard' : 'arrival-preview'
          } else {
            phase = this.engagedKey ? 'junction' : 'post-turn'
          }
        }

        const modeAdjYard = cameraModeZoomAdjustment(input.cameraMode, filteredSpeed, 1)
        const viewAdj = viewportZoomAdjustment(input.viewport)

        // Blend Departure orientation (wider yard exit view & slightly flatter pitch).
        if (this.departureWeight > 0.005) {
          const depModeAdj = cameraModeZoomAdjustment(input.cameraMode, 0, 0.25)
          const depZoom = clamp(
            profile.lowZoom + departureZoomDelta(input.guidance) + depModeAdj + viewAdj,
            MIN_CAMERA_ZOOM,
            MAX_CAMERA_ZOOM,
          )
          const depPitch = input.cameraMode === '3d-heading' ? Math.min(profile.lowPitch - 5, 41) : 0
          baseZoom = lerp(baseZoom, depZoom, this.departureWeight)
          basePitch = lerp(basePitch, depPitch, this.departureWeight)
          if (this.departureWeight > 0.25) phase = 'departure'
        }

        // Blend Intermediate stop hold (fuel / rest area pull-in stability).
        if (this.stopWeight > 0.005) {
          const stopZoom = clamp(profile.lowZoom + 0.05 + modeAdjYard + viewAdj, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM)
          const stopPitch = input.cameraMode === '3d-heading' ? Math.min(profile.lowPitch - 6, 40) : 0
          baseZoom = lerp(baseZoom, Math.max(baseZoom, stopZoom), this.stopWeight)
          basePitch = lerp(basePitch, Math.min(basePitch, stopPitch), this.stopWeight)
          focusWeight = Math.max(focusWeight, this.stopWeight * 0.7)
          if (this.stopWeight > 0.25) phase = 'stop-hold'
        }

        // Blend Arrival settled hold (prevents bounce when GPS clears on depot entry).
        if (this.arrivalWeight > 0.005) {
          const settledTargetZoom = clamp(
            profile.junctionZoom - 0.1 + modeAdjYard + viewAdj,
            MIN_CAMERA_ZOOM,
            MAX_CAMERA_ZOOM,
          )
          const settledTargetPitch = input.cameraMode === '3d-heading' ? Math.min(profile.junctionPitch - 4, 36) : 0
          baseZoom = lerp(baseZoom, Math.max(baseZoom, settledTargetZoom), this.arrivalWeight)
          basePitch = lerp(basePitch, Math.min(basePitch, settledTargetPitch), this.arrivalWeight)
          focusWeight = Math.max(focusWeight, this.arrivalWeight)
          if (this.arrivalWeight > 0.25) phase = 'arrival-settled'
        }

        // Blend Reverse / yard maneuvering view (overhead clarity + R<->D anti-bounce).
        if (this.reverseWeight > 0.005) {
          const revZoom = clamp(profile.lowZoom + 0.15 + modeAdjYard + viewAdj, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM)
          const revPitch = input.cameraMode === '3d-heading' ? 36 : 0
          baseZoom = lerp(baseZoom, Math.max(baseZoom, revZoom), this.reverseWeight)
          basePitch = lerp(basePitch, Math.min(basePitch, revPitch), this.reverseWeight)
          focusWeight = Math.max(focusWeight, this.reverseWeight * 0.85)
          if (this.reverseWeight > 0.25) phase = 'reverse'
        }
      }
    } else {
      const dash = dashboardCameraFor(filteredSpeed, input.viewport)
      baseZoom = dash.zoom
      basePitch = dash.pitch
    }

    const appliedOffset = dynamicActive ? effectiveZoomOffset(input.zoomOffset, focusWeight) : input.zoomOffset
    let rawTargetZoom = clamp(baseZoom + appliedOffset, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM)

    // Active cornering guard: freeze zoom-out while turning hard (roundabouts / hairpins / sweeping ramps).
    if (
      dynamicActive &&
      !manualActive &&
      corneringFactor > 0.35 &&
      this.settledZoom !== null &&
      rawTargetZoom < this.settledZoom
    ) {
      rawTargetZoom = this.settledZoom
    }

    // Target deadband during steady cruise suppresses tiny speed ripples & scale-bar chatter.
    const inTransient =
      manualActive ||
      this.activeJWeight > 0 ||
      this.departureWeight > 0 ||
      this.arrivalWeight > 0 ||
      this.stopWeight > 0 ||
      this.reverseWeight > 0
    if (inTransient || this.settledZoom === null || Math.abs(rawTargetZoom - this.settledZoom) >= ZOOM_DEADBAND) {
      this.settledZoom = rawTargetZoom
    }
    const targetZoom = this.settledZoom

    // Select asymmetric damping time constants by intent.
    const refZoom = input.currentZoom ?? targetZoom
    let zoomTauMs: number
    let pitchTauMs: number
    if (manualActive) {
      zoomTauMs = MANUAL_ZOOM_TAU_MS
      pitchTauMs = JUNCTION_PITCH_TAU_MS
    } else if (dynamicActive && (focusWeight > 0.05 || this.reverseWeight > 0.1) && targetZoom > refZoom + 0.01) {
      zoomTauMs = JUNCTION_ZOOM_IN_TAU_MS
      pitchTauMs = JUNCTION_PITCH_TAU_MS
    } else if (targetZoom < refZoom) {
      zoomTauMs = input.interactive ? AUTO_ZOOM_OUT_TAU_MS : DASH_ZOOM_OUT_TAU_MS
      pitchTauMs = AUTO_PITCH_OUT_TAU_MS
    } else {
      zoomTauMs = input.interactive ? AUTO_ZOOM_IN_TAU_MS : DASH_ZOOM_IN_TAU_MS
      pitchTauMs = AUTO_PITCH_IN_TAU_MS
    }

    return {
      targetZoom,
      targetPitch: basePitch,
      zoomTauMs,
      pitchTauMs,
      focusWeight,
      filteredSpeed,
      phase,
    }
  }

  private activateDeparture(pos: readonly [number, number] | null): void {
    this.departureActive = true
    this.departureWeight = 1
    this.departureOrigin = pos ? [pos[0], pos[1]] : null
    this.departureMovingMs = 0
    // Starting a fresh route exits any prior arrival/stop hold cleanly.
    this.arrivalSettled = false
    this.arrivalWeight = 0
    this.arrivalOrigin = null
    this.stopHoldMs = 0
    this.stopWeight = 0
    this.stopOrigin = null
  }

  private updateRouteLifecycle(
    input: ZoomStepInput,
    pos: readonly [number, number] | null,
    rawKmh: number,
    routeId: number | null,
    routeStopCount: number,
    nextStopDist: number | null,
  ): void {
    // 1. New route established -> clear prior arrival tracking and enter Departure orientation if slow/parked.
    const isNewRoute = routeId !== null && routeId !== this.lastRouteId
    if (isNewRoute) {
      this.lastArriveDistance = null
      if (rawKmh < DEPARTURE_MAX_START_KMH) {
        this.activateDeparture(pos)
      } else {
        this.arrivalSettled = false
        this.arrivalOrigin = null
      }
    }

    // 2. Active route cleared shortly after close arrival approach -> Arrival settled hold.
    const routeLost =
      !isNewRoute && ((this.lastRouteId !== null && routeId === null) || (routeId !== null && input.guidance === null))
    if (
      routeLost &&
      !this.arrivalSettled &&
      this.lastArriveDistance !== null &&
      this.lastArriveDistance <= ARRIVAL_TRIGGER_DIST_M &&
      input.now - this.lastArriveAt <= ARRIVAL_TRIGGER_STALE_MS
    ) {
      this.arrivalSettled = true
      this.arrivalWeight = 1
      this.arrivalOrigin = pos ? [pos[0], pos[1]] : null
      this.lastArriveDistance = null
      this.departureActive = false
    } else if (routeId === null) {
      this.departureActive = false
    }

    // 3. Intermediate stop completed while right next to it -> Brief stop settling hold.
    if (
      routeId !== null &&
      routeId === this.lastRouteId &&
      routeStopCount < this.lastRouteStopCount &&
      this.lastStopDistance !== null &&
      this.lastStopDistance <= STOP_TRIGGER_DIST_M
    ) {
      this.stopHoldMs = STOP_HOLD_MS
      this.stopWeight = 1
      this.stopOrigin = pos ? [pos[0], pos[1]] : null
    }

    this.lastRouteId = routeId
    this.lastRouteStopCount = routeStopCount
    if (nextStopDist !== null) this.lastStopDistance = nextStopDist
    else if (routeStopCount === 0) this.lastStopDistance = null
  }

  private updateDepartureState(
    input: ZoomStepInput,
    pos: readonly [number, number] | null,
    rawKmh: number,
    dt: number,
  ): void {
    if (this.departureActive) {
      const moving = !input.parkingBrake && Math.abs(input.speed) > 1.5
      if (moving) this.departureMovingMs += dt
      const movedDist =
        pos && this.departureOrigin ? Math.hypot(pos[0] - this.departureOrigin[0], pos[1] - this.departureOrigin[1]) : 0
      const closeGateTurn =
        moving && input.guidance !== null && Number.isFinite(input.guidance.distance) && input.guidance.distance < 30
      if (
        rawKmh >= DEPARTURE_EXIT_KMH ||
        movedDist > DEPARTURE_EXIT_DIST_M ||
        this.departureMovingMs >= DEPARTURE_EXIT_MOVING_MS ||
        closeGateTurn ||
        input.now - this.manualZoomAt < 50
      ) {
        this.departureActive = false
      } else {
        this.departureWeight = damp(this.departureWeight, 1, dt, 400)
      }
    }
    if (!this.departureActive && this.departureWeight > 0) {
      this.departureWeight = damp(this.departureWeight, 0, dt, DEPARTURE_DECAY_TAU_MS)
      if (this.departureWeight < 0.005) this.departureWeight = 0
    }
  }

  private updateArrivalAndStopState(
    input: ZoomStepInput,
    pos: readonly [number, number] | null,
    rawKmh: number,
    dt: number,
  ): void {
    if (this.arrivalSettled) {
      const movedDist =
        pos && this.arrivalOrigin ? Math.hypot(pos[0] - this.arrivalOrigin[0], pos[1] - this.arrivalOrigin[1]) : 0
      if (movedDist > ARRIVAL_EXIT_DIST_M || (input.speed > 0 && rawKmh >= ARRIVAL_EXIT_KMH)) {
        this.arrivalSettled = false
      } else {
        this.arrivalWeight = damp(this.arrivalWeight, 1, dt, 400)
      }
    }
    if (!this.arrivalSettled && this.arrivalWeight > 0) {
      this.arrivalWeight = damp(this.arrivalWeight, 0, dt, ARRIVAL_DECAY_TAU_MS)
      if (this.arrivalWeight < 0.005) this.arrivalWeight = 0
    }

    if (this.stopHoldMs > 0) {
      const movedDist =
        pos && this.stopOrigin ? Math.hypot(pos[0] - this.stopOrigin[0], pos[1] - this.stopOrigin[1]) : 0
      if (movedDist > STOP_EXIT_DIST_M || rawKmh >= STOP_EXIT_KMH) {
        this.stopHoldMs = 0
      } else if (!input.parkingBrake && rawKmh >= 8 && input.speed >= 0) {
        this.stopHoldMs = Math.max(0, this.stopHoldMs - dt)
      }
      this.stopWeight = damp(this.stopWeight, 1, dt, 350)
    } else if (this.stopWeight > 0) {
      this.stopWeight = damp(this.stopWeight, 0, dt, DEPARTURE_DECAY_TAU_MS)
      if (this.stopWeight < 0.005) this.stopWeight = 0
    }
  }

  private updateReverseState(input: ZoomStepInput, rawKmh: number, dt: number): void {
    const inReverse =
      (Number.isFinite(input.speed) && input.speed < REVERSE_SPEED_THRESHOLD_MS) ||
      (typeof input.gear === 'number' && input.gear < 0 && rawKmh < 15)
    if (inReverse) {
      this.reverseHoldMs = REVERSE_HOLD_MS
      this.reverseWeight = damp(this.reverseWeight, 1, dt, 350)
    } else if (this.reverseHoldMs > 0) {
      if (rawKmh >= 18) {
        this.reverseHoldMs = 0
      } else {
        this.reverseHoldMs = Math.max(0, this.reverseHoldMs - dt)
      }
    }
    if (!inReverse && this.reverseHoldMs <= 0 && this.reverseWeight > 0) {
      this.reverseWeight = damp(this.reverseWeight, 0, dt, 900)
      if (this.reverseWeight < 0.005) this.reverseWeight = 0
    }
  }

  private updateJunctionState(input: ZoomStepInput, filteredSpeed: number, corneringFactor: number, dt: number): void {
    if (!input.settings.junctionZoom) {
      this.engagedKey = null
      this.engagedStartM = 0
      this.engagedLastDist = Infinity
      this.engagedHadThen = false
      this.activeJWeight = 0
      this.postTurnHoldMs = 0
      return
    }

    const guidance = input.guidance
    const key = maneuverKeyOf(guidance)
    const approachSpeed = Math.max(filteredSpeed, Number.isFinite(input.speed) ? Math.abs(input.speed) : 0)
    const minStartM = key !== null && key === this.engagedKey ? this.engagedStartM : 0
    const rawWeight = junctionApproachWeight(guidance, approachSpeed, minStartM)

    if (guidance && key !== null && rawWeight > 0.01) {
      const turn = guidance.step.kind === 'turn' ? guidance.step.maneuver.turn : undefined
      const currentStartM = turn ? junctionDistanceRange(approachSpeed, turn).startM : ARRIVAL_PREVIEW_START_M
      const sameNode = key === this.engagedKey
      const movedAway = sameNode && guidance.distance > this.engagedLastDist + 30

      this.engagedKey = key
      this.engagedStartM = sameNode && !movedAway ? Math.max(this.engagedStartM, currentStartM) : currentStartM
      this.engagedLastDist = guidance.distance
      this.engagedHadThen = Boolean(guidance.then)
      this.postTurnHoldMs = 0
      // Ratchet monotonically while closing on the same maneuver so braking never zooms out prematurely.
      this.activeJWeight = sameNode && !movedAway ? Math.max(this.activeJWeight, rawWeight) : rawWeight
    } else {
      if (this.engagedKey !== null && this.activeJWeight > 0.15) {
        this.postTurnHoldMs = this.engagedHadThen ? POST_TURN_THEN_HOLD_MS : POST_TURN_HOLD_MS
      }
      this.engagedKey = null
      this.engagedStartM = 0
      this.engagedLastDist = Infinity
      this.engagedHadThen = false

      if (this.postTurnHoldMs > 0) {
        // While still actively steering around the turn or roundabout, slow hold expiry by 75%.
        const drainRate = corneringFactor > 0.3 ? 0.25 : 1
        this.postTurnHoldMs = Math.max(0, this.postTurnHoldMs - dt * drainRate)
      } else if (this.activeJWeight > 0) {
        this.activeJWeight = damp(this.activeJWeight, 0, dt, POST_TURN_DECAY_TAU_MS)
        if (this.activeJWeight < 0.005) this.activeJWeight = 0
      }
    }
  }
}

/** Exponential smoothing towards `target` with time constant `tau` (ms): frame-rate independent. */
export function damp(current: number, target: number, dt: number, tau: number): number {
  return target + (current - target) * Math.exp(-dt / tau)
}

/** `damp` for bearings, the short way round. */
export function dampBearing(current: number, target: number, dt: number, tau: number): number {
  const next = current + bearingDelta(current, target) * (1 - Math.exp(-dt / tau))
  return ((next % 360) + 360) % 360
}

/** Where the map looks from: its centre (lng, lat), zoom, bearing (degrees) and tilt (degrees). */
export interface CameraPose {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
}

/** How long recentring glides back onto the truck, ms. */
export const GLIDE_MS = 900

/** How long the map is left where it was moved before it recentres itself, ms (like CarPlay's). */
export const AUTO_RECENTRE_MS = 15_000

/**
 * How far the player may zoom the following camera in or out from its speed-based zoom (zoom levels):
 * pulled out over a region, or in to a junction, without losing the camera's feel for speed.
 */
export const ZOOM_OFFSET_LIMITS: readonly [number, number] = [-4, 2]

export function clampZoomOffset(offset: number): number {
  return Math.min(ZOOM_OFFSET_LIMITS[1], Math.max(ZOOM_OFFSET_LIMITS[0], offset))
}

/**
 * The zoom offset that puts the following camera at `zoom` at this speed: a zoom the player chose while
 * browsing, kept when the map goes back to following (and still varying with speed from there).
 */
export function zoomOffsetFor(zoom: number, speed: number): number {
  return clampZoomOffset(zoom - zoomForSpeed(speed))
}

/** Eases a glide's progress (0..1): gentle out, gentle in. */
export function easeInOut(t: number): number {
  const u = Math.min(1, Math.max(0, t))
  return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2
}

/**
 * Whether two poses look the same on screen: nearer than about a tenth of a pixel at the closest zoom
 * (1e-7 degrees is a centimetre here). Moving the map to the same pose still makes it draw a whole frame.
 */
export function samePose(a: CameraPose, b: CameraPose): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) < 1e-7 &&
    Math.abs(a.center[1] - b.center[1]) < 1e-7 &&
    Math.abs(a.zoom - b.zoom) < 1e-4 &&
    Math.abs(bearingDelta(a.bearing, b.bearing)) < 1e-3 &&
    Math.abs(a.pitch - b.pitch) < 1e-3
  )
}

/** The pose `t` of the way (0..1) from `from` to `to`, turning the short way round. */
export function blendPose(from: CameraPose, to: CameraPose, t: number): CameraPose {
  const lerp = (a: number, b: number) => a + (b - a) * t
  return {
    center: [lerp(from.center[0], to.center[0]), lerp(from.center[1], to.center[1])],
    zoom: lerp(from.zoom, to.zoom),
    bearing: (((from.bearing + bearingDelta(from.bearing, to.bearing) * t) % 360) + 360) % 360,
    pitch: lerp(from.pitch, to.pitch),
  }
}

/** MapLibre camera padding insets in CSS pixels. */
export interface CameraPadding {
  top: number
  bottom: number
  left: number
  right: number
}

/** Inputs used to place the vehicle at the unobstructed visual center of the map viewport. */
export interface VisualViewportInsets {
  /** Map container width, CSS pixels. */
  width: number
  /** Map container height, CSS pixels. */
  height: number
  /** Left-side UI occlusion width (sidebar + visible left navigation cards), CSS pixels. */
  leftOcc: number
  /** Weighted right-side UI/margin occlusion width, CSS pixels. */
  rightOcc: number
  /** North-up top-down mode centers vertically at 50%; 3D chase mode uses `puckFromTop` (66%). */
  northUp: boolean
  /** Vertical anchor fraction from the top edge in 3D chase mode. */
  puckFromTop?: number
}

/** Maximum net horizontal padding fraction of container width (keeps vehicle safely within [33%, 67%]). */
const MAX_NET_HORIZONTAL_RATIO = 0.34

/**
 * Computes minimal MapLibre camera padding that places the truck at the visual center of the
 * unobstructed road viewport rather than the raw physical center of the canvas.
 */
export function visualCenterPadding({
  width,
  height,
  leftOcc,
  rightOcc,
  northUp,
  puckFromTop = 0.66,
}: VisualViewportInsets): CameraPadding {
  const safeW = Number.isFinite(width) && width > 0 ? width : 0
  const safeH = Number.isFinite(height) && height > 0 ? height : 0
  const left = Number.isFinite(leftOcc) ? Math.max(0, leftOcc) : 0
  const right = Number.isFinite(rightOcc) ? Math.max(0, rightOcc) : 0
  const maxNetX = safeW * MAX_NET_HORIZONTAL_RATIO
  const netX = Math.max(-maxNetX, Math.min(maxNetX, left - right))
  return {
    top: northUp ? 0 : Math.max(0, safeH * (puckFromTop - 0.5) * 2),
    bottom: 0,
    left: netX > 0 ? netX : 0,
    right: netX < 0 ? -netX : 0,
  }
}

/** Horizontal CSS pixel shift from the physical canvas center corresponding to `padding`. */
export function visualShiftXOf(padding: Pick<CameraPadding, 'left' | 'right'>): number {
  return (padding.left - padding.right) / 2
}

/** Linearly interpolates all four padding insets (`t` in 0..1). */
export function blendPadding(from: CameraPadding, to: CameraPadding, t: number): CameraPadding {
  return {
    top: lerp(from.top, to.top, t),
    bottom: lerp(from.bottom, to.bottom, t),
    left: lerp(from.left, to.left, t),
    right: lerp(from.right, to.right, t),
  }
}

/** Whether two camera paddings are visually identical (within `epsilon` CSS pixels on all 4 sides). */
export function samePadding(a: Partial<CameraPadding>, b: CameraPadding, epsilon = 0.05): boolean {
  return (
    Math.abs((a.top ?? 0) - b.top) < epsilon &&
    Math.abs((a.bottom ?? 0) - b.bottom) < epsilon &&
    Math.abs((a.left ?? 0) - b.left) < epsilon &&
    Math.abs((a.right ?? 0) - b.right) < epsilon
  )
}
