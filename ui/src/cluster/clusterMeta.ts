import {
  CLUSTER_DESIGNS,
  type ClusterBackground,
  type ClusterDesign,
  type ClusterGaugeStyle,
  type ClusterSettings,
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
  dials: {
    id: 'dials',
    labelZh: '经典双表',
    labelEn: 'Dials',
    hasDial: true,
    hasCenterWidget: true,
    isFullBleed: false,
    supportsBackground: true,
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
  music: {
    id: 'music',
    labelZh: '媒体音乐',
    labelEn: 'Media',
    hasDial: false,
    hasCenterWidget: false,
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
  mapDials: {
    id: 'mapDials',
    labelZh: '地图表盘',
    labelEn: 'Map + Dial',
    hasDial: true,
    hasCenterWidget: false,
    isFullBleed: false,
    supportsBackground: true,
  },
  service: {
    id: 'service',
    labelZh: '车况诊断',
    labelEn: 'Service',
    hasDial: false,
    hasCenterWidget: false,
    isFullBleed: false,
    supportsBackground: true,
  },
  trip: {
    id: 'trip',
    labelZh: '行车电脑',
    labelEn: 'Trip',
    hasDial: false,
    hasCenterWidget: false,
    isFullBleed: false,
    supportsBackground: true,
  },
  job: {
    id: 'job',
    labelZh: '货运任务',
    labelEn: 'Job',
    hasDial: false,
    hasCenterWidget: false,
    isFullBleed: false,
    supportsBackground: true,
  },
  assist: {
    id: 'assist',
    labelZh: '驾驶辅助',
    labelEn: 'Assist',
    hasDial: true,
    hasCenterWidget: false,
    isFullBleed: true,
    supportsBackground: false,
  },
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
  const meta = CLUSTER_DESIGN_META[design]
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

export function normalizeEnabledDesigns(enabledDesigns: readonly ClusterDesign[]): ClusterDesign[] {
  const seen = new Set<ClusterDesign>()
  const valid = new Set<ClusterDesign>(CLUSTER_DESIGNS)
  const out: ClusterDesign[] = []
  for (const d of enabledDesigns) {
    if (valid.has(d) && !seen.has(d)) {
      seen.add(d)
      out.push(d)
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
