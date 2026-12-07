import { type CSSProperties } from 'react'
import { type AppId, APPS, RELEASED_APP_IDS } from '../../state/apps'
import { useAppIcon, useScreenProfile } from '../../state/hooks'
import {
  DEFAULT_PINNED_SIDEBAR_APPS,
  DEFAULT_SIDEBAR_SLOTS,
  MAX_PINNED_SIDEBAR_APPS,
  sidebarApps,
} from '../../state/navigation'
import { useCabin } from '../../state/store'
import { useText } from '../../state/text'
import { Group, Page } from './components'
import { DragHandleGlyph, CloseGlyph, StepArrowGlyph } from './glyphs'
import { type PointerReorderState, usePointerReorder } from './usePointerReorder'

export function SidebarSettingsPage() {
  const text = useText()
  const w = text.settings.sidebar
  const pinned = useCabin((state) => state.sidebarPinnedApps)
  const recents = useCabin((state) => state.navigation.recents)
  const toggleSidebarPin = useCabin((state) => state.toggleSidebarPin)
  const moveSidebarPin = useCabin((state) => state.moveSidebarPin)
  const stepSidebarPin = useCabin((state) => state.stepSidebarPin)
  const resetSidebarPinnedApps = useCabin((state) => state.resetSidebarPinnedApps)

  const room = useScreenProfile().recents ?? DEFAULT_SIDEBAR_SLOTS
  const liveApps = sidebarApps(recents, room, pinned)
  const shownPinnedCount = Math.min(pinned.length, room)
  const standbyCount = Math.max(0, pinned.length - room)
  const isDefault =
    pinned.length === DEFAULT_PINNED_SIDEBAR_APPS.length &&
    pinned.every((app, idx) => app === DEFAULT_PINNED_SIDEBAR_APPS[idx])

  const reorder = usePointerReorder(pinned, moveSidebarPin)

  return (
    <Page title={w.title}>
      <Group header={w.previewHeader} footer={w.previewFooter(room, MAX_PINNED_SIDEBAR_APPS)}>
        <div className="sidebar-preview-wrap">
          <div className="sidebar-preview-slots">
            {liveApps.map((app, index) => (
              <SidebarSlotPreview key={`${app}-${index}`} app={app} isPinned={index < shownPinnedCount} />
            ))}
          </div>
          {standbyCount > 0 && <p className="sidebar-standby-note">{w.standbyNote(standbyCount)}</p>}
        </div>
      </Group>

      <Group header={w.pinnedOrderHeader} footer={w.pinnedOrderFooter}>
        {pinned.length === 0 ? (
          <div className="settings-row sidebar-empty-note">{w.emptyPinned}</div>
        ) : (
          <div className={reorder.draggingId ? 'reorder-list is-dragging' : 'reorder-list'}>
            {pinned.map((app, index) => {
              const isDragging = reorder.draggingId === app
              const displacement = isDragging ? 0 : reorder.displacementFor(app)
              return (
                <PinnedAppRow
                  key={app}
                  app={app}
                  index={index}
                  total={pinned.length}
                  isDragging={isDragging}
                  displacement={displacement}
                  offsetY={isDragging ? reorder.offsetY : 0}
                  registerRow={reorder.registerRow(app)}
                  handleProps={reorder.handleProps(app)}
                  onStep={(delta) => {
                    reorder.capturePositions(app)
                    stepSidebarPin(app, delta)
                  }}
                  onUnpin={() => {
                    reorder.capturePositions()
                    toggleSidebarPin(app)
                  }}
                />
              )
            })}
          </div>
        )}
      </Group>

      <Group header={w.pickerHeader} footer={w.pickerFooter(MAX_PINNED_SIDEBAR_APPS)}>
        <div className="sidebar-picker-grid">
          {RELEASED_APP_IDS.map((app) => {
            const pinIndex = pinned.indexOf(app)
            const isPinned = pinIndex !== -1
            const disabled = !isPinned && pinned.length >= MAX_PINNED_SIDEBAR_APPS
            return (
              <SidebarPickerTile
                key={app}
                app={app}
                pinNumber={isPinned ? pinIndex + 1 : null}
                disabled={disabled}
                onToggle={() => toggleSidebarPin(app)}
              />
            )
          })}
        </div>
      </Group>

      <Group footer={w.resetFooter}>
        <button
          type="button"
          className="settings-row settings-action"
          disabled={isDefault}
          onClick={() => {
            reorder.capturePositions()
            resetSidebarPinnedApps()
          }}
        >
          {w.reset}
        </button>
      </Group>
    </Page>
  )
}

