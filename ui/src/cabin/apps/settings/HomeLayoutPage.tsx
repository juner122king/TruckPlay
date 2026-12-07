import { type CSSProperties, Fragment, useMemo, useState } from 'react'
import { isInHost } from '../../../shared/host'
import { type AppId, APPS, RELEASED_APP_IDS } from '../../state/apps'
import {
  HOME_DENSITIES,
  hiddenHomeApps,
  isDefaultHomeLayout,
  isLockedVisibleApp,
  visibleHomeApps,
} from '../../state/homeLayout'
import { useAppIcon, useLook, useOemStrip, useScreenProfile } from '../../state/hooks'
import { frameInsets, NO_INSETS, OEM_STRIPS } from '../../state/oem'
import { pageHeight, SCREEN_HEIGHT, SCREEN_WIDTH } from '../../state/screen'
import { useCabin, useLive } from '../../state/store'
import { useText } from '../../state/text'
import { textScale } from '../../state/textSize'
import { homePageSize, pagesOf } from '../../home/pages'
import { CheckRow, Group, Page, SwitchRow } from './components'
import { DragHandleGlyph, HideGlyph, PlusGlyph, StepArrowGlyph } from './glyphs'
import { type PointerReorderState, usePointerReorder } from './usePointerReorder'

/** Computes the current cabin screen's Home grid capacity (`columns x rows`) so Settings matches Home 1:1. */
function useHomeGridCapacity() {
  const profile = useScreenProfile()
  const stripId = useOemStrip()
  const layout = useLive((state) => state.screenLayout)
  const scale = textScale(useCabin((state) => state.textSize))
  const density = useCabin((state) => state.homeLayout.density)
  const showLabels = useCabin((state) => state.homeLayout.showLabels)

  const insets = stripId ? frameInsets(OEM_STRIPS[stripId].insets, layout) : NO_INSETS
  const totalHeight = layout
    ? pageHeight(layout)
    : typeof window !== 'undefined' && !isInHost()
      ? window.innerHeight
      : SCREEN_HEIGHT
  const totalWidth = layout
    ? SCREEN_WIDTH
    : typeof window !== 'undefined' && !isInHost()
      ? window.innerWidth
      : SCREEN_WIDTH
  const edge = profile.edge ?? 16
  const unscaledHeight = (totalHeight - insets.bottom) / profile.scale
  const compactSidebar = unscaledHeight <= 520
  const sidebarWidth = compactSidebar ? 80 : 104
  const homeWidth = Math.max(200, (totalWidth - insets.left) / profile.scale - (edge + sidebarWidth + 2 * edge))
  const homeHeight = Math.max(180, unscaledHeight - 2 * edge)

  return useMemo(
    () => homePageSize(homeWidth, homeHeight, scale, { density, showLabels }),
    [homeWidth, homeHeight, scale, density, showLabels],
  )
}

