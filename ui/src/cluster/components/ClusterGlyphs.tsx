import type { ClusterDesign, LaneDirection } from '../../shared/host'

interface GlyphProps {
  className?: string
  size?: number | string
}

const SVG_BASE = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.85,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
}

/* ── Turn signals & ISO 7000 automotive telltales ─────────────────────────── */

export function TurnSignalGlyph({ dir, className }: { dir: 'left' | 'right'; className?: string }) {
  return (
    <svg viewBox="0 0 28 20" fill="none" className={className} aria-hidden="true">
      {dir === 'left' ? (
        <path
          d="M12.2 2.4 3.4 10l8.8 7.6V13h12.2a1.2 1.2 0 0 0 1.2-1.2V8.2A1.2 1.2 0 0 0 24.4 7H12.2V2.4Z"
          fill="currentColor"
        />
      ) : (
        <path
          d="M15.8 2.4 24.6 10l-8.8 7.6V13H3.6a1.2 1.2 0 0 1-1.2-1.2V8.2A1.2 1.2 0 0 1 3.6 7h12.2V2.4Z"
          fill="currentColor"
        />
      )}
    </svg>
  )
}

export function ParkingBrakeGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <circle cx="12" cy="12" r="6.4" />
      <path d="M4.3 6.8a9.6 9.6 0 0 0 0 10.4" />
      <path d="M19.7 6.8a9.6 9.6 0 0 1 0 10.4" />
      <path d="M10.2 15.2V8.8h2.3a2 2 0 0 1 0 4h-2.3" strokeWidth="1.95" />
    </svg>
  )
}

export function LowBeamGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M13 6.5c4.2 0 7.2 2.4 7.2 5.5s-3 5.5-7.2 5.5c-.9 0-1.4-.5-1.4-1.4V7.9c0-.9.5-1.4 1.4-1.4Z" />
      <path d="M8.4 8.2 3.6 10" />
      <path d="M8.4 11.7 3.6 13.5" />
      <path d="M8.4 15.2 3.6 17" />
    </svg>
  )
}

export function HighBeamGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M13 6.5c4.2 0 7.2 2.4 7.2 5.5s-3 5.5-7.2 5.5c-.9 0-1.4-.5-1.4-1.4V7.9c0-.9.5-1.4 1.4-1.4Z" />
      <path d="M8.6 8.3H3.6" />
      <path d="M8.6 12H3.6" />
      <path d="M8.6 15.7H3.6" />
    </svg>
  )
}

export function PosLightGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M9.6 8.5c-2.6 0-4.4 1.5-4.4 3.5s1.8 3.5 4.4 3.5h.5v-7h-.5Z" />
      <path d="M14.4 8.5c2.6 0 4.4 1.5 4.4 3.5s-1.8 3.5-4.4 3.5h-.5v-7h.5Z" />
      <path d="M3 10.2 1.8 9.6M3 13.8 1.8 14.4M21 10.2l1.2-.6M21 13.8l1.2.6" />
    </svg>
  )
}

export function RetarderGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <circle cx="12" cy="12" r="5.5" />
      <path d="M4.2 6.8a9.8 9.8 0 0 0 0 10.4" />
      <path d="M19.8 6.8a9.8 9.8 0 0 1 0 10.4" />
      <path d="M12 9.2v5.6M9.6 12h4.8" strokeWidth="1.7" />
    </svg>
  )
}

export function EngineBrakeGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M6.5 9h9l2 2.2v4.3h-2l-1.5 1.5H8.5L7 15.5H5.5v-4.3L6.5 9Z" />
      <path d="M9 6h4.5M11.2 6v3M2.8 11.5v4M21.2 11.5v4" />
      <path d="M18.8 11.2c1 1.1 1 2.5 0 3.6" />
    </svg>
  )
}

export function DiffLockGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <rect x="4" y="4.5" width="3.2" height="6" rx="1" />
      <rect x="16.8" y="4.5" width="3.2" height="6" rx="1" />
      <rect x="4" y="13.5" width="3.2" height="6" rx="1" />
      <rect x="16.8" y="13.5" width="3.2" height="6" rx="1" />
      <path d="M7.2 7.5h9.6M7.2 16.5h9.6M12 7.5v9" />
      <path d="M10.1 10.1 13.9 13.9M13.9 10.1 10.1 13.9" strokeWidth="2.1" />
    </svg>
  )
}

