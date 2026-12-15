import { describe, expect, it } from 'vitest'
import appleMusic from '../../crates/host/src/apple_music.js?raw'
import appleMusicSignIn from '../../crates/host/src/apple_music_sign_in.js?raw'
import bilibiliWbi from '../../crates/host/src/bilibili/wbi.js?raw'
import bilibiliApi from '../../crates/host/src/bilibili/api.js?raw'
import bilibiliMse from '../../crates/host/src/bilibili/mse_player.js?raw'
import bilibiliWebFallback from '../../crates/host/src/bilibili/web_fallback.js?raw'
import bilibiliController from '../../crates/host/src/bilibili/controller.js?raw'
import bilibiliSignIn from '../../crates/host/src/bilibili_sign_in.js?raw'
import douyin from '../../crates/host/src/douyin.js?raw'
import douyinSignIn from '../../crates/host/src/douyin_sign_in.js?raw'
import hongguo from '../../crates/host/src/hongguo.js?raw'
import hongguoSignIn from '../../crates/host/src/hongguo_sign_in.js?raw'
import cabSound from '../../crates/host/src/cab_sound.js?raw'
import netease from '../../crates/host/src/netease.js?raw'
import neteaseSignIn from '../../crates/host/src/netease_sign_in.js?raw'
import qqmusic from '../../crates/host/src/qqmusic.js?raw'
import qqmusicSignIn from '../../crates/host/src/qqmusic_sign_in.js?raw'
import ximalaya from '../../crates/host/src/ximalaya.js?raw'
import ximalayaHls from '../../crates/host/src/ximalaya_hls.js?raw'
import ximalayaSignIn from '../../crates/host/src/ximalaya_sign_in.js?raw'
import youtube from '../../crates/host/src/youtube.js?raw'

/**
 * The scripts the host runs in the players' pages (crates/host/src), each as the host puts it in: the truck
 * speakers' script first, then the player's own, one script. One that doesn't compile does nothing at all (the
 * player never answers), so each is compiled here, never run.
 */
const AS_RUN: Record<string, string[]> = {
  YouTube: [cabSound, youtube],
  'Apple Music': [cabSound, appleMusic],
  "Apple Music's sign-in": [appleMusicSignIn],
  Bilibili: [cabSound, ximalayaHls, bilibiliWbi, bilibiliApi, bilibiliMse, bilibiliWebFallback, bilibiliController],
  "Bilibili's sign-in": [bilibiliSignIn],
  Ximalaya: [cabSound, ximalayaHls, ximalaya],
  "Ximalaya's sign-in": [ximalayaSignIn],
  Douyin: [cabSound, douyin],
  "Douyin's sign-in": [douyinSignIn],
  Hongguo: [cabSound, hongguo],
  "Hongguo's sign-in": [hongguoSignIn],
  NetEase: [cabSound, netease],
  "NetEase's sign-in": [neteaseSignIn],
  'QQ Music': [cabSound, qqmusic],
  "QQ Music's sign-in": [qqmusicSignIn],
}

describe("the players' page scripts", () => {
  for (const [player, parts] of Object.entries(AS_RUN)) {
    it(`compile for ${player}`, () => {
      expect(() => new Function(parts.join('\n'))).not.toThrow()
    })
  }

  it('keeps Bilibili MSE script free of unqualified formatPic and caches full playurl payload across teardown', () => {
    expect(bilibiliMse).not.toMatch(/(?<!ns\.)\bformatPic\s*\(/)
    const switchBlock = bilibiliMse.slice(bilibiliMse.indexOf('async function switchVodQuality'))
    expect(switchBlock).toContain('const cachedData = playurlDataCache;')
    expect(switchBlock).toContain('await startDashPlayback(cachedData, pos, sid);')
  })
})
