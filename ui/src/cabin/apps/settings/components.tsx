import { type CSSProperties, type ReactNode, useContext, useState } from 'react'
import { useText } from '../../state/text'
import { CheckGlyph, ChevronGlyph } from './glyphs'
import { SettingsLayoutContext, useSettings } from './settings'

/** How far the list scrolls before its large title is under the bar (settings.css: .settings-large-title). */
const LARGE_TITLE_HEIGHT = 56

/**
 * A settings page: its content scrolling under a bar that holds the back button (when appropriate) and title.
 * In compact single-column mode, the list has a large title at the top; in wide split-view mode, the detail pane
 * hides the back button on top-level categories and centers cards cleanly.
 */
export function Page({ title, list = false, children }: { title: string; list?: boolean; children: ReactNode }) {
  const text = useText()
  const back = useSettings((state) => state.back)
  const { split, showBack } = useContext(SettingsLayoutContext)
  const [scrolled, setScrolled] = useState(false)
  const [largeTitleGone, setLargeTitleGone] = useState(false)
  const topTitleAlwaysShown = !list
  const barTitleShown = topTitleAlwaysShown || largeTitleGone

  return (
    <>
      <div
        className={list ? 'settings-scroll list' : split ? 'settings-scroll split-detail' : 'settings-scroll'}
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop
          setScrolled(top > 0)
          setLargeTitleGone(top > LARGE_TITLE_HEIGHT)
        }}
      >
        <div className={split && !list ? 'settings-detail-inner' : 'settings-column-inner'}>
          {list && <h1 className="settings-large-title">{title}</h1>}
          {children}
        </div>
      </div>
      <header className={scrolled ? 'settings-bar scrolled' : 'settings-bar'}>
        {!list && showBack && (
          <button type="button" className="settings-back" aria-label={text.settings.back} onClick={back}>
            <ChevronGlyph back />
          </button>
        )}
        <div className={barTitleShown ? 'settings-bar-title shown' : 'settings-bar-title'}>{title}</div>
      </header>
    </>
  )
}

export function Group({ header, footer, children }: { header?: string; footer?: string; children: ReactNode }) {
  return (
    <div className="settings-group">
      {header && <h2 className="settings-group-header">{header}</h2>}
      <div className="settings-card">{children}</div>
      {footer && <p className="settings-group-footer">{footer}</p>}
    </div>
  )
}

export interface RowLabel {
  label: string
  /** A coloured tile with a white glyph before the label (rows on the list have one). */
  tile?: string
  icon?: ReactNode
}

export function RowStart({ label, tile, icon }: RowLabel) {
  return (
    <>
      {tile && (
        <span className="settings-tile" style={{ background: tile } as CSSProperties}>
          {icon}
        </span>
      )}
      <span className="settings-label">{label}</span>
    </>
  )
}

/** A row that opens a page (or selects a category in split-view). */
export function NavRow({
  value,
  selected = false,
  compactChevron = true,
  onOpen,
  ...start
}: RowLabel & {
  value?: string
  selected?: boolean
  compactChevron?: boolean
  onOpen: () => void
}) {
  const classes = ['settings-row']
  if (start.tile) classes.push('with-tile')
  if (selected) classes.push('selected')
  return (
    <button type="button" aria-current={selected ? 'page' : undefined} className={classes.join(' ')} onClick={onOpen}>
      <RowStart {...start} />
      {value && <span className="settings-value">{value}</span>}
      {compactChevron && (
        <span className="settings-chevron">
          <ChevronGlyph />
        </span>
      )}
    </button>
  )
}

/** A row with a switch; the whole row flips it (a big target on a truck's screen). */
export function SwitchRow({ on, onToggle, ...start }: RowLabel & { on: boolean; onToggle: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className={start.tile ? 'settings-row with-tile' : 'settings-row'}
      onClick={() => onToggle(!on)}
    >
      <RowStart {...start} />
      <span className={on ? 'apple-switch on' : 'apple-switch'} aria-hidden>
        <span className="apple-switch-thumb" />
      </span>
    </button>
  )
}

/** A row picked from those in its card, a blue tick on the one picked. */
export function CheckRow({ label, on, onPick }: { label: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} className="settings-row" onClick={onPick}>
      <span className="settings-label">{label}</span>
      {on && (
        <span className="settings-check">
          <CheckGlyph />
        </span>
      )}
    </button>
  )
}
