import type { DashboardWidget } from '../state/dashboardLayout'
import { WIDGET_REGISTRY } from './widgetRegistry'

/** Renders the ordered, slot-capped Dashboard widget column. */
export function DashboardWidgetColumn({
  visible,
  onNotify,
}: {
  visible: readonly DashboardWidget[]
  onNotify?: (message: string) => void
}) {
  return (
    <div className="widgets" hidden={visible.length === 0} data-count={visible.length}>
      {visible.map((widget) => {
        const Card = WIDGET_REGISTRY[widget]
        return (
          <div key={widget} className="widget-slot open" data-widget={widget}>
            <Card onNotify={onNotify} />
          </div>
        )
      })}
    </div>
  )
}
