import { type CSSProperties, useState } from 'react'
import { type DashboardWidget, type DashboardWidgetSide, isDefaultDashboardConfig } from '../../state/dashboardLayout'
import { useCabin } from '../../state/store'
import { useText } from '../../state/text'
import { CheckRow, Group, Page, SwitchRow } from './components'
import { DragHandleGlyph, StepArrowGlyph } from './glyphs'
import { type PointerReorderState, usePointerReorder } from './usePointerReorder'

const SIDES: readonly DashboardWidgetSide[] = ['right', 'left']

/**
 * Settings › Dashboard:
 * - Drag / arrow priority reordering + per-widget visibility switch for all 5 widgets.
 * - Widget column side selector (right default / left near LHD driver).
 * - Urgent vehicle alert auto-elevation toggle.
 * - Full-screen map while driving toggle (30 km/h, 30 s idle, paused during live video playback).
 * - Two-step reset to default layout.
 */
export function DashboardSettingsPage() {
  const text = useText()
  const w = text.settings.dashboardLayout
  const widgets = useCabin((state) => state.dashboardWidgets)
  const layout = useCabin((state) => state.dashboardLayout)
  const mapGrows = useCabin((state) => state.mapGrows)
  const setWidget = useCabin((state) => state.setDashboardWidget)
  const moveWidget = useCabin((state) => state.moveDashboardWidget)
  const stepWidget = useCabin((state) => state.stepDashboardWidget)
  const setSide = useCabin((state) => state.setDashboardSide)
  const setElevateAlerts = useCabin((state) => state.setDashboardElevateAlerts)
  const setMapGrows = useCabin((state) => state.setMapGrows)
  const resetLayout = useCabin((state) => state.resetDashboardLayout)

  const isDefault = isDefaultDashboardConfig(widgets, layout)
  const [confirmReset, setConfirmReset] = useState(false)
  const showingConfirmReset = confirmReset && !isDefault

  const reorder = usePointerReorder(layout.order, moveWidget)

  return (
    <Page title={text.settings.dashboard}>
      <Group header={w.widgetsHeader} footer={w.widgetsFooter}>
        <div className={reorder.draggingId ? 'reorder-list is-dragging' : 'reorder-list'}>
          {layout.order.map((widget, index) => {
            const isDragging = reorder.draggingId === widget
            const displacement = isDragging ? 0 : reorder.displacementFor(widget)
            return (
              <DashboardWidgetRow
                key={widget}
                widget={widget}
                label={text.dashboard.widgets[widget]}
                enabled={widgets[widget]}
                index={index}
                total={layout.order.length}
                isDragging={isDragging}
                displacement={displacement}
                offsetY={isDragging ? reorder.offsetY : 0}
                registerRow={reorder.registerRow(widget)}
                handleProps={reorder.handleProps(widget)}
                onToggle={(on) => setWidget(widget, on)}
                onStep={(delta) => {
                  reorder.capturePositions(widget)
                  stepWidget(widget, delta)
                }}
              />
            )
          })}
        </div>
      </Group>

      <Group header={w.positionHeader}>
        {SIDES.map((side) => (
          <CheckRow key={side} label={w.sides[side]} on={layout.side === side} onPick={() => setSide(side)} />
        ))}
      </Group>

      <Group footer={w.elevateAlertsFooter}>
        <SwitchRow label={w.elevateAlerts} on={layout.elevateAlerts} onToggle={setElevateAlerts} />
      </Group>

      <Group footer={text.settings.mapWhileDrivingFooter}>
        <SwitchRow label={text.settings.mapWhileDriving} on={mapGrows} onToggle={setMapGrows} />
      </Group>

      <Group footer={w.resetFooter}>
        {!showingConfirmReset ? (
          <button
            type="button"
            className="settings-row settings-action"
            disabled={isDefault}
            onClick={() => setConfirmReset(true)}
          >
            {w.reset}
          </button>
        ) : (
          <div className="settings-confirm-row">
            <button
              type="button"
              className="settings-row settings-action destructive"
              onClick={() => {
                reorder.capturePositions()
                resetLayout()
                setConfirmReset(false)
              }}
            >
              {w.confirmReset}
            </button>
            <button type="button" className="settings-row settings-action" onClick={() => setConfirmReset(false)}>
              {w.cancel}
            </button>
          </div>
        )}
      </Group>
    </Page>
  )
}

function DashboardWidgetRow({
  widget,
  label,
  enabled,
  index,
  total,
  isDragging,
  displacement,
  offsetY,
  registerRow,
  handleProps,
  onToggle,
  onStep,
}: {
  widget: DashboardWidget
  label: string
  enabled: boolean
  index: number
  total: number
  isDragging: boolean
  displacement: number
  offsetY: number
  registerRow: (el: HTMLElement | null) => void
  handleProps: ReturnType<PointerReorderState<DashboardWidget>['handleProps']>
  onToggle: (on: boolean) => void
  onStep: (delta: -1 | 1) => void
}) {
  const text = useText()
  const w = text.settings.dashboardLayout
  const classes = ['settings-row', 'layout-app-row']
  if (isDragging) classes.push('dragging')
  if (!enabled) classes.push('hidden-app')

  const style: CSSProperties | undefined = isDragging
    ? { transform: `translateY(${offsetY}px)` }
    : displacement !== 0
      ? { transform: `translateY(${displacement}px)` }
      : undefined

  return (
    <div ref={registerRow} className={classes.join(' ')} style={style} data-widget={widget}>
      <span className="layout-app-index">{index + 1}</span>
      <span className="settings-label">{label}</span>
      <div className="layout-row-actions">
        <button
          type="button"
          className="layout-icon-btn"
          aria-label={w.moveUp(label)}
          disabled={index === 0}
          onClick={() => onStep(-1)}
        >
          <StepArrowGlyph direction="up" />
        </button>
        <button
          type="button"
          className="layout-icon-btn"
          aria-label={w.moveDown(label)}
          disabled={index === total - 1}
          onClick={() => onStep(1)}
        >
          <StepArrowGlyph direction="down" />
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={label}
          className={enabled ? 'apple-switch on' : 'apple-switch'}
          onClick={() => onToggle(!enabled)}
        >
          <span className="apple-switch-thumb" />
        </button>
        <button type="button" className="layout-drag-handle" aria-label={w.dragHandle(label)} {...handleProps}>
          <DragHandleGlyph />
        </button>
      </div>
    </div>
  )
}
