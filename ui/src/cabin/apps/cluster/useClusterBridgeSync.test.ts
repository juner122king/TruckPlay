import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ClusterMediaSnapshot, DEFAULT_CLUSTER_SETTINGS, type Telemetry } from '../../../shared/host'
import { useBilibili } from '../bilibili/bilibili'
import { useDouyin } from '../douyin/douyin'
import { useHongguo } from '../hongguo/hongguo'
import { useAppleMusic } from '../music/appleMusic'
import { useNetease } from '../netease/netease'
import { usePlayer } from '../player/player'
import { useQqmusic } from '../qqmusic/qqmusic'
import { useXimalaya } from '../ximalaya/ximalaya'
import { useYouTube } from '../youtube/youtube'
import { useCabin, useLive } from '../../state/store'
import {
  clusterMediaEquivalent,
  quantizeRemainingDistance,
  quantizeRemainingTime,
  startClusterBridgeSync,
} from './useClusterBridgeSync'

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
    useLive.setState({ telemetry: null, route: null, routeNext: 0, clusterStatus: null })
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

  it('syncs clusterMedia and clusterNav when host clusterStatus.active is true even with in-game cluster disabled', () => {
    const posted: Array<{ type: string; data?: unknown }> = []
    const stop = startClusterBridgeSync({
      inHost: () => true,
      post: (msg) => posted.push(msg as { type: string; data?: unknown }),
    })
    expect(posted).toHaveLength(0)

    useLive.setState({
      clusterStatus: {
        drawing: false,
        active: true,
        fps: 30,
        supported: false,
        activeDesign: 'dials',
        vehicle: null,
      },
    })
    expect(posted.some((m) => m.type === 'clusterMedia')).toBe(true)
    expect(posted.some((m) => m.type === 'clusterNav')).toBe(true)

    const countBeforeDeactivate = posted.length
    useLive.setState({
      clusterStatus: {
        drawing: false,
        active: false,
        fps: 0,
        supported: false,
        activeDesign: 'dials',
        vehicle: null,
      },
    })
    useLive.setState({ telemetry: makeTelemetry({ navigationDistance: 5000 }) })
    vi.advanceTimersByTime(500)
    expect(posted).toHaveLength(countBeforeDeactivate)

    stop()
  })
})

