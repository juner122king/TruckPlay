import { memo } from 'react'
import type { ThreadId } from '../../state/simulation'
import { BackGlyph, ThreadAvatarGlyph } from './glyphs'
import type { ThreadLiveStatus } from './messages'

interface ConversationHeaderProps {
  thread: ThreadId
  name: string
  role: string
  backLabel: string
  liveStatus: ThreadLiveStatus | null
  onBack: () => void
}

export const ConversationHeader = memo(function ConversationHeader({
  thread,
  name,
  role,
  backLabel,
  liveStatus,
  onBack,
}: ConversationHeaderProps) {
  const subtitle = liveStatus?.label ?? role
  const subtitleTone = liveStatus?.tone === 'bad' ? ' tone-bad' : liveStatus?.tone === 'warn' ? ' tone-warn' : ''

  return (
    <header className="msg-detail-head">
      <button type="button" className="msg-back-btn" aria-label={backLabel} onClick={onBack}>
        <BackGlyph size={20} />
      </button>
      <span className={`msg-avatar small tone-${thread}`} aria-hidden="true">
        <ThreadAvatarGlyph thread={thread} size={17} />
      </span>
      <div className="msg-detail-meta">
        <h2 className="msg-detail-name">{name}</h2>
        <div className={`msg-detail-sub${subtitleTone}`}>{subtitle}</div>
      </div>
    </header>
  )
})