export function LiftAxleGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M3 13h18" />
      <circle cx="7.2" cy="17.2" r="2.3" />
      <circle cx="16.8" cy="15.2" r="2.3" />
      <path d="M16.8 6.2v4.6M14.6 8.4l2.2-2.2 2.2 2.2" />
    </svg>
  )
}

export function BeaconGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M8.5 16.5v-4a3.5 3.5 0 1 1 7 0v4" />
      <path d="M6.5 16.5h11v2.2h-11Z" />
      <path d="M12 4.2v2M5.5 7l1.5 1.4M18.5 7 17 8.4M3.5 12h2M18.5 12h2" />
    </svg>
  )
}

export function WiperGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M4.2 15.8A9.8 9.8 0 0 1 19.8 15.8" />
      <path d="M6.4 17.8 12 18.8l5.6-1" />
      <path d="M12 18.8 16.6 8.2" />
      <circle cx="12" cy="18.8" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function AirPressureGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 12 15.6 8.4" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <path d="M7.6 15.8h8.8" />
    </svg>
  )
}

export function OilCanGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M3.5 11.2 6.5 12.2v4.3h8.4l4.6-4.2-1.4-1.2-3.2 1.8h-4.6l-1.5-1.5H6.5" />
      <path d="M9.5 8.5h4.2M11.6 8.5v2.6" />
      <path d="M20.2 14.5c.8 1.2 1.2 2 1.2 2.6a1.2 1.2 0 1 1-2.4 0c0-.6.4-1.4 1.2-2.6Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function CoolantTempGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M12 4.5v10.2" />
      <circle cx="12" cy="16.2" r="2.2" fill="currentColor" stroke="none" />
      <path d="M12 7.5h3M12 10.5h3" />
      <path d="M4.2 18.8c1.4-.9 2.6-.9 4 0s2.6.9 4 0 2.6-.9 4 0 2.6.9 3.6.2" />
    </svg>
  )
}

export function BatteryGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <rect x="3.5" y="7.5" width="17" height="11" rx="2" />
      <path d="M7 7.5V5.5M17 7.5V5.5" />
      <path d="M7.2 13h2.6M14.2 13h2.6M15.5 11.7v2.6" />
    </svg>
  )
}

export function CheckEngineGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M6.8 9.2h7.6l1.8 1.8h2.6v6h-2.6l-1.8 1.5H8.6L6.8 17H5.2v-6h1.6V9.2Z" />
      <path d="M8.5 6.2h4.2M10.6 6.2v3M2.8 11.5v5M21.2 11.2v5.6" />
    </svg>
  )
}

export function FuelPumpGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M5 20V5.8A1.8 1.8 0 0 1 6.8 4h6.4A1.8 1.8 0 0 1 15 5.8V20" />
      <path d="M3.8 20h12.4" />
      <rect x="7.5" y="7.2" width="5" height="3.8" rx="0.6" />
      <path d="M15 9.8h1.5a1.8 1.8 0 0 1 1.8 1.8v4.6a1.4 1.4 0 0 0 2.8 0v-6.2l-2.4-2.4" />
    </svg>
  )
}

export function AdBlueGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M12 3.8c-3.5 4.7-5.5 7.8-5.5 10.6a5.5 5.5 0 1 0 11 0c0-2.8-2-5.9-5.5-10.6Z" />
      <path d="M9.6 15a2.4 2.4 0 0 0 2.4 2.2" />
    </svg>
  )
}

export function EvBoltGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M13.4 2.8 5.6 13h5.6l-.6 8.2L18.4 11h-5.6l.6-8.2Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

/* ── Utility, weather, media & notification icons ─────────────────────────── */

export function WeatherGlyph({ kind, className }: { kind: 'sun' | 'moon' | 'rain'; className?: string }) {
  if (kind === 'rain') {
    return (
      <svg {...SVG_BASE} className={className}>
        <path d="M6.8 14.8h10.5a3.5 3.5 0 0 0 .4-6.96A5.2 5.2 0 0 0 7.6 6.8a3.8 3.8 0 0 0-.8 8Z" />
        <path d="M8.5 18.2 7.5 20.5M12.5 18.2l-1 2.3M16.5 18.2l-1 2.3" />
      </svg>
    )
  }
  if (kind === 'moon') {
    return (
      <svg {...SVG_BASE} className={className}>
        <path d="M19.2 14.6A7.6 7.6 0 0 1 9.4 4.8a7.8 7.8 0 1 0 9.8 9.8Z" />
      </svg>
    )
  }
  return (
    <svg {...SVG_BASE} className={className}>
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 3.2v2M12 18.8v2M3.2 12h2M18.8 12h2M5.8 5.8l1.4 1.4M16.8 16.8l1.4 1.4M18.2 5.8l-1.4 1.4M7.2 16.8l-1.4 1.4" />
    </svg>
  )
}

