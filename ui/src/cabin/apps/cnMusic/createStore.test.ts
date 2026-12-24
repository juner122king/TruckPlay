import { describe, expect, it } from 'vitest'
import { neteaseStore } from '../netease/netease'
import { qqmusicStore } from '../qqmusic/qqmusic'
import { parseLrc, positionOf } from './createStore'

describe('cnMusic shared core helpers', () => {
  it('parses synced LRC timestamps in ascending order and ignores metadata tags', () => {
    const lyrics = parseLrc('[ar:Artist]\n[00:12.50]Second line\n[00:05.00]First line\n[01:02.25]Third line')
    expect(lyrics).toEqual({
      synced: true,
      lines: [
        { start: 5, end: 12.5, text: 'First line' },
        { start: 12.5, end: 62.25, text: 'Second line' },
        { start: 62.25, end: 0, text: 'Third line', stanza: true },
      ],
    })
  })

  it('interpolates playback position while playing and clamps to duration', () => {
    const playing = { title: 'T', artist: 'A', duration: 100, position: 95, status: 'playing', at: 1_000 }
    expect(positionOf(playing, 3_500)).toBe(97.5)
    expect(positionOf(playing, 20_000)).toBe(100)

    const paused = { ...playing, status: 'paused' }
    expect(positionOf(paused, 5_000)).toBe(95)
    expect(positionOf(null, 5_000)).toBe(0)
  })

  it('isolates NetEase and QQ Music brand stores for playMode, likes, and notice state', () => {
    const prevNe = neteaseStore.useStore.getState()
    const prevQq = qqmusicStore.useStore.getState()
    try {
      neteaseStore.useStore.setState({ playMode: 'loop', likedTrackIds: [] })
      qqmusicStore.useStore.setState({ playMode: 'loop', likedTrackIds: [] })

      neteaseStore.togglePlayMode()
      expect(neteaseStore.useStore.getState().playMode).toBe('shuffle')
      expect(qqmusicStore.useStore.getState().playMode).toBe('loop')

      neteaseStore.toggleLike('ne-track-1')
      expect(neteaseStore.useStore.getState().likedTrackIds).toContain('ne-track-1')
      expect(qqmusicStore.useStore.getState().likedTrackIds).not.toContain('ne-track-1')
    } finally {
      neteaseStore.useStore.setState(prevNe, true)
      qqmusicStore.useStore.setState(prevQq, true)
    }
  })
})
