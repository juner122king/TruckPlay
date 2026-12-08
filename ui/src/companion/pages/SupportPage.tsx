import type { ReactNode } from 'react'
import { PageTabs } from '../room/parts'
import { AboutPanel } from './About'
import { SetupPanel } from './Setup'
import type { PageProps } from './page'

export type SupportTab = 'install' | 'about'

/**
 * Games & Support (wide two-column): combines Game Setup (plugin verification, reinstall, uninstall)
 * and Diagnostics & About (version, update status, live diagnostics, logs, copy report, replay tutorial).
 */
export function SupportPage(
  props: PageProps & {
    tab: SupportTab
    onTabChange(tab: SupportTab): void
  },
) {
  const { cw, tab, onTabChange } = props
  const w = cw.support
  const tabs: ReactNode = (
    <PageTabs
      label={w.title}
      active={tab}
      onChange={onTabChange}
      tabs={[
        { id: 'install', label: w.tabs.install },
        { id: 'about', label: w.tabs.about },
      ]}
    />
  )

  return tab === 'install' ? <SetupPanel {...props} tabs={tabs} /> : <AboutPanel {...props} tabs={tabs} />
}
