import { useState } from 'react'
import { PageTabs, Panel } from '../room/parts'
import { ControlsTab } from './Controls'
import { AppearanceTab } from './Customize'
import type { PageProps } from './page'

export type CabinTab = 'appearance' | 'controls'

/**
 * Look & Controls: unified cockpit customization combining Appearance (screen layout strip, wallpapers,
 * app icons) and Controls & Keys (screen interaction key/presets, pointer speed, media & brightness shortcuts).
 */
export function CabinPage(props: PageProps) {
  const [tab, setTab] = useState<CabinTab>('appearance')
  const w = props.cw.cabin
  return (
    <Panel
      place="page"
      title={w.title}
      sub={w.sub}
      contentKey={tab}
      tabs={
        <PageTabs<CabinTab>
          label={w.title}
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'appearance', label: w.tabs.appearance },
            { id: 'controls', label: w.tabs.controls },
          ]}
        />
      }
    >
      {tab === 'appearance' ? <AppearanceTab {...props} /> : <ControlsTab {...props} />}
    </Panel>
  )
}
