import { DEMO_CHANNEL, type DemoCommand, type DemoReport } from '../shared/demoProtocol'
import { IS_DEMO } from '../shared/host'
import { showMapAt } from './maps/mapData'
import { setIcons, useLooks } from './state/looks'
import { buttonAt } from './shell/clickThrough'
import { routeKey } from './state/navigation'
import { go, useCabin, useLive } from './state/store'
import './demo.css'

export { DEMO_CHANNEL, type DemoCommand, type DemoReport }

export function installDemo(): void {
  if (!IS_DEMO) return
  document.documentElement.classList.add('demo')
  // Part of the companion's window, so no right-click menu either (companion/main.tsx).
  document.addEventListener('contextmenu', (event) => event.preventDefault())
  const cabin = useCabin.getState()
  cabin.setAppearanceMode('dark')
  // Starts off, on Home, until the onboarding powers it on.
  useCabin.setState({
    power: { phase: 'off', since: performance.now(), observed: true },
    navigation: { ...cabin.navigation, route: { kind: 'home' }, base: 'home' },
  })

  const report = (message: DemoReport) =>
    window.parent.postMessage({ channel: DEMO_CHANNEL, ...message }, location.origin)
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== location.origin || event.source !== window.parent) return
    const data = event.data as { channel?: string } & DemoCommand
    if (data?.channel !== DEMO_CHANNEL) return
    switch (data.type) {
      case 'power': {
        const now = performance.now()
        // On: straight to the WestPlay intro (the phone connecting), as when WestPlay starts mid-drive.
        useCabin.setState({ power: { phase: data.on ? 'connecting' : 'off', since: now, observed: true } })
        break
      }
      case 'go': {
        const route = useCabin.getState().navigation.route
        // Where to, not which button: told twice, it's still there (the Home button, pressed on Home, would
        // go on to the Dashboard).
        if (data.to === 'home') {
          go({ type: 'showHome' })
        } else if (data.to === 'dashboard') {
          go({ type: 'showDashboard' })
        } else {
          go({ type: 'openApp', app: data.to }, route.kind === 'home' ? 'home' : 'sidebar')
        }
        break
      }
      case 'locate': {
        const box = document.querySelector(data.target)?.getBoundingClientRect()
        report({
          type: 'located',
          id: data.id,
          rect: box && box.width > 0 ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
        })
        break
      }
      case 'tap':
        document.querySelector<HTMLElement>(data.target)?.click()
        break
      case 'press': {
        // What's there; during a screen's animation (its view transition covers the page), the button there
        // by layout, as the cab's own clicks do then (shell/clickThrough.ts).
        const at = document.elementFromPoint(data.x, data.y)?.closest<HTMLElement>('button, a, [role="button"], .app')
        ;(at ?? buttonAt(data.x, data.y))?.click()
        break
      }
      case 'map':
        showMapAt(data.base, data.built)
        break
      case 'away':
        document.documentElement.toggleAttribute('data-away', data.away)
        break
      case 'language':
        useLive.setState({ gameLanguage: data.code })
        break
      case 'looks':
        useLooks.setState({ custom: data.custom, base: data.base })
        setIcons({ iconSet: data.iconSet, iconStyle: data.iconStyle })
        // None chosen: the demo's own (above).
        if (data.wallpaper) useCabin.setState({ wallpaperId: data.wallpaper })
        break
    }
  })
  report({ type: 'ready' })
  let route = routeKey(useCabin.getState().navigation.route)
  report({ type: 'route', route })
  useCabin.subscribe((state) => {
    const now = routeKey(state.navigation.route)
    if (now === route) return
    route = now
    report({ type: 'route', route })
  })
}
