import { call, on } from './bridge'
import type { GameKind } from './setup'
import { useEffect } from 'react'
import { create } from 'zustand'
import { followRound } from './mapRound'

/** Emitted by the Tauri backend about once per second (mirrors `westplay_host::Status`). */
export interface HostStatus {
  mobileWebUi?:
    | { state: 'off' }
    | { state: 'running'; pairingUrl: string | null; clusterPairingUrl?: string | null }
    | { state: 'error'; message: string }
  webviewVersion: string
  adapter: string | null
  /** The graphics card WestPlay's screen is drawn on, and the game's (`null` until the game runs). */
  cabAdapter: string | null
  gameAdapter: string | null
  /** The PC's graphics cards, the high-performance ones first (mirrors `westplay_host::graphics::Adapter`). */
  adapters: Adapter[]
  framesPerSecond: number
  droppedTotal: number
  gameConnected: boolean
  /** Which game is connected (`null`: none). */
  game: GameKind | null
  screenDrawing: boolean
  /** Digital instrument cluster live state reported by the host. */
  clusterDrawing?: boolean
  clusterFps?: number
  clusterSupported?: boolean | null
  clusterActiveDesign?: string
  clusterVehicle?: string | null
  /** Whether the truck the player is in is one WestPlay shows in, as the plugin last saw (`null`: not known yet). */
  truckSupported: boolean | null
  /** The coach the player drives: how many speakers its passengers' set plays through (`null`: a truck, no game,
   * or the coach's parts not read yet). */
  coachSpeakers: number | null
  /** Whether the game runs as administrator: WestPlay can't read its route, guidance or weather then. */
  gameElevated: boolean
  /** Whether WestPlay is open on the truck's screen (otherwise the truck's original screen shows), as the
   * cabin page last said; `null` until it has. */
  westplayOpen: boolean | null
  /** Whether YouTube is signed in (`null`: not known yet: YouTube hasn't run), and whether Google's sign-in
   * window is open. Nothing else of the account. */
  youtubeSignedIn: boolean | null
  youtubeSigningIn: boolean
  /** Whether Bilibili is signed in (`null`: not known yet), and whether its sign-in window is open. */
  bilibiliSignedIn: boolean | null
  bilibiliSigningIn: boolean
  /** Whether Ximalaya is signed in (`null`: not known yet), and whether its sign-in window is open. */
  ximalayaSignedIn: boolean | null
  ximalayaSigningIn: boolean
  /** Whether Douyin is signed in (`null`: not known yet), and whether its sign-in window is open. */
  douyinSignedIn: boolean | null
  douyinSigningIn: boolean
  /** Whether Hongguo is signed in (`null`: not known yet), and whether its sign-in window is open. */
  hongguoSignedIn: boolean | null
  hongguoSigningIn: boolean
  /** Whether NetEase Cloud Music is signed in (`null`: not known yet), and whether its sign-in window is open. */
  neteaseSignedIn: boolean | null
  neteaseSigningIn: boolean
  /** Whether QQ Music is signed in (`null`: not known yet), and whether its sign-in window is open. */
  qqmusicSignedIn: boolean | null
  qqmusicSigningIn: boolean
  /** The same of Apple Music: signed in or not (`null`: not known yet), and Apple's sign-in window open. */
  appleMusicSignedIn: boolean | null
  appleMusicSigningIn: boolean
  /** The map of the profile played (mirrors `westplay_host::maps::MapStatus`). */
  map: MapStatus
  /** The map the cab shows: its folder in WestPlay's maps, and when it was built (seconds since 1970;
   * `null`: none yet). */
  mapFolder: string | null
  mapBuilt: number | null
  /** Every profile's map (mirrors `westplay_host::maps::ProfileMap`): WestPlay makes one for each, one by
   * one, the profile played first. */
  profileMaps: ProfileMap[]
  error: string | null
}

export interface Adapter {
  /** What the player's choice is kept as (`Settings.graphics.gpu`). */
  id: string
  name: string
}

export interface ProfileMap {
  /** Its game. */
  game: GameKind
  /** The profile's folder, as the setup's check of the game names it (`ProfileCheck.dir`). */
  dir: string
  /** The usable map cache folder; command targets are identified separately. */
  folder: string
  status: MapStatus
  target?: string
  name?: string
  autoEnabled?: boolean
  gameAutoEnabled?: boolean
  hasCache?: boolean
  cacheState?: 'current' | 'stale' | 'unverified' | 'missing'
  taskId?: string | null
  reason?: string | null
  sharedTargets?: string[]
  /** The map it plays (`europe`, or a standalone map mod's), the mods that change it as the game names them, and
   * how many of those can't be read: as the host worked them out from the profile now (setup's check of the game
   * may be older: a mod turned off since). */
  map?: string
  mapMods?: string[]
  unreadable?: number
  /** The map mods left out of its map, as the Mod Manager names them: their files couldn't be read (a damaged
   * or protected archive), so the map was made from the rest. */
  leftOut?: string[]
  /** TruckersMP's map (`dir`: TruckersMP's installation), one for every profile: not a profile's. */
  truckersmp?: boolean
  /** TruckersMP's ProMods servers' map, beside its other servers'. */
  promods?: boolean
}

