import { AssistCanvas } from '../assist/AssistCanvas'
import { resolveEffectiveAccent } from '../clusterMeta'
import { DialGauge, SpeedLimitSign } from '../components/DialGauge'
import { NavGuidance } from '../components/NavGuidance'
import {
  type ClusterState,
  computeRpmScale,
  computeShiftHint,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
  preview?: boolean
  sweepProgress?: number | null
  topSlotOccupied?: boolean
}

const formatRpmHundred = (v: number): string => String(Math.round(v / 100))

export function AssistView({ state, preview = false, sweepProgress = null, topSlotOccupied = false }: Props) {
  const { telemetry: t, settings, profile, truck, engine, nav, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const rpm = computeRpmScale(t, engine, truck?.id)
  const gear = formatGearLabel(t)
  const gearText = `${gear.mode}${gear.number}`
  const shiftHint = computeShiftHint(t, engine, truck?.id)
  const cruiseSpd = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null
  const evPower = Math.round(((t.effectiveThrottle ?? 0) - (t.effectiveBrake ?? 0) * 0.65) * 420)
  const effectiveAccent = resolveEffectiveAccent(settings, truck)

  const speedLimitSlot = settings.showSpeedLimit ? (
    <SpeedLimitSign
      limitMs={t.navigationSpeedLimit}
      nextLimitMs={nav?.nextSpeedLimit}
      mph={mph}
      isAts={isAts}
      currentSpeedMs={t.speed}
    />
  ) : null

  return (
    <div className="cl-assist-view">
      <AssistCanvas state={state} preview={preview} />

      {/* Left pinned speedometer matching DialsView geometry & active gaugeStyle */}
      <div className="cl-assist-left-dial">
        <DialGauge
          value={spd}
          max={maxSpd}
          label={speedUnit(mph)}
          accent={effectiveAccent}
          style={settings.gaugeStyle}
          sweepProgress={sweepProgress}
          targetValue={cruiseSpd}
          bottomSlot={speedLimitSlot}
          majorTicks={mph ? 9 : 7}
        />
      </div>

      {/* Right mirrored tachometer / EV power dial */}
      <div className="cl-assist-right-dial">
        {profile.electric ? (
          <DialGauge
            value={Math.abs(evPower)}
            max={450}
            displayValue={String(evPower)}
            label="kW"
            sublabel={evPower < 0 ? (zh ? '能量回收' : 'REGEN') : zh ? '电驱输出' : 'POWER'}
            accent={effectiveAccent}
            style={settings.gaugeStyle}
            sweepProgress={sweepProgress}
            badge={settings.showGear ? gearText : null}
            majorTicks={6}
            evMode
          />
        ) : (
          <DialGauge
            value={Math.round(t.engineRpm)}
            max={rpm.maxRpm}
            label="×100 RPM"
            accent={effectiveAccent}
            style={settings.gaugeStyle}
            sweepProgress={sweepProgress}
            ecoBand={rpm.ecoBand}
            redlineStart={rpm.redlineStart}
            badge={settings.showGear ? gearText : null}
            shiftHint={shiftHint}
            majorTicks={rpm.majorTicks}
            tickFormatter={formatRpmHundred}
          />
        )}
      </div>

      {/* Unified top-center turn guidance, lanes & arrival ETA */}
      <NavGuidance state={state} variant="floating" avoidOverlap={topSlotOccupied} />
    </div>
  )
}
