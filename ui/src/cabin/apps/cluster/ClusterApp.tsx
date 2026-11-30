import { useMemo, useState } from 'react'
import {
  CLUSTER_BACKGROUNDS,
  CLUSTER_DESIGNS,
  type ClusterBackground,
  type ClusterBarStyle,
  type ClusterCenter,
  type ClusterDesign,
  type ClusterGaugeStyle,
  type ClusterIndicatorsMode,
  type ClusterSettings,
} from '../../../shared/host'
import { ClusterRenderer } from '../../../cluster/ClusterRenderer'
import '../../../cluster/cluster.css'
import { createDemoState, isZhLang } from '../../../cluster/state/clusterStore'
import { useCabin, useLive } from '../../state/store'
import { useLanguage } from '../../state/text'
import './cluster.css'

const ACCENT_PRESETS = [
  '#38BDF8',
  '#3B82F6',
  '#6366F1',
  '#A855F7',
  '#EC4899',
  '#EF4444',
  '#F97316',
  '#F59E0B',
  '#22C55E',
  '#F8FAFC',
] as const

const CENTER_OPTIONS: readonly ClusterCenter[] = ['navigation', 'map', 'speed', 'gear', 'music', 'trip', 'job']
const GAUGE_OPTIONS: readonly ClusterGaugeStyle[] = ['sport', 'classic', 'minimal', 'flat', 'arc', 'ring']

const DESIGN_META: Record<ClusterDesign, { zh: string; en: string; icon: string }> = {
  dials: { zh: '经典双表', en: 'Dials', icon: '◎' },
  bars: { zh: '条形仪表', en: 'Bars', icon: '▬' },
  music: { zh: '媒体音乐', en: 'Music', icon: '♪' },
  map: { zh: '全屏地图', en: 'Map', icon: '🗺' },
  mapDials: { zh: '地图表盘', en: 'Map+Dials', icon: '◐' },
  service: { zh: '车况诊断', en: 'Service', icon: '⚙' },
  trip: { zh: '行车电脑', en: 'Trip', icon: '⏱' },
  job: { zh: '货运任务', en: 'Job', icon: '📦' },
  assist: { zh: '3D 辅助', en: '3D Assist', icon: '🚘' },
}

const BG_META: Record<ClusterBackground, { zh: string; en: string; swatch: string }> = {
  none: { zh: '纯黑', en: 'Black', swatch: '#07090f' },
  glow: { zh: '光晕', en: 'Glow', swatch: 'radial-gradient(circle at 50% 100%, #38bdf8aa, #080d18)' },
  aurora: { zh: '极光', en: 'Aurora', swatch: 'linear-gradient(135deg, #064e3b, #0c4a6e, #4c1d95)' },
  sunset: { zh: '日落', en: 'Sunset', swatch: 'linear-gradient(135deg, #4c0519, #9a3412, #1e1b4b)' },
  ocean: { zh: '深海', en: 'Ocean', swatch: 'linear-gradient(135deg, #083344, #1d4ed8)' },
  forest: { zh: '森林', en: 'Forest', swatch: 'linear-gradient(135deg, #052e16, #065f46)' },
  midnight: { zh: '午夜', en: 'Midnight', swatch: 'linear-gradient(135deg, #090d24, #312e81)' },
  ember: { zh: '余烬', en: 'Ember', swatch: 'linear-gradient(135deg, #450a0a, #92400e)' },
  carbon: { zh: '碳纤', en: 'Carbon', swatch: 'repeating-linear-gradient(45deg, #1f2937 0 4px, #111827 4px 8px)' },
  mesh: { zh: '流体', en: 'Mesh', swatch: 'radial-gradient(circle at 25% 25%, #38bdf8, #4c1d95)' },
  grid: { zh: '网格', en: 'Grid', swatch: 'linear-gradient(#1e293b 1px, transparent 1px), linear-gradient(90deg, #1e293b 1px, transparent 1px), #090d16' },
  horizon: { zh: '地平线', en: 'Horizon', swatch: 'linear-gradient(180deg, #0b1324 46%, #38bdf8 50%, #060911 54%)' },
}

