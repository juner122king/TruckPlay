import { memo } from 'react'
import type { QuickReplyId } from '../../state/simulation'
import type { Strings } from '../../state/strings'
import type { ActionExecutionFeedback } from './actions'
import { QuickReplyGlyph } from './glyphs'
import { quickReplyLabel } from './messages'

/** Concrete utility shortcuts keep a quiet leading glyph; plain text replies stay icon-free like iOS Messages. */
function isUtilityQuickReply(replyId: QuickReplyId): boolean {
  return (
    replyId === 'find_fuel' ||
    replyId === 'find_rest' ||
    replyId === 'find_service' ||
    replyId === 'call_shipper' ||
    replyId === 'call_roadside' ||
    replyId === 'call_bank' ||
    replyId === 'call_used_trucks' ||
    replyId === 'view_logbook'
  )
}

interface QuickReplyBarProps {
  quickReplies: readonly QuickReplyId[]
  feedback?: ActionExecutionFeedback
  strings: Strings
  onQuickReply: (replyId: QuickReplyId) => void
  onOpenMap: () => void
}

export const QuickReplyBar = memo(function QuickReplyBar({
  quickReplies,
  feedback,
  strings,
  onQuickReply,
  onOpenMap,
}: QuickReplyBarProps) {
  return (
    <footer className="msg-reply-bar" aria-label={strings.messages.quickReplyHeading}>
      {feedback && (
        <div
          className={`msg-reply-feedback ${feedback.status}`}
          aria-live={feedback.status === 'loading' ? 'off' : 'polite'}
        >
          <span>{feedback.text}</span>
          {feedback.status === 'ok' && feedback.actionState?.placeName && (
            <button type="button" className="msg-reply-map-link" onClick={onOpenMap}>
              {strings.messages.actions.viewOnMap}
            </button>
          )}
        </div>
      )}
      <div className="msg-reply-pills">
        {quickReplies.map((replyId) => {
          const utility = isUtilityQuickReply(replyId)
          return (
            <button
              key={replyId}
              type="button"
              className={`msg-reply-pill${utility ? ' utility' : ''}`}
              onClick={() => onQuickReply(replyId)}
            >
              {utility && <QuickReplyGlyph replyId={replyId} size={15} />}
              <span>{quickReplyLabel(replyId, strings)}</span>
            </button>
          )
        })}
      </div>
    </footer>
  )
})
