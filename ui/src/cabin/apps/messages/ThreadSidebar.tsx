import { type KeyboardEvent, memo, useRef } from 'react'
import type { ClockStyle } from '../../../shared/format'
import type { ThreadId } from '../../state/simulation'
import type { Strings } from '../../state/strings'
import { BellGlyph, BellSlashGlyph, CheckDoubleGlyph, ThreadAvatarGlyph, TrashGlyph } from './glyphs'
import { formatMessageTime, type ThreadSummary } from './messages'

interface ThreadSidebarProps {
  idPrefix: string
  summaries: readonly ThreadSummary[]
  resolvedThread: ThreadId
  currentGameTime: number | null
  clockStyle: ClockStyle
  dnd: boolean
  totalUnread: number
  usingPreview: boolean
  canClear: boolean
  canClearThread: boolean
  confirmClear: boolean
  strings: Strings
  onSelectThread: (thread: ThreadId) => void
  onToggleDnd: () => void
  onMarkAllRead: () => void
  onRequestClear: () => void
  onClearThread: () => void
  onClearAll: () => void
  onCancelClear: () => void
}

export const ThreadSidebar = memo(function ThreadSidebar({
  idPrefix,
  summaries,
  resolvedThread,
  currentGameTime,
  clockStyle,
  dnd,
  totalUnread,
  usingPreview,
  canClear,
  canClearThread,
  confirmClear,
  strings,
  onSelectThread,
  onToggleDnd,
  onMarkAllRead,
  onRequestClear,
  onClearThread,
  onClearAll,
  onCancelClear,
}: ThreadSidebarProps) {
  const tabRefs = useRef<Partial<Record<ThreadId, HTMLButtonElement | null>>>({})

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (summaries.length === 0) return
    const currentIndex = summaries.findIndex((item) => item.id === resolvedThread)
    const fallbackIndex = currentIndex >= 0 ? currentIndex : 0
    let targetIndex: number | null = null

    if (event.key === 'ArrowDown') {
      targetIndex = (fallbackIndex + 1) % summaries.length
    } else if (event.key === 'ArrowUp') {
      targetIndex = (fallbackIndex - 1 + summaries.length) % summaries.length
    } else if (event.key === 'Home') {
      targetIndex = 0
    } else if (event.key === 'End') {
      targetIndex = summaries.length - 1
    }

    if (targetIndex === null) return
    event.preventDefault()
    const next = summaries[targetIndex]
    if (!next) return
    onSelectThread(next.id)
    tabRefs.current[next.id]?.focus()
  }

  return (
    <aside className="msg-sidebar" aria-label={strings.messages.title}>
      <header className="msg-side-head">
        <div className="msg-side-bar">
          <div className="msg-side-heading">
            <h1 className="msg-side-title">{strings.messages.title}</h1>
            {usingPreview && <span className="msg-preview-caption">{strings.messages.previewBadge}</span>}
          </div>

          <div className="msg-side-controls">
            {totalUnread > 0 && (
              <button
                type="button"
                className="msg-icon-btn accent"
                aria-label={strings.messages.markAllRead}
                onClick={onMarkAllRead}
              >
                <CheckDoubleGlyph size={18} />
              </button>
            )}

            <button
              type="button"
              className={`msg-icon-btn${dnd ? ' dnd-active' : ''}`}
              aria-pressed={dnd}
              aria-label={dnd ? strings.messages.dndToggleOff : strings.messages.dndToggleOn}
              onClick={onToggleDnd}
            >
              {dnd ? <BellSlashGlyph size={18} /> : <BellGlyph size={18} />}
            </button>

            {canClear && !confirmClear && (
              <button
                type="button"
                className="msg-icon-btn"
                aria-label={strings.messages.clearAll}
                onClick={onRequestClear}
              >
                <TrashGlyph size={18} />
              </button>
            )}
          </div>
        </div>

        {confirmClear && (
          <div className="msg-clear-confirm" role="group" aria-label={strings.messages.clearAll}>
            {canClearThread && (
              <button type="button" className="msg-clear-opt" onClick={onClearThread}>
                {strings.messages.clearThread}
              </button>
            )}
            <button type="button" className="msg-clear-opt destructive" onClick={onClearAll}>
              {strings.messages.clearAllAction}
            </button>
            <button type="button" className="msg-clear-opt cancel" onClick={onCancelClear}>
              {strings.messages.cancel}
            </button>
          </div>
        )}
      </header>

      <div
        className="msg-thread-list"
        role="tablist"
        aria-orientation="vertical"
        aria-label={strings.messages.title}
        onKeyDown={handleTabListKeyDown}
      >
        {summaries.map((item, idx) => {
          const selected = item.id === resolvedThread
          const nextSelected = summaries[idx + 1]?.id === resolvedThread
          const hasUnread = item.unreadCount > 0
          return (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[item.id] = el
              }}
              id={`${idPrefix}-tab-${item.id}`}
              type="button"
              role="tab"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              aria-controls={`${idPrefix}-panel`}
              className={`msg-thread-row${selected ? ' selected' : ''}${nextSelected ? ' before-selected' : ''}${
                hasUnread ? ' unread' : ''
              }`}
              onClick={() => onSelectThread(item.id)}
            >
              <span
                className={`msg-unread-dot${hasUnread ? ' active' : ''}`}
                aria-label={hasUnread ? strings.messages.unreadBadge(item.unreadCount) : undefined}
                aria-hidden={!hasUnread}
              />
              <span className={`msg-avatar tone-${item.id}`} aria-hidden="true">
                <ThreadAvatarGlyph thread={item.id} size={20} />
              </span>
              <div className="msg-thread-body">
                <div className="msg-thread-top">
                  <span className="msg-thread-name">{item.name}</span>
                  {item.lastMessage && (
                    <span className="msg-thread-time">
                      {formatMessageTime(item.lastMessage.gameTime, currentGameTime, strings.days, clockStyle)}
                    </span>
                  )}
                </div>
                <span className="msg-thread-snippet">{item.lastSnippet}</span>
              </div>
            </button>
          )
        })}
      </div>
    </aside>
  )
})
