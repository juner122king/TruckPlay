import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createDemoState } from '../state/clusterStore'
import { WarningStrip } from './WarningStrip'
import { areWarningPropsEqual } from './warningFlags'

describe('WarningStrip engine brake indicator', () => {
  it('shows stage number when motorBrake is active and engine has multiple positions', () => {
    const base = createDemoState()
    const state = {
      ...base,
      telemetry: {
        ...base.telemetry,
        motorBrake: true,
        motorBrakeLevel: 2,
        motorBrakeSteps: 3,
      },
    }
    const html = renderToStaticMarkup(<WarningStrip state={state} />)
    expect(html).toContain('title="Engine Brake 2"')
    expect(html).toContain('<span class="cl-lamp-num">2</span>')
  })

  it('omits stage number for single-stage engine brake switches', () => {
    const base = createDemoState()
    const state = {
      ...base,
      telemetry: {
        ...base.telemetry,
        motorBrake: true,
        motorBrakeLevel: 1,
        motorBrakeSteps: 1,
      },
    }
    const html = renderToStaticMarkup(<WarningStrip state={state} />)
    expect(html).toContain('title="Engine Brake"')
    expect(html).not.toContain('cl-lamp-num')
  })

  it('omits stage number when memory stage is unavailable (fallback)', () => {
    const base = createDemoState()
    const state = {
      ...base,
      telemetry: {
        ...base.telemetry,
        motorBrake: true,
        motorBrakeLevel: 0,
        motorBrakeSteps: 0,
      },
    }
    const html = renderToStaticMarkup(<WarningStrip state={state} />)
    expect(html).toContain('title="Engine Brake"')
    expect(html).not.toContain('cl-lamp-num')
  })

  it('hides engine brake lamp when inactive even if a previous stage is remembered', () => {
    const base = createDemoState()
    const state = {
      ...base,
      telemetry: {
        ...base.telemetry,
        motorBrake: false,
        motorBrakeLevel: 3,
        motorBrakeSteps: 3,
      },
    }
    const html = renderToStaticMarkup(<WarningStrip state={state} />)
    expect(html).not.toContain('Engine Brake')
  })

  it('invalidates memo comparison when motorBrakeLevel or motorBrakeSteps changes', () => {
    const base = createDemoState()
    const a = {
      ...base,
      telemetry: { ...base.telemetry, motorBrake: true, motorBrakeLevel: 1, motorBrakeSteps: 3 },
    }
    const b = {
      ...base,
      telemetry: { ...base.telemetry, motorBrake: true, motorBrakeLevel: 2, motorBrakeSteps: 3 },
    }
    const c = {
      ...base,
      telemetry: { ...base.telemetry, motorBrake: true, motorBrakeLevel: 1, motorBrakeSteps: 1 },
    }
    expect(areWarningPropsEqual({ state: a }, { state: a })).toBe(true)
    expect(areWarningPropsEqual({ state: a }, { state: b })).toBe(false)
    expect(areWarningPropsEqual({ state: a }, { state: c })).toBe(false)
  })
})