export function SpeedCameraGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M4.2 8.2h3.2l1.6-2.2h6l1.6 2.2h3.2A1.8 1.8 0 0 1 21.6 10v8.2a1.8 1.8 0 0 1-1.8 1.8H4.2a1.8 1.8 0 0 1-1.8-1.8V10a1.8 1.8 0 0 1 1.8-1.8Z" />
      <circle cx="12" cy="14" r="3.4" />
    </svg>
  )
}

export function MusicNoteGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M9.5 17.8V6.2l9.5-2.2v11.6" />
      <circle cx="7.2" cy="17.8" r="2.3" fill="currentColor" stroke="none" />
      <circle cx="16.7" cy="15.6" r="2.3" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function CruiseGlyph({ className }: GlyphProps) {
  return (
    <svg {...SVG_BASE} className={className}>
      <path d="M5.2 16.8a8.2 8.2 0 1 1 13.6 0" />
      <path d="M12 13.2 16.2 8.8" />
      <circle cx="12" cy="13.2" r="1.4" fill="currentColor" stroke="none" />
      <path d="M16.5 4.2 18.8 6.5 16.5 8.8" />
    </svg>
  )
}

export function StatusKindGlyph({ kind, className }: { kind: 'info' | 'warn' | 'danger' | 'success'; className?: string }) {
  if (kind === 'success') {
    return (
      <svg {...SVG_BASE} className={className}>
        <circle cx="12" cy="12" r="8.8" />
        <path d="m8.6 12.2 2.4 2.4 4.6-4.8" />
      </svg>
    )
  }
  if (kind === 'danger' || kind === 'warn') {
    return (
      <svg {...SVG_BASE} className={className}>
        <path d="M10.4 4.2 2.4 18a1.8 1.8 0 0 0 1.56 2.7h16.08A1.8 1.8 0 0 0 21.6 18L13.6 4.2a1.85 1.85 0 0 0-3.2 0Z" />
        <path d="M12 9.5v4.2" />
        <circle cx="12" cy="16.8" r="0.9" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  return (
    <svg {...SVG_BASE} className={className}>
      <circle cx="12" cy="12" r="8.8" />
      <path d="M12 11v5" />
      <circle cx="12" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  )
}

/* ── CarPlay-style thick rounded navigation maneuvers & lane arrows ───────── */

export function ClusterManeuverGlyph({
  turn,
  roundaboutExit,
  className,
}: {
  turn: string | null | undefined
  roundaboutExit?: number | null
  className?: string
}) {
  return (
    <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <g stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round">
        {turn === 'left' || turn === 'sharp-left' ? (
          <>
            <path d="M29 42V22a6 6 0 0 0-6-6H11" />
            <path d="m18 9-7 7 7 7" />
          </>
        ) : turn === 'slight-left' || turn === 'keep-left' || turn === 'exit-left' ? (
          <>
            <path d="M26 42V24" opacity="0.3" />
            <path d="M26 42V27L13 12" />
            <path d="M12 22V11h11" />
          </>
        ) : turn === 'right' || turn === 'sharp-right' ? (
          <>
            <path d="M19 42V22a6 6 0 0 1 6-6h12" />
            <path d="m30 9 7 7-7 7" />
          </>
        ) : turn === 'slight-right' || turn === 'keep-right' || turn === 'exit-right' ? (
          <>
            <path d="M22 42V24" opacity="0.3" />
            <path d="M22 42V27l13-15" />
            <path d="M36 22V11H25" />
          </>
        ) : turn === 'u-turn' ? (
          <>
            <path d="M32 42V20a8 8 0 0 0-16 0v13" />
            <path d="m9 26 7 7 7-7" />
          </>
        ) : turn === 'roundabout' ? (
          <>
            <circle cx="24" cy="22" r="9.5" opacity="0.34" />
            <path d="M24 43V31.5A9.5 9.5 0 0 1 33.5 22H40" />
            <path d="m34 16 6 6-6 6" />
          </>
        ) : (
          <>
            <path d="M24 42V10" />
            <path d="m14 19 10-10 10 10" />
          </>
        )}
      </g>
      {turn === 'roundabout' && roundaboutExit != null && roundaboutExit > 0 && (
        <text
          x="24"
          y="25.5"
          textAnchor="middle"
          fill="currentColor"
          fontSize="11"
          fontWeight="700"
        >
          {roundaboutExit}
        </text>
      )}
    </svg>
  )
}

const LANE_PATHS: Record<LaneDirection, string> = {
  straight: 'M24 41V8m-8.5 8.5L24 8l8.5 8.5',
  left: 'M25 41V24a8 8 0 0 0-8-8H8m8-8-8 8 8 8',
  right: 'M23 41V24a8 8 0 0 1 8-8h9m-8-8 8 8-8 8',
  'slight-left': 'M25 41V26L10 11m0 12V11h12',
  'slight-right': 'M23 41V26l15-15m-12 0h12v12',
  'u-turn': 'M32 41V18a8 8 0 0 0-16 0v12m-7-7 7 7 7-7',
}

export function ClusterLaneArrow({ directions, className }: { directions: LaneDirection[]; className?: string }) {
  const list = directions.length > 0 ? directions : (['straight'] as LaneDirection[])
  return (
    <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <g stroke="currentColor" strokeWidth="4.4" strokeLinecap="round" strokeLinejoin="round">
        {list.map((d) => (
          <path key={d} d={LANE_PATHS[d] ?? LANE_PATHS.straight} />
        ))}
      </g>
    </svg>
  )
}

/* ── Minimalist SF-style design icons for the in-cabin Cluster App ────────── */

export function ClusterDesignGlyph({ design, className }: { design: ClusterDesign; className?: string }) {
  switch (design) {
    case 'dials':
      return (
        <svg {...SVG_BASE} className={className}>
          <circle cx="7.5" cy="12" r="4.8" />
          <path d="M7.5 12 9.8 9.7" />
          <circle cx="16.5" cy="12" r="4.8" />
          <path d="M16.5 12 18.8 9.7" />
        </svg>
      )
    case 'bars':
      return (
        <svg {...SVG_BASE} className={className}>
          <path d="M3 8.5h5.5M3 12h7M3 15.5h4.5" />
          <path d="M15.5 8.5H21M14 12h7M16.5 15.5H21" />
          <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'music':
      return <MusicNoteGlyph className={className} />
    case 'map':
      return (
        <svg {...SVG_BASE} className={className}>
          <path d="M3.5 6.2 9 4.2l6 2 5.5-2v13.6l-5.5 2-6-2-5.5 2V6.2Z" />
          <path d="M9 4.2v13.6M15 6.2v13.6" />
        </svg>
      )
    case 'mapDials':
      return (
        <svg {...SVG_BASE} className={className}>
          <circle cx="7.5" cy="12" r="4.5" />
          <path d="M7.5 12 9.5 10" />
          <rect x="14.2" y="6.2" width="6.8" height="11.6" rx="2" />
          <path d="M16.4 14.8 18.8 9.4" />
        </svg>
      )
    case 'service':
      return (
        <svg {...SVG_BASE} className={className}>
          <path d="M12 3.2 4.8 6v5.8c0 4.6 3.1 7.9 7.2 9.2 4.1-1.3 7.2-4.6 7.2-9.2V6L12 3.2Z" />
          <path d="m9.2 12.2 2 2 3.8-4" />
        </svg>
      )
    case 'trip':
      return (
        <svg {...SVG_BASE} className={className}>
          <circle cx="12" cy="12.5" r="7.5" />
          <path d="M12 8.5v4l2.8 1.6M9.5 3h5" />
        </svg>
      )
    case 'job':
      return (
        <svg {...SVG_BASE} className={className}>
          <path d="M12 3.2 20 7.6v8.8L12 20.8 4 16.4V7.6L12 3.2Z" />
          <path d="m4.2 7.8 7.8 4.4 7.8-4.4M12 12.2v8.5" />
        </svg>
      )
    case 'assist':
      return (
        <svg {...SVG_BASE} className={className}>
          <path d="M6.8 20 9.6 4M17.2 20 14.4 4" />
          <path d="M12 19.5v-3M12 13v-2.6M12 7.2V5.4" />
        </svg>
      )
  }
}