export function HomeLayoutPage() {
  const text = useText()
  const w = text.settings.homeLayout
  const homeLayout = useCabin((state) => state.homeLayout)
  const moveHomeApp = useCabin((state) => state.moveHomeApp)
  const stepHomeApp = useCabin((state) => state.stepHomeApp)
  const toggleHomeAppHidden = useCabin((state) => state.toggleHomeAppHidden)
  const setHomeDensity = useCabin((state) => state.setHomeDensity)
  const setHomeShowLabels = useCabin((state) => state.setHomeShowLabels)
  const resetHomeLayout = useCabin((state) => state.resetHomeLayout)

  const visible = useMemo(() => visibleHomeApps(homeLayout), [homeLayout])
  const hidden = useMemo(() => hiddenHomeApps(homeLayout), [homeLayout])
  const grid = useHomeGridCapacity()
  const perPage = Math.max(1, grid.columns * grid.rows)
  const pages = useMemo(() => pagesOf(visible, perPage), [visible, perPage])
  const isDefault = isDefaultHomeLayout(homeLayout)

  const [confirmReset, setConfirmReset] = useState(false)
  const showingConfirmReset = confirmReset && !isDefault

  const reorder = usePointerReorder(visible, moveHomeApp)

  return (
    <Page title={w.title}>
      <Group header={w.previewHeader}>
        <HomePreviewCard
          pages={pages}
          columns={grid.columns}
          rows={grid.rows}
          showLabels={homeLayout.showLabels}
          visibleCount={visible.length}
          totalCount={RELEASED_APP_IDS.length}
        />
      </Group>

      <Group header={w.gridHeader} footer={w.densityFooter}>
        {HOME_DENSITIES.map((choice) => (
          <CheckRow
            key={choice}
            label={w.density[choice]}
            on={homeLayout.density === choice}
            onPick={() => setHomeDensity(choice)}
          />
        ))}
        <SwitchRow label={w.showLabels} on={homeLayout.showLabels} onToggle={setHomeShowLabels} />
      </Group>

      <Group header={w.visibleAppsHeader} footer={w.visibleAppsFooter}>
        <div className={reorder.draggingId ? 'reorder-list is-dragging' : 'reorder-list'}>
          {visible.map((app, index) => {
            const startsNewPage = index % perPage === 0
            const pageNumber = Math.floor(index / perPage) + 1
            const isDragging = reorder.draggingId === app
            const displacement = isDragging ? 0 : reorder.displacementFor(app)
            return (
              <Fragment key={app}>
                {startsNewPage && (
                  <div className="layout-page-divider" aria-hidden>
                    <span>{w.pageBreak(pageNumber)}</span>
                  </div>
                )}
                <VisibleAppRow
                  app={app}
                  index={index}
                  total={visible.length}
                  isDragging={isDragging}
                  displacement={displacement}
                  offsetY={isDragging ? reorder.offsetY : 0}
                  registerRow={reorder.registerRow(app)}
                  handleProps={reorder.handleProps(app)}
                  onStep={(delta) => {
                    reorder.capturePositions(app)
                    stepHomeApp(app, delta)
                  }}
                  onHide={() => {
                    reorder.capturePositions()
                    toggleHomeAppHidden(app)
                  }}
                />
              </Fragment>
            )
          })}
        </div>
      </Group>

      {hidden.length > 0 && (
        <Group header={w.hiddenAppsHeader} footer={w.hiddenAppsFooter}>
          {hidden.map((app) => (
            <HiddenAppRow
              key={app}
              app={app}
              onShow={() => {
                reorder.capturePositions(app)
                toggleHomeAppHidden(app)
              }}
            />
          ))}
        </Group>
      )}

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
                resetHomeLayout()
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

function HomePreviewCard({
  pages,
  columns,
  rows,
  showLabels,
  visibleCount,
  totalCount,
}: {
  pages: AppId[][]
  columns: number
  rows: number
  showLabels: boolean
  visibleCount: number
  totalCount: number
}) {
  const text = useText()
  const w = text.settings.homeLayout
  const { wallpaperSrc } = useLook()
  const [previewPage, setPreviewPage] = useState(0)
  const shownIndex = Math.min(previewPage, Math.max(0, pages.length - 1))
  const currentApps = pages[shownIndex] ?? []

  return (
    <div className="layout-preview-card">
      <div className="layout-preview-screen">
        {wallpaperSrc && <img className="layout-preview-wallpaper" src={wallpaperSrc} alt="" />}
        <div className="layout-preview-sidebar" aria-hidden>
          <span className="layout-preview-clock" />
          <span className="layout-preview-dots-col">
            <span />
            <span />
            <span />
          </span>
          <span className="layout-preview-home-dot" />
        </div>
        <div
          className={showLabels ? 'layout-preview-grid' : 'layout-preview-grid no-labels'}
          style={{
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
          }}
        >
          {currentApps.map((app) => (
            <PreviewAppTile key={app} app={app} showLabel={showLabels} />
          ))}
        </div>
        {pages.length > 1 && (
          <div className="layout-preview-pager">
            {pages.map((_, idx) => (
              <button
                key={idx}
                type="button"
                className={idx === shownIndex ? 'layout-preview-dot active' : 'layout-preview-dot'}
                aria-label={w.pageBreak(idx + 1)}
                aria-pressed={idx === shownIndex}
                onClick={() => setPreviewPage(idx)}
              />
            ))}
          </div>
        )}
      </div>
      <div className="layout-preview-meta">
        <span>{w.previewStats(shownIndex + 1, pages.length, columns, rows, visibleCount, totalCount)}</span>
      </div>
    </div>
  )
}

function PreviewAppTile({ app, showLabel }: { app: AppId; showLabel: boolean }) {
  const icon = useAppIcon(APPS[app].icon)
  const text = useText()
  return (
    <div className="layout-preview-item" title={text.apps[app]}>
      <img src={icon} alt="" />
      {showLabel && <span>{text.apps[app]}</span>}
    </div>
  )
}

function VisibleAppRow({
  app,
  index,
  total,
  isDragging,
  displacement,
  offsetY,
  registerRow,
  handleProps,
  onStep,
  onHide,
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
  onHide: () => void
}) {
  const text = useText()
  const w = text.settings.homeLayout
  const icon = useAppIcon(APPS[app].icon)
  const locked = isLockedVisibleApp(app)
  const classes = ['settings-row', 'layout-app-row']
  if (isDragging) classes.push('dragging')

  const style: CSSProperties | undefined = isDragging
    ? { transform: `translateY(${offsetY}px)` }
    : displacement !== 0
      ? { transform: `translateY(${displacement}px)` }
      : undefined

  return (
    <div ref={registerRow} className={classes.join(' ')} style={style}>
      <span className="layout-app-index">{index + 1}</span>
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
        {locked ? (
          <span className="layout-required-badge">{w.requiredBadge}</span>
        ) : (
          <button
            type="button"
            className="layout-icon-btn subtle"
            aria-label={w.hideApp(text.apps[app])}
            onClick={onHide}
          >
            <HideGlyph />
          </button>
        )}
        <button type="button" className="layout-drag-handle" aria-label={w.dragHandle(text.apps[app])} {...handleProps}>
          <DragHandleGlyph />
        </button>
      </div>
    </div>
  )
}

function HiddenAppRow({ app, onShow }: { app: AppId; onShow: () => void }) {
  const text = useText()
  const w = text.settings.homeLayout
  const icon = useAppIcon(APPS[app].icon)
  return (
    <div className="settings-row layout-app-row hidden-app">
      <img className="settings-app-icon" src={icon} alt="" />
      <span className="settings-label">{text.apps[app]}</span>
      <button type="button" className="layout-restore-btn" aria-label={w.showApp(text.apps[app])} onClick={onShow}>
        <PlusGlyph />
      </button>
    </div>
  )
}
