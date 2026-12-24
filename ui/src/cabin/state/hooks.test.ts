import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useLook } from './hooks'
import { useCabin, useLive } from './store'
import { stringsFor } from './strings'

describe('stringsFor reference stability', () => {
  it('returns the exact same object reference on repeated calls for the same language', () => {
    expect(stringsFor('en_us')).toBe(stringsFor('en_us'))
    expect(stringsFor('zh_cn')).toBe(stringsFor('zh_cn'))
    expect(stringsFor('de_de')).toBe(stringsFor('de_de'))
    expect(stringsFor('en_us')).not.toBe(stringsFor('zh_cn'))
  })
})

describe('useLook telemetry isolation', () => {
  it('resolves look without subscribing directly to 20Hz telemetry ticks on useLive', () => {
    const prevCabin = useCabin.getState()
    const prevLive = useLive.getState()
    try {
      useCabin.setState({ appearanceMode: 'dark' })
      function Probe() {
        const look = useLook()
        return createElement('span', null, look.appearance)
      }
      const html = renderToStaticMarkup(createElement(Probe))
      expect(html).toBe('<span>dark</span>')

      // Updating live telemetry alone must not mutate store-driven look appearance when mode is fixed.
      useLive.setState({
        telemetry: {
          ...(prevLive.telemetry ?? {}),
          gameTime: 720,
          lowBeam: false,
        } as typeof prevLive.telemetry,
      })
      expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>dark</span>')
    } finally {
      useCabin.setState(prevCabin, true)
      useLive.setState(prevLive, true)
    }
  })
})