describe('cluster audio-only media sync and timeline anchoring', () => {
  beforeEach(() => {
    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: false } })
    useLive.setState({ telemetry: null, route: null, routeNext: 0, clusterStatus: null })
    useAppleMusic.setState({ playback: null })
    useNetease.setState({ playback: null })
    useQqmusic.setState({ playback: null })
    useXimalaya.setState({ playback: null, playbackSpeed: 1 })
    usePlayer.setState({
      playback: null,
      songs: [{ file: 'road.mp3', title: 'Open Road', artist: 'Trucker Band', seconds: 210 }],
      videos: [{ file: 'clip.mp4', title: 'Highway Clip', artist: '', seconds: 120 }],
    })
    useYouTube.setState({ current: null, state: null, stateAt: 0 })
    useBilibili.setState({ playback: null })
    useDouyin.setState({ playback: null })
    useHongguo.setState({ playback: null })
  })

  it('excludes video apps (YouTube, Bilibili, Douyin, Hongguo) and local Player video mode from clusterMedia', () => {
    const posted: Array<{ type: string; data?: ClusterMediaSnapshot | null }> = []
    const stop = startClusterBridgeSync({
      inHost: () => true,
      post: (msg) => posted.push(msg as { type: string; data?: ClusterMediaSnapshot | null }),
      now: () => 10_000,
      epochNow: () => 1_700_000_000_000,
    })

    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: true } })
    expect(posted.filter((m) => m.type === 'clusterMedia')).toEqual([{ type: 'clusterMedia', data: null }])

    useYouTube.setState({
      current: {
        video: 'abc',
        title: 'Dashcam Video',
        channel: 'YT',
        avatar: null,
        thumbnail: null,
        duration: '5:00',
        views: '',
        age: '',
        live: false,
      },
      state: {
        video: 'abc',
        title: 'Dashcam Video',
        author: 'YT',
        live: false,
        state: 1,
        time: 42,
        duration: 300,
        volume: 80,
        ad: false,
        captions: [],
        caption: null,
        qualities: [],
        quality: 'auto',
        qualityLabel: '',
        rates: [1],
        rate: 1,
        audioTracks: [],
        audioTrack: null,
        stableVolume: null,
        voiceBoost: null,
      },
      stateAt: 10_000,
    })
    useBilibili.setState({
      playback: { title: 'Bili Video', artist: 'UP', duration: 200, position: 30, status: 'playing', at: 10_000 },
    })
    useDouyin.setState({
      playback: { title: 'Short Clip', artist: 'Creator', duration: 45, position: 10, status: 'playing', at: 10_000 },
    })
    useHongguo.setState({
      playback: { title: 'Drama Ep 1', duration: 90, position: 12, status: 'playing', at: 10_000 },
    })
    usePlayer.setState({
      playback: {
        file: 'clip.mp4',
        kind: 'video',
        playing: true,
        loading: false,
        position: 20,
        duration: 120,
        shuffle: false,
        repeat: 'off',
        volume: 1,
        index: 0,
        count: 1,
        at: 10_000,
      },
    })

    // Still only the initial null snapshot — video sources never enter the digital cluster.
    expect(posted.filter((m) => m.type === 'clusterMedia')).toHaveLength(1)

    // Switching Player to local audio immediately surfaces it with real interpolated position + epoch anchor.
    usePlayer.setState({
      playback: {
        file: 'road.mp3',
        kind: 'audio',
        playing: true,
        loading: false,
        position: 15,
        duration: 210,
        shuffle: false,
        repeat: 'off',
        volume: 1,
        rate: 1,
        index: 0,
        count: 1,
        at: 8_000,
      },
    })
    const mediaPosts = posted.filter((m) => m.type === 'clusterMedia')
    expect(mediaPosts).toHaveLength(2)
    expect(mediaPosts[1].data).toMatchObject({
      source: 'Player',
      title: 'Open Road',
      artist: 'Trucker Band',
      playing: true,
      loading: false,
      live: false,
      rate: 1,
      position: 17,
      duration: 210,
      updatedAt: 1_700_000_000_000,
    })

    stop()
  })

  it('samples Apple Music real interpolated position, deduplicates natural drift, and forwards seeks immediately', () => {
    let perf = 1_000
    let epoch = 1_700_000_000_000
    const posted: Array<{ type: string; data?: ClusterMediaSnapshot | null }> = []
    const stop = startClusterBridgeSync({
      inHost: () => true,
      post: (msg) => posted.push(msg as { type: string; data?: ClusterMediaSnapshot | null }),
      now: () => perf,
      epochNow: () => epoch,
    })
    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: true } })

    const track = {
      id: 'songs:1',
      name: 'Night Drive',
      artist: 'Synth',
      album: 'Highway',
      albumId: null,
      artistId: null,
      image: 'https://example.com/art.jpg',
      color: '#112233',
      duration: 240,
      explicit: false,
      number: 1,
    }

    // Track starts playing at position 10s, sampled 2.5s later -> real position is 12.5s.
    perf = 3_500
    epoch = 1_700_000_002_500
    useAppleMusic.setState({
      playback: {
        context: null,
        tracks: [track],
        index: 0,
        playing: true,
        loading: false,
        position: 10,
        at: 1_000,
        duration: 240,
        preview: false,
        shuffle: false,
        repeat: 'off',
        volume: 0.8,
        direction: 1,
      },
    })

    const postsAfterStart = posted.filter((m) => m.type === 'clusterMedia')
    expect(postsAfterStart).toHaveLength(2)
    expect(postsAfterStart[1].data).toEqual({
      playing: true,
      loading: false,
      live: false,
      rate: 1,
      title: 'Night Drive',
      artist: 'Synth',
      artwork: 'https://example.com/art.jpg',
      source: 'Apple Music',
      position: 12.5,
      duration: 240,
      updatedAt: 1_700_000_002_500,
    })

    // 5 seconds later, an unrelated playback object refresh within drift tolerance produces ZERO redundant posts.
    perf = 8_500
    epoch = 1_700_000_007_500
    useAppleMusic.setState({
      playback: {
        ...useAppleMusic.getState().playback!,
        position: 17.6,
        at: 8_500,
      },
    })
    expect(posted.filter((m) => m.type === 'clusterMedia')).toHaveLength(2)

    // User seeks to 95s -> drift > 0.75s -> posted immediately.
    perf = 9_000
    epoch = 1_700_000_008_000
    useAppleMusic.setState({
      playback: {
        ...useAppleMusic.getState().playback!,
        position: 95,
        at: 9_000,
      },
    })
    const postsAfterSeek = posted.filter((m) => m.type === 'clusterMedia')
    expect(postsAfterSeek).toHaveLength(3)
    expect(postsAfterSeek[2].data?.position).toBe(95)
    expect(postsAfterSeek[2].data?.updatedAt).toBe(1_700_000_008_000)

    stop()
  })

  it('marks Ximalaya live radio streams as live with source Radio and preserves playback speed for audiobooks', () => {
    const perf = 5_000
    const epoch = 1_700_000_010_000
    const posted: Array<{ type: string; data?: ClusterMediaSnapshot | null }> = []
    const stop = startClusterBridgeSync({
      inHost: () => true,
      post: (msg) => posted.push(msg as { type: string; data?: ClusterMediaSnapshot | null }),
      now: () => perf,
      epochNow: () => epoch,
    })
    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: true } })

    useXimalaya.setState({
      playback: {
        title: 'Traffic FM 103.9',
        artist: 'Morning Show',
        duration: 0,
        position: 0,
        status: 'playing',
        owner: 'radio',
        isLive: true,
        at: 5_000,
      },
    })
    let mediaPosts = posted.filter((m) => m.type === 'clusterMedia')
    expect(mediaPosts.at(-1)?.data).toMatchObject({
      source: 'Radio',
      live: true,
      playing: true,
      position: 0,
      duration: 0,
      rate: 1,
    })

    useXimalaya.setState({
      playbackSpeed: 1.5,
      playback: {
        title: 'Chapter 12',
        artist: 'Narrator',
        duration: 1800,
        position: 100,
        status: 'playing',
        owner: 'ximalaya',
        isLive: false,
        speed: 1.5,
        at: 3_000,
      },
    })
    mediaPosts = posted.filter((m) => m.type === 'clusterMedia')
    expect(mediaPosts.at(-1)?.data).toMatchObject({
      source: 'Ximalaya',
      live: false,
      rate: 1.5,
      position: 103,
      duration: 1800,
    })

    stop()
  })

  it('clusterMediaEquivalent detects paused seeks and loading/rate changes', () => {
    const base: ClusterMediaSnapshot = {
      playing: false,
      loading: false,
      live: false,
      rate: 1,
      title: 'Track',
      artist: 'Artist',
      artwork: null,
      source: 'NetEase Music',
      position: 40,
      duration: 200,
      updatedAt: 10_000,
    }
    expect(clusterMediaEquivalent(base, { ...base, position: 40.1, updatedAt: 12_000 })).toBe(true)
    expect(clusterMediaEquivalent(base, { ...base, position: 55, updatedAt: 12_000 })).toBe(false)
    expect(clusterMediaEquivalent(base, { ...base, loading: true })).toBe(false)
    expect(clusterMediaEquivalent(base, { ...base, rate: 1.5 })).toBe(false)
  })

  it('populates roadName, nextSpeedLimit, speedCameraDistance, and speedCameraLimit on clusterNav', () => {
    let clock = 1_000
    const posted: Array<{ type: string; data?: unknown }> = []
    const cameras = [{ x: 0, y: 0, z: -180, heading: 0, reverse: false }]
    const stop = startClusterBridgeSync({
      inHost: () => true,
      post: (msg) => posted.push(msg as { type: string; data?: unknown }),
      now: () => clock,
      getSpeedCameras: () => cameras,
    })

    useLive.setState({
      mph: false,
      chosenLanguage: 'en_us',
      telemetry: makeTelemetry({
        x: 0,
        y: 0,
        z: 0,
        heading: 0,
        speed: 25, // 90 km/h
        navigationSpeedLimit: 25, // 90 km/h
        navigationDistance: 1000,
        navigationTime: 60,
        localScale: 1,
      }),
      route: {
        id: 7,
        nodes: [
          { position: [0, 0], forward: [0, -1] },
          { position: [0, -500], forward: [0, -1] },
          { position: [0, -1000], forward: [0, -1] },
        ],
        distances: [1000, 500, 0],
        heights: [0, 0, 0],
        paths: new Map(),
        shifts: new Map(),
        maneuvers: [{ node: 1, turn: 'right', angle: 90, exit: null }],
        laneHints: [],
        speedLimits: [{ span: 0, t: 0.4, x: 0, z: -200, limitMps: 13.89, nativeValue: 50, nativeMph: false }],
      },
      routeNext: 0,
    })
    useCabin.setState({ clusterSettings: { ...DEFAULT_CLUSTER_SETTINGS, enabled: true } })

    const navPosts = posted.filter((m) => m.type === 'clusterNav')
    expect(navPosts.length).toBeGreaterThanOrEqual(1)
    const snap = navPosts.at(-1)?.data as Record<string, unknown>
    expect(snap).toMatchObject({
      active: true,
      turn: 'right',
      speedCameraDistance: 180,
      speedCameraLimit: 25,
    })
    expect(typeof snap.roadName).toBe('string')
    expect((snap.roadName as string).length).toBeGreaterThan(0)
    expect(snap.nextSpeedLimit).toBeCloseTo(13.89, 2)

    stop()
  })
})