const CENTER_META: Record<ClusterCenter, { zh: string; en: string }> = {
  navigation: { zh: '导航指引', en: 'Navigation' },
  map: { zh: '迷你地图', en: 'Mini Map' },
  speed: { zh: '大字车速', en: 'Speed' },
  gear: { zh: '当前档位', en: 'Gear' },
  music: { zh: '正在播放', en: 'Music' },
  trip: { zh: '行程统计', en: 'Trip' },
  job: { zh: '任务进度', en: 'Job' },
}

const GAUGE_META: Record<ClusterGaugeStyle, { zh: string; en: string }> = {
  sport: { zh: '运动', en: 'Sport' },
  classic: { zh: '经典', en: 'Classic' },
  minimal: { zh: '极简', en: 'Minimal' },
  flat: { zh: '扁平', en: 'Flat' },
  arc: { zh: '弧形', en: 'Arc' },
  ring: { zh: '光环', en: 'Ring' },
}

export function ClusterApp() {
  const lang = useLanguage()
  const zh = isZhLang(lang)
  const settings = useCabin((s) => s.clusterSettings)
  const setClusterSettings = useCabin((s) => s.setClusterSettings)
  const cycleClusterDesign = useCabin((s) => s.cycleClusterDesign)
  const clusterStatus = useLive((s) => s.clusterStatus)
  const telemetry = useLive((s) => s.telemetry)
  const truck = useLive((s) => s.truck)
  const job = useLive((s) => s.job)
  const weather = useLive((s) => s.weather)
  const mph = useLive((s) => s.mph)

  const [showAllSettings, setShowAllSettings] = useState(false)

  const patch = (partial: Partial<ClusterSettings>) => {
    setClusterSettings({ ...settings, ...partial })
  }

  const toggleDesignInCycle = (design: ClusterDesign) => {
    const exists = settings.enabledDesigns.includes(design)
    if (exists && settings.enabledDesigns.length <= 1) return
    const next = exists
      ? settings.enabledDesigns.filter((d) => d !== design)
      : [...settings.enabledDesigns, design]
    patch({
      enabledDesigns: next,
      activeDesign: next.includes(settings.activeDesign) ? settings.activeDesign : next[0],
    })
  }

  // Live preview state fed from real telemetry when driving, or rich demo snapshot when parked/previewing
  const previewState = useMemo(() => {
    const demo = createDemoState({
      language: lang,
      mph: mph ?? false,
      settings,
    })
    if (telemetry && telemetry.electricEnabled) {
      return {
        ...demo,
        telemetry,
        truck: truck ?? demo.truck,
        job: job ?? demo.job,
        weather: weather ?? demo.weather,
        settings,
      }
    }
    return demo
  }, [lang, mph, settings, telemetry, truck, job, weather])

  const statusText = (() => {
    if (!settings.enabled) return zh ? '已关闭' : 'Off'
    if (clusterStatus?.drawing) return zh ? `运行中 · ${clusterStatus.fps} FPS` : `Live · ${clusterStatus.fps} FPS`
    if (clusterStatus?.supported === false) return zh ? '当前车非全液晶仪表' : 'Analog cluster'
    return zh ? '等待全液晶车辆' : 'Standby'
  })()

  const statusTone = !settings.enabled
    ? 'idle'
    : clusterStatus?.drawing
      ? 'live'
      : clusterStatus?.supported === false
        ? 'warn'
        : 'idle'

  return (
    <section className="clapp" aria-label={zh ? '数字仪表盘' : 'Digital Cluster'}>
      <header className="clapp-header">
        <div className="clapp-head-left">
          <h1>{zh ? '数字仪表盘' : 'Digital Cluster'}</h1>
          <span className={`clapp-status clapp-status-${statusTone}`}>
            <i />
            {statusText}
          </span>
          {clusterStatus?.vehicle && <span className="clapp-vehicle">{clusterStatus.vehicle}</span>}
        </div>
        <div className="clapp-head-actions">
          <button
            type="button"
            className="clapp-btn"
            onClick={() => cycleClusterDesign()}
            title={zh ? '切换下一个仪表视图（游戏中按 I 键）' : 'Cycle view (press I in-game)'}
          >
            {zh ? '切换视图 (I)' : 'Cycle (I)'}
          </button>
          <button
            type="button"
            className={`clapp-btn ${showAllSettings ? 'clapp-btn-active' : ''}`}
            onClick={() => setShowAllSettings((v) => !v)}
          >
            {showAllSettings ? (zh ? '← 返回外观' : '← Appearance') : zh ? '全部设置 ▸' : 'All Settings ▸'}
          </button>
          <button
            type="button"
            className={`clapp-switch ${settings.enabled ? 'clapp-switch-on' : ''}`}
            role="switch"
            aria-checked={settings.enabled}
            aria-label={zh ? '启用数字仪表盘' : 'Enable Digital Cluster'}
            onClick={() => patch({ enabled: !settings.enabled })}
          >
            <span />
          </button>
        </div>
      </header>

      {!showAllSettings ? (
        <div className="clapp-main">
          {/* Left column: live interactive preview + 9-design selector */}
          <div className="clapp-col-left">
            <button
              type="button"
              className="clapp-preview-box"
              onClick={() => cycleClusterDesign()}
              title={zh ? '点击预览切换视图' : 'Tap preview to cycle views'}
            >
              <ClusterRenderer state={previewState} settingsOverride={settings} preview />
              <span className="clapp-preview-hint">
                {zh ? '游戏中按仪表切换键 (I / 方向盘) 实时切换' : 'Press Display Mode key (I / wheel) in-game'}
              </span>
            </button>

            <div className="clapp-section-label">{zh ? '仪表布局（9 种视图）' : 'Cluster Designs (9 Views)'}</div>
            <div className="clapp-design-grid">
              {CLUSTER_DESIGNS.map((d) => {
                const active = settings.activeDesign === d
                const inCycle = settings.enabledDesigns.includes(d)
                return (
                  <button
                    key={d}
                    type="button"
                    className={`clapp-design-tile ${active ? 'clapp-design-active' : ''} ${!inCycle ? 'clapp-design-muted' : ''}`}
                    onClick={() => patch({ activeDesign: d })}
                  >
                    <span className="clapp-design-icon">{DESIGN_META[d].icon}</span>
                    <span className="clapp-design-name">{zh ? DESIGN_META[d].zh : DESIGN_META[d].en}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Right column: wallpapers, accent colors, center widget & gauge styles */}
          <div className="clapp-col-right">
            <div className="clapp-card">
              <div className="clapp-section-label">{zh ? '主题背景' : 'Background'}</div>
              <div className="clapp-bg-grid">
                {CLUSTER_BACKGROUNDS.map((bg) => (
                  <button
                    key={bg}
                    type="button"
                    className={`clapp-bg-tile ${settings.background === bg ? 'clapp-bg-active' : ''}`}
                    onClick={() => patch({ background: bg })}
                  >
                    <span className="clapp-bg-swatch" style={{ background: BG_META[bg].swatch }} />
                    <span>{zh ? BG_META[bg].zh : BG_META[bg].en}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-section-label">{zh ? '强调主题色' : 'Accent Color'}</div>
              <div className="clapp-color-row">
                {ACCENT_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={hex}
                    className={`clapp-color-dot ${settings.accentColor.toUpperCase() === hex ? 'clapp-color-active' : ''}`}
                    style={{ background: hex }}
                    onClick={() => patch({ accentColor: hex })}
                  />
                ))}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-section-label">{zh ? '双表盘中央区域' : 'Center Widget'}</div>
              <div className="clapp-pill-row">
                {CENTER_OPTIONS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`clapp-pill ${settings.centerContent === c ? 'clapp-pill-active' : ''}`}
                    onClick={() => patch({ centerContent: c })}
                  >
                    {zh ? CENTER_META[c].zh : CENTER_META[c].en}
                  </button>
                ))}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-section-label">{zh ? '表盘指针风格' : 'Gauge Style'}</div>
              <div className="clapp-pill-row">
                {GAUGE_OPTIONS.map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={`clapp-pill ${settings.gaugeStyle === g ? 'clapp-pill-active' : ''}`}
                    onClick={() => patch({ gaugeStyle: g })}
                  >
                    {zh ? GAUGE_META[g].zh : GAUGE_META[g].en}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="clapp-settings">
          <div className="clapp-card">
            <div className="clapp-section-label">
              {zh ? '参与 I 键循环切换的视图（至少保留 1 项）' : 'Views Included in Display Key Cycle'}
            </div>
            <div className="clapp-pill-row">
              {CLUSTER_DESIGNS.map((d) => {
                const on = settings.enabledDesigns.includes(d)
                return (
                  <button
                    key={d}
                    type="button"
                    className={`clapp-pill ${on ? 'clapp-pill-active' : ''}`}
                    onClick={() => toggleDesignInCycle(d)}
                  >
                    {on ? '✓ ' : ''}
                    {zh ? DESIGN_META[d].zh : DESIGN_META[d].en}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="clapp-settings-grid">
            <div className="clapp-card">
              <div className="clapp-section-label">{zh ? '底部信息栏风格' : 'Bottom Bar Style'}</div>
              <div className="clapp-pill-row">
                {(['full', 'minimal'] as ClusterBarStyle[]).map((bar) => (
                  <button
                    key={bar}
                    type="button"
                    className={`clapp-pill ${settings.barStyle === bar ? 'clapp-pill-active' : ''}`}
                    onClick={() => patch({ barStyle: bar })}
                  >
                    {bar === 'full' ? (zh ? '完整信息' : 'Full') : zh ? '极简' : 'Minimal'}
                  </button>
                ))}
              </div>
            </div>

            <div className="clapp-card">
              <div className="clapp-section-label">{zh ? '转向灯指示' : 'Turn Indicators'}</div>
              <div className="clapp-pill-row">
                {(['auto', 'on', 'off'] as ClusterIndicatorsMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className={`clapp-pill ${settings.indicatorsMode === mode ? 'clapp-pill-active' : ''}`}
                    onClick={() => patch({ indicatorsMode: mode })}
                  >
                    {mode === 'auto'
                      ? zh
                        ? '自动（隐藏实体灯）'
                        : 'Auto'
                      : mode === 'on'
                        ? zh
                          ? '始终显示'
                          : 'Always On'
                        : zh
                          ? '关闭'
                          : 'Off'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="clapp-card">
            <div className="clapp-section-label">{zh ? '功能与显示开关' : 'Display Options'}</div>
            <div className="clapp-toggles-grid">
              {(
                [
                  ['showStartup', zh ? '启动品牌欢迎动画' : 'Startup brand animation'],
                  ['showSpeedLimit', zh ? '道路限速标志' : 'Speed limit signs'],
                  ['showWarnings', zh ? '顶部故障与状态灯带' : 'Warning indicator strip'],
                  ['showNotifications', zh ? '罚款 / 收费 / 任务弹窗' : 'Gameplay notifications'],
                  ['showGear', zh ? '档位与换挡提示' : 'Gear & shift indicator'],
                  ['nightDimming', zh ? '夜间随仪表背光自动调光' : 'Auto night backlight dimming'],
                  ['showAssistBuildings', zh ? '3D 驾驶辅助路边建筑' : '3D Assist roadside buildings'],
                  ['showAssistTrafficLights', zh ? '3D 驾驶辅助红绿灯' : '3D Assist traffic lights'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="clapp-toggle-row"
                  onClick={() => patch({ [key]: !settings[key] })}
                >
                  <span>{label}</span>
                  <span className={`clapp-mini-switch ${settings[key] ? 'clapp-mini-on' : ''}`}>
                    <i />
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
