import { useEffect, useRef } from 'react'
import { type ClusterMediaSnapshot, type ClusterNavSnapshot, isInHost, postToHost } from '../../../shared/host'
import { useNowPlaying } from '../../dashboard/useNowPlaying'
import { useCabin, useLive } from '../../state/store'

/**
 * Lightweight background hook mounted in `CabinApp` that forwards unified Now Playing metadata and active
 * navigation guidance to `cluster.html` through the host bridge. Runs only when inside WebView2 and when the
 * digital cluster is enabled.
 */
export function useClusterBridgeSync(): void {
  const clusterEnabled = useCabin((s) => s.clusterSettings.enabled)
  const np = useNowPlaying()
  const telemetry = useLive((s) => s.telemetry)
  const route = useLive((s) => s.route)
  const routeNext = useLive((s) => s.routeNext)

  const lastMediaJson = useRef('')
  const lastNavJson = useRef('')

  useEffect(() => {
    if (!isInHost() || !clusterEnabled) return

    let snapshot: ClusterMediaSnapshot | null = null
    const fromPlayer = (
      src: {
        source: { title: string; artist: string; position?: number; duration?: number }
        artwork: string | null
      } | null,
      sourceName: string,
      playing: boolean,
    ): ClusterMediaSnapshot | null =>
      src
        ? {
            playing,
            title: src.source.title,
            artist: src.source.artist,
            artwork: src.artwork,
            source: sourceName,
            position: src.source.position ?? 0,
            duration: src.source.duration ?? 0,
          }
        : null

    switch (np.showing) {
      case 'video':
        snapshot = np.video
          ? {
              playing: np.playing.video,
              title: np.video.title,
              artist: np.video.channel,
              artwork: np.video.thumbnail,
              source: 'YouTube',
              position: 0,
              duration: 0,
            }
          : null
        break
      case 'appleMusic':
        snapshot = fromPlayer(np.appleMusic, 'Apple Music', np.playing.appleMusic)
        break
      case 'netease':
        snapshot = fromPlayer(np.netease, 'NetEase Music', np.playing.netease)
        break
      case 'qqmusic':
        snapshot = fromPlayer(np.qqmusic, 'QQ Music', np.playing.qqmusic)
        break
      case 'bilibili':
        snapshot = fromPlayer(np.bilibili, 'Bilibili', np.playing.bilibili)
        break
      case 'ximalaya':
        snapshot = fromPlayer(np.ximalaya, 'Ximalaya', np.playing.ximalaya)
        break
      case 'douyin':
        snapshot = fromPlayer(np.douyin, 'Douyin', np.playing.douyin)
        break
      case 'hongguo':
        snapshot = fromPlayer(np.hongguo, 'Hongguo', np.playing.hongguo)
        break
      case 'player':
        snapshot = fromPlayer(np.player, 'Player', np.playing.player)
        break
      default:
        snapshot = null
    }

    const serialized = JSON.stringify(snapshot)
    if (serialized !== lastMediaJson.current) {
      lastMediaJson.current = serialized
      postToHost({ type: 'clusterMedia', data: snapshot })
    }
  }, [
    clusterEnabled,
    np.showing,
    np.playing.video,
    np.playing.appleMusic,
    np.playing.netease,
    np.playing.qqmusic,
    np.playing.bilibili,
    np.playing.ximalaya,
    np.playing.douyin,
    np.playing.hongguo,
    np.playing.player,
    np.video,
    np.appleMusic,
    np.netease,
    np.qqmusic,
    np.bilibili,
    np.ximalaya,
    np.douyin,
    np.hongguo,
    np.player,
  ])

  useEffect(() => {
    if (!isInHost() || !clusterEnabled) return
    const navDist = telemetry?.navigationDistance ?? 0
    const navTime = telemetry?.navigationTime ?? 0
    const active = Boolean(route && route.nodes.length > 0) || navDist > 50

    let turn: string | null = null
    let angle = 0
    let roundaboutExit: number | null = null
    let distanceToTurn: number | null = null
    let lanes: ClusterNavSnapshot['lanes'] = []

    if (route && route.nodes.length > 0) {
      const nextMan = route.maneuvers.find((m) => m.node >= routeNext)
      if (nextMan) {
        turn = nextMan.turn
        angle = nextMan.angle
        roundaboutExit = nextMan.exit
        const curDist = route.distances[Math.min(routeNext, route.distances.length - 1)]
        const manDist = route.distances[Math.min(nextMan.node, route.distances.length - 1)]
        if (typeof curDist === 'number' && typeof manDist === 'number') {
          distanceToTurn = Math.max(0, Math.round(curDist - manDist))
        }
      }
      const laneHint = (route.laneHints ?? []).find((h) => routeNext >= h.start && routeNext <= h.end)
      if (laneHint) {
        lanes = laneHint.lanes
      }
    }

    const snap: ClusterNavSnapshot | null = active
      ? {
          active: true,
          turn,
          angle,
          roundaboutExit,
          distanceToTurn,
          roadName: null,
          remainingDistance: Math.round(navDist),
          remainingTime: Math.round(navTime),
          nextSpeedLimit: null,
          speedCameraDistance: null,
          speedCameraLimit: null,
          lanes,
        }
      : null

    const serialized = JSON.stringify(snap)
    if (serialized !== lastNavJson.current) {
      lastNavJson.current = serialized
      postToHost({ type: 'clusterNav', data: snap })
    }
  }, [clusterEnabled, telemetry?.navigationDistance, telemetry?.navigationTime, route, routeNext])
}
