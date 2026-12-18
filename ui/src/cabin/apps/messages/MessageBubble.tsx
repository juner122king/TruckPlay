import { memo } from 'react'
import type { MessageAction, MessageAlertTone, SimMessage } from '../../state/simulation'
import type { Strings } from '../../state/strings'
import { type ActionExecutionFeedback, messageActionLabel } from './actions'
import { formatMessage, formatPersistedActionState, type MessageFormatContext } from './formatMessage'
import { CheckCircleGlyph } from './glyphs'
import type { BubbleGroupPosition } from './messages'

function alertEyebrowLabel(tone: MessageAlertTone, thread: SimMessage['thread'], strings: Strings): string {
  const { alerts } = strings.messages
  switch (tone) {
    case 'critical':
      return alerts.critical
    case 'warning':
      return alerts.warning
    case 'success':
      return thread === 'company' ? strings.messages.threads.company.name : alerts.completed
    case 'info':
      return thread === 'company' ? strings.messages.threads.company.name : alerts.notice
  }
}

interface MessageBubbleProps {
  message: SimMessage
  groupPos: BubbleGroupPosition
  alertTone: MessageAlertTone | null
  isFresh: boolean
  formatCtx: MessageFormatContext
  feedback?: ActionExecutionFeedback
  onRunAction: (messageId: string, action: MessageAction) => void
  onOpenMap: () => void
}

export const MessageBubble = memo(function MessageBubble({
  message: msg,
  groupPos,
  alertTone,
  isFresh,
  formatCtx,
  feedback,
  onRunAction,
  onOpenMap,
}: MessageBubbleProps) {
  const { strings, mph } = formatCtx
  const formatted = formatMessage(msg, formatCtx)
  const persistedSummary = formatPersistedActionState(msg.actionState, mph, strings)
  const primaryAction = msg.action
  const secondaryAction = msg.secondaryAction

  const isStopPrimary = primaryAction?.kind === 'addStop'
  const stopDone = isStopPrimary && (feedback?.status === 'ok' || msg.actionState?.status === 'done')
  const stopStatusText = feedback?.text ?? persistedSummary
  const stopStatusTone = feedback?.status ?? (msg.actionState?.status === 'done' ? 'ok' : null)

  const hasActions = Boolean(primaryAction || secondaryAction)
  const isRichCard = msg.sender === 'them' && (Boolean(formatted.card) || hasActions || alertTone !== null)

  // Plain conversational message (incoming or outgoing): pure borderless Apple iMessage bubble.
  if (!isRichCard) {
    return (
      <div className={`msg-row ${msg.sender} pos-${groupPos}`} data-fresh={isFresh ? 'true' : undefined}>
        <article className={`msg-bubble ${msg.sender}`}>
          <p className="msg-text">{formatted.body}</p>
        </article>
      </div>
    )
  }

  // Single-layer Apple Rich Attachment Card (zero nested boxes; hairline footer actions).
  return (
    <div className={`msg-row them pos-${groupPos}`} data-fresh={isFresh ? 'true' : undefined}>
      <article className="msg-card">
        <div className="msg-card-body">
          {alertTone && (
            <div className={`msg-eyebrow tone-${alertTone}`}>{alertEyebrowLabel(alertTone, msg.thread, strings)}</div>
          )}

          {formatted.card?.headline && <div className="msg-card-headline">{formatted.card.headline}</div>}

          {formatted.card && formatted.card.metrics.length > 0 && (
            <dl className="msg-metrics">
              {formatted.card.metrics.map((metric) => (
                <div key={`${metric.label}-${metric.value}`} className="msg-metric">
                  <dt className="msg-metric-label">{metric.label}</dt>
                  <dd className={`msg-metric-value${metric.emphasis ? ` tone-${metric.emphasis}` : ''}`}>
                    {metric.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          <p className="msg-card-copy">{formatted.body}</p>

          {isStopPrimary && stopStatusText && stopStatusTone && (
            <div
              className={`msg-card-status ${stopStatusTone}`}
              aria-live={stopStatusTone === 'loading' ? 'off' : 'polite'}
            >
              {stopStatusTone === 'ok' && <CheckCircleGlyph size={14} />}
              <span>{stopStatusText}</span>
            </div>
          )}
        </div>

        {hasActions && (
          <div className="msg-card-footer">
            {isStopPrimary && primaryAction ? (
              <>
                {stopDone ? (
                  <button type="button" className="msg-footer-btn primary" onClick={onOpenMap}>
                    {strings.messages.actions.viewOnMap}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="msg-footer-btn primary"
                    disabled={feedback?.status === 'loading'}
                    onClick={() => onRunAction(msg.id, primaryAction)}
                  >
                    {feedback?.status === 'loading'
                      ? strings.messages.actions.addingStop
                      : messageActionLabel(primaryAction, strings)}
                  </button>
                )}
                {secondaryAction && (
                  <button
                    type="button"
                    className={`msg-footer-btn${secondaryAction.kind === 'callContact' ? ' call' : ''}`}
                    onClick={() => onRunAction(msg.id, secondaryAction)}
                  >
                    {messageActionLabel(secondaryAction, strings)}
                  </button>
                )}
              </>
            ) : (
              <>
                {primaryAction && (
                  <button
                    type="button"
                    className={`msg-footer-btn${primaryAction.kind === 'callContact' ? ' call' : ' primary'}`}
                    onClick={() => onRunAction(msg.id, primaryAction)}
                  >
                    {messageActionLabel(primaryAction, strings)}
                  </button>
                )}
                {secondaryAction && (
                  <button
                    type="button"
                    className={`msg-footer-btn${secondaryAction.kind === 'callContact' ? ' call' : ''}`}
                    onClick={() => onRunAction(msg.id, secondaryAction)}
                  >
                    {messageActionLabel(secondaryAction, strings)}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </article>
    </div>
  )
})