/** What a map being built is doing (mirrors `westplay_host::maps::MapStage`). */
export type MapStage = 'reading' | 'drawing' | 'tiles' | 'saving'

export type MapStatus =
  | { state: 'unknown' }
  /** WestPlay isn't set up in a game yet. */
  | { state: 'noGame' }
  | { state: 'ready' }
  | { state: 'notPrepared' | 'unverified' | 'stale' | 'checking' | 'cancelled' }
  /** How far, 0 to 1. */
  | { state: 'building'; done: number; stage: MapStage }
  /** To build once the game is closed; `stopped`: its preparation was under way when the game started, and was
   * stopped. */
  | { state: 'waitingForGame'; stopped?: boolean }
  /** To build once the PC has `needed` bytes of memory free (it has `free` now). */
  | { state: 'waitingForMemory'; needed: number; free: number }
  /** Road to Heavy: no map for it. */
  | { state: 'notAllowed' }
  | { state: 'failed'; error: string }
  /** Another profile's map, to make after the maps before it. */
  | { state: 'queued' }

/** Buffers `host-status` updates while hidden so React stays idle in the background, while still advancing
 * `followRound` on every message and flushing the latest status immediately on visibility return. */
export function createHostStatusBuffer(
  deliver: (status: HostStatus) => void,
  isHidden: () => boolean = () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
): {
  push(next: HostStatus): void
  flush(): void
} {
  let pending: HostStatus | null = null
  return {
    push(next) {
      followRound(next)
      if (isHidden()) {
        pending = next
        return
      }
      pending = null
      deliver(next)
    },
    flush() {
      if (isHidden() || pending === null) return
      const next = pending
      pending = null
      deliver(next)
    },
  }
}

interface HostStatusStore {
  /** Live 1 Hz status from the host (including FPS/dropped counters). */
  status: HostStatus | null
  /** Reference-stable status that only updates when a non-FPS field changes. */
  stable: HostStatus | null
}

function stableHostStatusEqual(a: HostStatus | null, b: HostStatus): boolean {
  if (!a) return false
  for (const key of Object.keys(b) as (keyof HostStatus)[]) {
    if (key === 'framesPerSecond' || key === 'droppedTotal' || key === 'clusterFps') continue
    const av = a[key]
    const bv = b[key]
    if (av === bv) continue
    if (typeof av === 'object' && av !== null && typeof bv === 'object' && bv !== null) {
      if (JSON.stringify(av) !== JSON.stringify(bv)) return false
    } else {
      return false
    }
  }
  return true
}

const useHostStatusStore = create<HostStatusStore>(() => ({ status: null, stable: null }))

let hostStatusMountCount = 0
let stopHostStatusListener: (() => void) | null = null

function retainHostStatusConnection(): () => void {
  hostStatusMountCount++
  if (hostStatusMountCount === 1) {
    const buffer = createHostStatusBuffer((next) => {
      useHostStatusStore.setState((prev) => ({
        status: next,
        stable: stableHostStatusEqual(prev.stable, next) ? prev.stable : next,
      }))
    })
    const stop = on<HostStatus>('host-status', buffer.push)
    document.addEventListener('visibilitychange', buffer.flush)
    window.addEventListener('focus', buffer.flush)
    stopHostStatusListener = () => {
      stop()
      document.removeEventListener('visibilitychange', buffer.flush)
      window.removeEventListener('focus', buffer.flush)
    }
  }
  return () => {
    hostStatusMountCount = Math.max(0, hostStatusMountCount - 1)
    if (hostStatusMountCount === 0 && stopHostStatusListener) {
      stopHostStatusListener()
      stopHostStatusListener = null
    }
  }
}

/** Connects the shared host-status store without subscribing the caller to 1 Hz updates. */
export function useConnectHostStatus(): void {
  useEffect(() => retainHostStatusConnection(), [])
}

/** Subscribes to a fine-grained slice of the live host status. */
export function useHostStatusSelector<T>(selector: (status: HostStatus | null) => T): T {
  useEffect(() => retainHostStatusConnection(), [])
  return useHostStatusStore((state) => selector(state.status))
}

