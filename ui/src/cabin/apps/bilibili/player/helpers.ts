import { useEffect, useState } from 'react'
import { positionOf, useBilibili } from '../bilibili'

export const DEFAULT_LIVE_QUALITIES = [
  { quality: 10000, label: '原画 (超高清)' },
  { quality: 400, label: '蓝光 (高码率)' },
  { quality: 250, label: '超清 1080P' },
  { quality: 150, label: '高清 720P' },
  { quality: 80, label: '流畅 480P' },
] as const

export const DEFAULT_VOD_QUALITIES = [
  { quality: 116, label: '1080P 60帧' },
  { quality: 80, label: '1080P 高清' },
  { quality: 64, label: '720P 高清' },
  { quality: 32, label: '480P 清晰' },
  { quality: 16, label: '360P 流畅' },
] as const

export function qualityLabel(q: number, isLive = false): string {
  if (isLive) {
    if (q >= 10000) return '原画'
    if (q >= 400) return '蓝光'
    if (q >= 250 || q === 80) return '超清'
    if (q >= 150 || q === 64) return '高清'
    return '流畅'
  }
  if (q >= 120) return '4K'
  if (q >= 116) return '1080P60'
  if (q >= 80) return '1080P'
  if (q >= 64) return '720P'
  if (q >= 32) return '480P'
  return '360P'
}

export function useBilibiliPosition(visible: boolean, intervalMs: number): { time: number; duration: number } {
  const playback = useBilibili((s) => s.playback)
  const playing = useBilibili((s) => s.playing)
  const [now, setNow] = useState(() => performance.now())
  const active = Boolean(playing || playback?.status === 'playing')

  useEffect(() => {
    if (!visible || !active) return
    const immediate = setTimeout(() => setNow(performance.now()), 0)
    const timer = setInterval(() => setNow(performance.now()), intervalMs)
    return () => {
      clearTimeout(immediate)
      clearInterval(timer)
    }
  }, [visible, active, intervalMs])

  const effectiveNow = active ? Math.max(now, playback?.at ?? now) : (playback?.at ?? now)
  const time = positionOf(playback, effectiveNow)
  return { time, duration: playback?.duration || 0 }
}