function SidebarSlotPreview({ app, isPinned }: { app: AppId; isPinned: boolean }) {
  const icon = useAppIcon(APPS[app].icon)
  const text = useText()
  const w = text.settings.sidebar
  return (
    <div className={isPinned ? 'sidebar-slot-card pinned' : 'sidebar-slot-card recent'}>
      <img className="sidebar-slot-icon" src={icon} alt="" />
      <span className="sidebar-slot-name">{text.apps[app]}</span>
      <span className={isPinned ? 'sidebar-slot-badge pinned' : 'sidebar-slot-badge'}>
        {isPinned ? w.pinnedSlot : w.recentSlot}
      </span>
    </div>
  )
}

function PinnedAppRow({
  app,
  index,
  total,
  isDragging,
  displacement,
  offsetY,
  registerRow,
  handleProps,
  onStep,
  onUnpin,
}: {
  app: AppId
  index: number
  total: number
  isDragging: boolean
  displacement: number
  offsetY: number
  registerRow: (el: HTMLElement | null) => void
  handleProps: ReturnType<PointerReorderState<AppId>['handleProps']>
  onStep: (delta: -1 | 1) => void
  onUnpin: () => void
}) {
  const text = useText()
  const w = text.settings.sidebar
  const icon = useAppIcon(APPS[app].icon)
  const classes = ['settings-row', 'layout-app-row']
  if (isDragging) classes.push('dragging')

  const style: CSSProperties | undefined = isDragging
    ? { transform: `translateY(${offsetY}px)` }
    : displacement !== 0
      ? { transform: `translateY(${displacement}px)` }
      : undefined

  return (
    <div ref={registerRow} className={classes.join(' ')} style={style}>
      <span className="layout-app-index pinned">{index + 1}</span>
      <img className="settings-app-icon" src={icon} alt="" />
      <span className="settings-label">{text.apps[app]}</span>
      <div className="layout-row-actions">
        <button
          type="button"
          className="layout-icon-btn"
          aria-label={w.moveUp(text.apps[app])}
          disabled={index === 0}
          onClick={() => onStep(-1)}
        >
          <StepArrowGlyph direction="up" />
        </button>
        <button
          type="button"
          className="layout-icon-btn"
          aria-label={w.moveDown(text.apps[app])}
          disabled={index === total - 1}
          onClick={() => onStep(1)}
        >
          <StepArrowGlyph direction="down" />
        </button>
        <button
          type="button"
          className="layout-icon-btn subtle"
          aria-label={w.unpinApp(text.apps[app])}
          onClick={onUnpin}
        >
          <CloseGlyph />
        </button>
        <button type="button" className="layout-drag-handle" aria-label={w.dragHandle(text.apps[app])} {...handleProps}>
          <DragHandleGlyph />
        </button>
      </div>
    </div>
  )
}

function SidebarPickerTile({
  app,
  pinNumber,
  disabled,
  onToggle,
}: {
  app: AppId
  pinNumber: number | null
  disabled: boolean
  onToggle: () => void
}) {
  const icon = useAppIcon(APPS[app].icon)
  const text = useText()
  const w = text.settings.sidebar
  const isPinned = pinNumber !== null
  return (
    <button
      type="button"
      className={isPinned ? 'sidebar-picker-tile pinned' : 'sidebar-picker-tile'}
      aria-pressed={isPinned}
      aria-label={isPinned ? w.unpinApp(text.apps[app]) : w.pinApp(text.apps[app])}
      disabled={disabled}
      onClick={onToggle}
    >
      <span className="sidebar-picker-icon-wrap">
        <img src={icon} alt="" />
        {pinNumber !== null && <span className="sidebar-picker-badge">{pinNumber}</span>}
      </span>
      <span className="sidebar-picker-name">{text.apps[app]}</span>
    </button>
  )
}