/** Host status that ignores 1 Hz FPS/dropped-frame counter churn so non-FPS pages stay idle. */
export function useStableHostStatus(): HostStatus | null {
  useEffect(() => retainHostStatusConnection(), [])
  return useHostStatusStore((state) => state.stable)
}

/** Latest host status, or `null` until the first update arrives. Buffers 1Hz updates while hidden. */
export function useHostStatus(): HostStatus | null {
  useEffect(() => retainHostStatusConnection(), [])
  return useHostStatusStore((state) => state.status)
}

/** Opens Google's sign-in for YouTube in a window on the desktop. */
export function youtubeSignIn(): Promise<void> {
  return call('youtube_sign_in')
}

/** Signs YouTube out. */
export function youtubeSignOut(): Promise<void> {
  return call('youtube_sign_out')
}

/** Runs YouTube (hidden), so the status says whether it's signed in. */
export function youtubeCheck(): Promise<void> {
  return call('youtube_check')
}

/** Opens Bilibili's sign-in in a window on the desktop. */
export function bilibiliSignIn(): Promise<void> {
  return call('bilibili_sign_in')
}

/** Signs Bilibili out. */
export function bilibiliSignOut(): Promise<void> {
  return call('bilibili_sign_out')
}

/** Runs Bilibili's web player (hidden), so the status says whether it's signed in. */
export function bilibiliCheck(): Promise<void> {
  return call('bilibili_check')
}

/** Opens Ximalaya's sign-in in a window on the desktop. */
export function ximalayaSignIn(): Promise<void> {
  return call('ximalaya_sign_in')
}

/** Signs Ximalaya out. */
export function ximalayaSignOut(): Promise<void> {
  return call('ximalaya_sign_out')
}

/** Runs Ximalaya's web player (hidden), so the status says whether it's signed in. */
export function ximalayaCheck(): Promise<void> {
  return call('ximalaya_check')
}

/** Opens Douyin's sign-in in a window on the desktop. */
export function douyinSignIn(): Promise<void> {
  return call('douyin_sign_in')
}

/** Signs Douyin out. */
export function douyinSignOut(): Promise<void> {
  return call('douyin_sign_out')
}

/** Runs Douyin (hidden), so the status says whether it's signed in. */
export function douyinCheck(): Promise<void> {
  return call('douyin_check')
}

/** Opens Hongguo's sign-in in a window on the desktop. */
export function hongguoSignIn(): Promise<void> {
  return call('hongguo_sign_in')
}

/** Signs Hongguo out. */
export function hongguoSignOut(): Promise<void> {
  return call('hongguo_sign_out')
}

/** Runs Hongguo (hidden), so the status says whether it's signed in. */
export function hongguoCheck(): Promise<void> {
  return call('hongguo_check')
}

/** Opens NetEase Cloud Music's sign-in in a window on the desktop. */
export function neteaseSignIn(): Promise<void> {
  return call('netease_sign_in')
}

/** Signs NetEase Cloud Music out. */
export function neteaseSignOut(): Promise<void> {
  return call('netease_sign_out')
}

/** Runs NetEase's web player (hidden), so the status says whether it's signed in. */
export function neteaseCheck(): Promise<void> {
  return call('netease_check')
}

/** Opens QQ Music's sign-in in a window on the desktop. */
export function qqmusicSignIn(): Promise<void> {
  return call('qqmusic_sign_in')
}

/** Signs QQ Music out. */
export function qqmusicSignOut(): Promise<void> {
  return call('qqmusic_sign_out')
}

/** Runs QQ Music's web player (hidden), so the status says whether it's signed in. */
export function qqmusicCheck(): Promise<void> {
  return call('qqmusic_check')
}

/** Opens Apple's sign-in for Apple Music in a window on the desktop. */
export function appleMusicSignIn(): Promise<void> {
  return call('apple_music_sign_in')
}

/** Signs Apple Music out. */
export function appleMusicSignOut(): Promise<void> {
  return call('apple_music_sign_out')
}

/** Where this run's app.log is: Documents\WestPlay\logs, or WestPlay's own folder where Documents refused it. */
export function appLogPlace(): Promise<string | null> {
  return call('app_log_place')
}

/** Runs Apple Music's web player (hidden), so the status says whether it's signed in. */
export function appleMusicCheck(): Promise<void> {
  return call('apple_music_check')
}

/** Opens or closes WestPlay on the truck's screen (the status then reports it, once the cabin has). */
export function setWestplayOpen(open: boolean): Promise<void> {
  return call('set_westplay_open', { open })
}
