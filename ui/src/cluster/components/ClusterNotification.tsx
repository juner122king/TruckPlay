import { memo } from 'react'
import type { ClusterNotificationItem } from '../state/clusterStore'
import { StatusKindGlyph } from './ClusterGlyphs'

interface Props {
  items: ClusterNotificationItem[]
  enabled: boolean
}

export const ClusterNotification = memo(function ClusterNotification({ items, enabled }: Props) {
  if (!enabled || items.length === 0) return null
  const latest = items[items.length - 1]
  return (
    <div className={`cl-notif cl-notif-${latest.kind}`} role="status" aria-live="polite">
      <StatusKindGlyph kind={latest.kind} className="cl-notif-icon" />
      <div className="cl-notif-text">
        <div className="cl-notif-title">{latest.title}</div>
        {latest.subtitle && <div className="cl-notif-sub">{latest.subtitle}</div>}
      </div>
    </div>
  )
})
