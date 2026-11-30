import type { ClusterGaugeStyle } from '../../shared/host'

interface DialGaugeProps {
  value: number
  max: number
  label: string
  sublabel?: string
  accent: string
  style: ClusterGaugeStyle
  /** Optional normalized redline start (0..1), e.g. 0.8 for RPM redzone. */
  redlineStart?: number
  /** Optional eco-band range [start, end] (0..1) for truck RPM sweet spot. */
  ecoBand?: [number, number]
  /** Optional target marker value (e.g. cruise control speed). */
  targetValue?: number | null
  /** Optional center badge text (e.g. gear or cruise). */
  badge?: string | null
  badgeColor?: string
  /** Optional shift arrow ('up' | 'down'). */
  shiftHint?: 'up' | 'down' | null
  /** Number of major ticks around the arc. */
  majorTicks: number
  tickFormatter?: (v: number) => string
  size?: number
  /** Negative values for EV regen mode (center-zero style). */
  evMode?: boolean
}

const START_DEG = 135
const SWEEP_DEG = 270

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const clamped = Math.max(0.01, Math.abs(endDeg - startDeg))
  const [sx, sy] = polar(cx, cy, r, startDeg)
  const [ex, ey] = polar(cx, cy, r, endDeg)
  const large = clamped > 180 ? 1 : 0
  const sweep = endDeg >= startDeg ? 1 : 0
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${large} ${sweep} ${ex.toFixed(2)} ${ey.toFixed(2)}`
}

export function DialGauge({
  value,
  max,
  label,
  sublabel,
  accent,
  style,
  redlineStart,
  ecoBand,
  targetValue,
  badge,
  badgeColor,
  shiftHint,
  majorTicks,
  tickFormatter,
  size = 390,
  evMode = false,
}: DialGaugeProps) {
  const cx = 200
  const cy = 200
  const r = 162
  const safeMax = Math.max(1, max)
  const ratio = Math.max(0, Math.min(1, value / safeMax))
  const valueDeg = START_DEG + ratio * SWEEP_DEG

  const trackWidth = style === 'minimal' ? 8 : style === 'ring' ? 22 : style === 'arc' ? 18 : 14
  const showNeedle = style === 'sport' || style === 'classic' || style === 'flat'
  const showNumbers = style !== 'minimal' && style !== 'ring'

  const ticks = Array.from({ length: majorTicks + 1 }, (_, i) => {
    const frac = i / majorTicks
    const deg = START_DEG + frac * SWEEP_DEG
    const tickVal = frac * safeMax
    const isRed = redlineStart !== undefined && frac >= redlineStart
    const [x1, y1] = polar(cx, cy, r - trackWidth / 2 - 4, deg)
    const [x2, y2] = polar(cx, cy, r - trackWidth / 2 - (style === 'classic' ? 20 : 14), deg)
    const [tx, ty] = polar(cx, cy, r - trackWidth / 2 - 34, deg)
    return { frac, deg, tickVal, isRed, x1, y1, x2, y2, tx, ty }
  })

  const targetRatio =
    targetValue != null && targetValue > 0 ? Math.max(0, Math.min(1, targetValue / safeMax)) : null
  const targetPoint = targetRatio != null ? polar(cx, cy, r, START_DEG + targetRatio * SWEEP_DEG) : null
  const [needleTipX, needleTipY] = polar(cx, cy, r - 18, valueDeg)
  const [needleTailX, needleTailY] = polar(cx, cy, 34, valueDeg + 180)
  const activeColor = redlineStart !== undefined && ratio >= redlineStart ? '#ef4444' : evMode ? '#22c55e' : accent

  return (
    <div className="cl-dial" style={{ width: size, height: size }}>
      <svg viewBox="0 0 400 400" width="100%" height="100%">
        <defs>
          <filter id="cl-dial-glow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Subtle outer bezel */}
        {style !== 'flat' && style !== 'minimal' && (
          <circle
            cx={cx}
            cy={cy}
            r={184}
            fill="rgba(8, 12, 22, 0.42)"
            stroke="rgba(255,255,255,0.09)"
            strokeWidth={style === 'classic' ? 3 : 1.5}
          />
        )}

        {/* Background arc track */}
        <path
          d={arcPath(cx, cy, r, START_DEG, START_DEG + SWEEP_DEG)}
          fill="none"
          stroke="rgba(255,255,255,0.10)"
          strokeWidth={trackWidth}
          strokeLinecap={style === 'flat' ? 'butt' : 'round'}
        />

        {/* Eco RPM sweet-spot band */}
        {ecoBand && (
          <path
            d={arcPath(
              cx,
              cy,
              r,
              START_DEG + ecoBand[0] * SWEEP_DEG,
              START_DEG + ecoBand[1] * SWEEP_DEG,
            )}
            fill="none"
            stroke="rgba(34, 197, 94, 0.38)"
            strokeWidth={trackWidth * 0.52}
            strokeLinecap="round"
          />
        )}

        {/* Redline zone */}
        {redlineStart !== undefined && (
          <path
            d={arcPath(cx, cy, r, START_DEG + redlineStart * SWEEP_DEG, START_DEG + SWEEP_DEG)}
            fill="none"
            stroke="rgba(239, 68, 68, 0.45)"
            strokeWidth={trackWidth * 0.65}
            strokeLinecap="round"
          />
        )}

        {/* Active filled arc */}
        {ratio > 0.005 && (
          <path
            d={arcPath(cx, cy, r, START_DEG, valueDeg)}
            fill="none"
            stroke={activeColor}
            strokeWidth={trackWidth}
            strokeLinecap={style === 'flat' ? 'butt' : 'round'}
            filter={style === 'sport' || style === 'ring' ? 'url(#cl-dial-glow)' : undefined}
          />
        )}

        {/* Major ticks + labels */}
        {ticks.map((t, idx) => (
          <g key={idx}>
            <line
              x1={t.x1}
              y1={t.y1}
              x2={t.x2}
              y2={t.y2}
              stroke={t.isRed ? '#f87171' : 'rgba(255,255,255,0.48)'}
              strokeWidth={style === 'classic' ? 2.5 : 2}
              strokeLinecap="round"
            />
            {showNumbers && (
              <text
                x={t.tx}
                y={t.ty + 5}
                textAnchor="middle"
                fill={t.isRed ? '#fca5a5' : 'rgba(255,255,255,0.68)'}
                fontSize={style === 'classic' ? 16 : 14}
                fontWeight="600"
              >
                {tickFormatter ? tickFormatter(t.tickVal) : Math.round(t.tickVal)}
              </text>
            )}
          </g>
        ))}

        {/* Cruise control target dot */}
        {targetPoint && (
          <g>
            <circle cx={targetPoint[0]} cy={targetPoint[1]} r={9} fill="#22c55e" stroke="#052e16" strokeWidth={2.5} />
          </g>
        )}

        {/* Pointer needle */}
        {showNeedle && (
          <g>
            <line
              x1={needleTailX}
              y1={needleTailY}
              x2={needleTipX}
              y2={needleTipY}
              stroke={activeColor}
              strokeWidth={style === 'classic' ? 4.5 : 4}
              strokeLinecap="round"
              opacity={0.92}
            />
            <circle cx={cx} cy={cy} r={11} fill="#0f172a" stroke={activeColor} strokeWidth={3} />
          </g>
        )}
      </svg>

      {/* Crisp centered digital readout */}
      <div className="cl-dial-center">
        <div className="cl-dial-value">{Math.round(value)}</div>
        <div className="cl-dial-label">{label}</div>
        {sublabel && <div className="cl-dial-sublabel">{sublabel}</div>}
        {(badge || shiftHint) && (
          <div className="cl-dial-badge-row">
            {badge && (
              <span className="cl-dial-badge" style={{ color: badgeColor ?? accent }}>
                {badge}
              </span>
            )}
            {shiftHint && (
              <span className={`cl-shift-hint cl-shift-${shiftHint}`}>
                {shiftHint === 'up' ? '▲' : '▼'}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

interface SpeedLimitSignProps {
  limitMs: number
  nextLimitMs?: number | null
  mph: boolean
  isAts: boolean
  currentSpeedMs: number
}

export function SpeedLimitSign({ limitMs, nextLimitMs, mph, isAts, currentSpeedMs }: SpeedLimitSignProps) {
  if (!limitMs || limitMs <= 0) return null
  const limit = Math.round(limitMs * (mph ? 2.236936 : 3.6))
  const current = Math.round(Math.abs(currentSpeedMs) * (mph ? 2.236936 : 3.6))
  const over = current > limit + (mph ? 3 : 5)
  const next = nextLimitMs && nextLimitMs > 0 ? Math.round(nextLimitMs * (mph ? 2.236936 : 3.6)) : null

  return (
    <div className="cl-sign-group">
      {isAts ? (
        <div className={`cl-sign-us ${over ? 'cl-sign-over' : ''}`}>
          <span className="cl-sign-us-top">SPEED</span>
          <span className="cl-sign-us-top">LIMIT</span>
          <span className="cl-sign-us-num">{limit}</span>
        </div>
      ) : (
        <div className={`cl-sign-eu ${over ? 'cl-sign-over' : ''}`}>{limit}</div>
      )}
      {next !== null && next !== limit && (
        <div className="cl-sign-next" title="Upcoming limit">
          → {next}
        </div>
      )}
    </div>
  )
}
