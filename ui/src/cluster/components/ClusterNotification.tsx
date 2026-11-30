import type { ClusterNotificationItem } from '../state/clusterStore'

interface Props {
  items: ClusterNotificationItem[]
  enabled: boolean
}

export function ClusterNotification({ items, enabled }: Props) {
  if (!enabled || items.length === 0) return null
  const latest = items[items.length - 1]
  return (
    <div className={`cl-notif cl-notif-${latest.kind}`}>
      <div className="cl-notif-dot" />
      <div className="cl-notif-text">
        <div className="cl-notif-title">{latest.title}</div>
        {latest.subtitle && <div className="cl-notif-sub">{latest.subtitle}</div>}
      </div>
    </div>
  )
}
