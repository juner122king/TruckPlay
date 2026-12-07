import type { MediaApp } from '../../shared/mediaGeneration'
import { releaseCoordinatorMedia } from './media/coordinator'
import { releaseResource as youtube } from './youtube/youtube'
import { releaseResource as appleMusic } from './music/appleMusic'
import { releaseResource as bilibili } from './bilibili/bilibili'
import { releaseResource as ximalaya } from './ximalaya/ximalaya'
import { releaseResource as douyin } from './douyin/douyin'
import { releaseResource as hongguo } from './hongguo/hongguo'
import { releaseResource as netease } from './netease/netease'
import { releaseResource as qqmusic } from './qqmusic/qqmusic'
import { releaseResource as player } from './player/player'

const release = { youtube, appleMusic, bilibili, ximalaya, douyin, hongguo, netease, qqmusic, player }

export function releaseMedia(app: MediaApp): void {
  releaseCoordinatorMedia(app)
  release[app]()
}
