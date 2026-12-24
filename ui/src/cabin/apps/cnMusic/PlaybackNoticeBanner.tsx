import type { ReactNode } from 'react'
import { CloseGlyph } from '../music/glyphs'
import type { CnMusicStoreHandle, CnMusicTrack } from './createStore'
import { QrCodeGlyph, WarningGlyph } from './glyphs'

export interface PlaybackNoticeBannerProps<
  TTrack extends CnMusicTrack = CnMusicTrack,
  TTab extends string = string,
  TMyCategory extends string = string,
> {
  store: CnMusicStoreHandle<TTrack, TTab, TMyCategory>
  vipIcon: ReactNode
  supportsLoginRequired?: boolean
  className?: string
}

/** Shared banner notifying the driver when login is required or a VIP/unavailable track was skipped or paused. */
export function PlaybackNoticeBanner<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  store,
  vipIcon,
  supportsLoginRequired = false,
  className = '',
}: PlaybackNoticeBannerProps<TTrack, TTab, TMyCategory>) {
  const playbackNotice = store.useStore((s) => s.playbackNotice)
  const signedIn = store.useStore((s) => s.signedIn)

  if (!playbackNotice) return null

  const showSignIn =
    (supportsLoginRequired && playbackNotice.reason === 'login_required') ||
    (playbackNotice.reason === 'vip_required' && !signedIn && !playbackNotice.skippedTo)

  return (
    <div className={`cnm-notice glass ${className}`.trim()} role="status" aria-live="polite">
      <span className="cnm-notice-icon" aria-hidden="true">
        {supportsLoginRequired && playbackNotice.reason === 'login_required' ? (
          <QrCodeGlyph size={20} />
        ) : playbackNotice.reason === 'vip_required' ? (
          vipIcon
        ) : (
          <WarningGlyph size={20} />
        )}
      </span>
      <span className="cnm-notice-text">{store.formatPlaybackNotice(playbackNotice)}</span>
      <div className="cnm-notice-actions">
        {showSignIn && (
          <button type="button" className="cnm-notice-signin" onClick={store.sendSignIn}>
            扫码登录
          </button>
        )}
        <button type="button" className="cnm-notice-close" onClick={store.dismissPlaybackNotice} aria-label="关闭提示">
          <CloseGlyph size={18} />
        </button>
      </div>
    </div>
  )
}
