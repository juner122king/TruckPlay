import {
  CLUSTER_DESIGNS,
  type ClusterBackground,
  type ClusterDesign,
  type ClusterGaugeStyle,
  type ClusterSettings,
  type TruckInfo,
} from '../shared/host'

export interface ClusterDesignMeta {
  id: ClusterDesign
  labelZh: string
  labelEn: string
  hasDial: boolean
  hasCenterWidget: boolean
  isFullBleed: boolean
  supportsBackground: boolean
}

export const CLUSTER_DESIGN_META: Record<ClusterDesign, ClusterDesignMeta> = {
  assist: {
    id: 'assist',
    labelZh: '驾驶辅助',
    labelEn: 'Assist',
    hasDial: true,
    hasCenterWidget: false,
    isFullBleed: true,
    supportsBackground: false,
  },
  dials: {
    id: 'dials',
    labelZh: '经典双表',
    labelEn: 'Dials',
    hasDial: true,
    hasCenterWidget: true,
    isFullBleed: false,
    supportsBackground: true,
  },
  map: {
    id: 'map',
    labelZh: '全屏地图',
    labelEn: 'Map',
    hasDial: false,
    hasCenterWidget: false,
    isFullBleed: true,
    supportsBackground: false,
  },
  bars: {
    id: 'bars',
    labelZh: '线性仪表',
    labelEn: 'Bars',
    hasDial: false,
    hasCenterWidget: false,
    isFullBleed: false,
    supportsBackground: true,
  },
  info: {
    id: 'info',
    labelZh: '综合信息',
    labelEn: 'Overview',
    hasDial: false,
    hasCenterWidget: false,
    isFullBleed: false,
    supportsBackground: true,
  },
}

/**
 * Optical cockpit brand accent colors used when `settings.autoBrandAccent` is enabled.
 * Matched against `truck.brandId` / `truck.id` (case-insensitive substring).
 */
const BRAND_ACCENT_TABLE: readonly [string, string][] = [
  ['scania', '#38BDF8'],
  ['volvo', '#5EEAD4'],
  ['man', '#60A5FA'],
  ['daf', '#F59E0B'],
  ['mercedes', '#7DD3FC'],
  ['renault', '#E2E8F0'],
  ['iveco', '#22D3EE'],
  ['kenworth', '#F87171'],
  ['peterbilt', '#FB7185'],
  ['freightliner', '#93C5FD'],
  ['westernstar', '#FB923C'],
  ['mack', '#FBBF24'],
  ['international', '#38BDF8'],
  ['intnational', '#38BDF8'],
  ['ford', '#60A5FA'],
]

export function resolveBrandAccentColor(truck: TruckInfo | null | undefined, fallback: string): string {
  if (!truck) return fallback
  const hay = `${truck.brandId ?? ''} ${truck.brand ?? ''} ${truck.id ?? ''}`.toLowerCase()
  for (const [needle, color] of BRAND_ACCENT_TABLE) {
    if (hay.includes(needle)) return color
  }
  return fallback
}

export function resolveEffectiveAccent(
  settings: Pick<ClusterSettings, 'accentColor' | 'autoBrandAccent'>,
  truck: TruckInfo | null | undefined,
): string {
  if (settings.autoBrandAccent) {
    return resolveBrandAccentColor(truck, settings.accentColor)
  }
  return settings.accentColor
}

/** Maps a current or legacy (pre-5-view) design identifier onto one of the 5 canonical `ClusterDesign` values. */
export function migrateClusterDesign(raw: string | null | undefined): ClusterDesign | null {
  switch (raw) {
    case 'assist':
      return 'assist'
    case 'dials':
    case 'mapDials':
      return 'dials'
    case 'map':
      return 'map'
    case 'bars':
      return 'bars'
    case 'info':
    case 'service':
    case 'trip':
    case 'job':
    case 'music':
      return 'info'
    default:
      return null
  }
}

export interface ClusterThemePreset {
  id: string
  nameZh: string
  nameEn: string
  gaugeStyle: ClusterGaugeStyle
  accentColor: string
  background: ClusterBackground
}

export const CLUSTER_THEME_PRESETS: readonly ClusterThemePreset[] = [
  {
    id: 'optical-white',
    nameZh: '光学白',
    nameEn: 'Optical White',
    gaugeStyle: 'minimal',
    accentColor: '#F5F5F7',
    background: 'none',
  },
  {
    id: 'glacier',
    nameZh: '冰川蓝',
    nameEn: 'Glacier',
    gaugeStyle: 'sport',
    accentColor: '#38BDF8',
    background: 'glow',
  },
  {
    id: 'classic-amber',
    nameZh: '经典琥珀',
    nameEn: 'Classic Amber',
    gaugeStyle: 'classic',
    accentColor: '#FF9F0A',
    background: 'sunset',
  },
  {
    id: 'aurora',
    nameZh: '极光青',
    nameEn: 'Aurora',
    gaugeStyle: 'arc',
    accentColor: '#00DAC3',
    background: 'aurora',
  },
  {
    id: 'midnight',
    nameZh: '午夜靛',
    nameEn: 'Midnight',
    gaugeStyle: 'ring',
    accentColor: '#5E5CE6',
    background: 'midnight',
  },
  {
    id: 'track-red',
    nameZh: '性能红',
    nameEn: 'Track Red',
    gaugeStyle: 'flat',
    accentColor: '#FF453A',
    background: 'ember',
  },
]

export function getDesignLabel(design: ClusterDesign, zh: boolean): string {
  const meta = CLUSTER_DESIGN_META[design] ?? CLUSTER_DESIGN_META.dials
  return zh ? meta.labelZh : meta.labelEn
}

export function findMatchingThemePreset(
  settings: Pick<ClusterSettings, 'gaugeStyle' | 'accentColor' | 'background'>,
): ClusterThemePreset | null {
  const normAccent = settings.accentColor.trim().toLowerCase()
  return (
    CLUSTER_THEME_PRESETS.find(
      (p) =>
        p.gaugeStyle === settings.gaugeStyle &&
        p.background === settings.background &&
        p.accentColor.toLowerCase() === normAccent,
    ) ?? null
  )
}

export function normalizeEnabledDesigns(enabledDesigns: readonly (ClusterDesign | string)[]): ClusterDesign[] {
  const seen = new Set<ClusterDesign>()
  const out: ClusterDesign[] = []
  for (const raw of enabledDesigns) {
    const mapped = migrateClusterDesign(raw)
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped)
      out.push(mapped)
    }
  }
  return out.length > 0 ? out : [...CLUSTER_DESIGNS]
}

export function reorderEnabledDesigns(
  enabledDesigns: readonly ClusterDesign[],
  design: ClusterDesign,
  toIndex: number,
): ClusterDesign[] {
  const current = normalizeEnabledDesigns(enabledDesigns)
  const fromIndex = current.indexOf(design)
  if (fromIndex === -1) return current
  const clampedTarget = Math.max(0, Math.min(current.length - 1, toIndex))
  if (fromIndex === clampedTarget) return current
  const next = [...current]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(clampedTarget, 0, moved)
  return next
}

export function toggleEnabledDesign(
  enabledDesigns: readonly ClusterDesign[],
  design: ClusterDesign,
  minCount = 1,
): ClusterDesign[] {
  const current = normalizeEnabledDesigns(enabledDesigns)
  const idx = current.indexOf(design)
  if (idx >= 0) {
    if (current.length <= Math.max(1, minCount)) return current
    return current.filter((d) => d !== design)
  }
  return [...current, design]
}
