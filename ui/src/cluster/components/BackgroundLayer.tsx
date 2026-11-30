import type { ClusterBackground } from '../../shared/host'

interface Props {
  background: ClusterBackground
  accent: string
  artwork?: string | null
  ambientFromArtwork?: boolean
}

const PRESET_GRADIENTS: Record<ClusterBackground, string> = {
  none: 'linear-gradient(180deg, #05070b 0%, #090d14 100%)',
  glow: 'radial-gradient(ellipse 70% 80% at 50% 100%, var(--accent-soft), transparent 72%), linear-gradient(180deg, #060911 0%, #0a101d 100%)',
  aurora: 'radial-gradient(ellipse 65% 60% at 22% 20%, rgba(16,185,129,0.28), transparent 65%), radial-gradient(ellipse 60% 60% at 80% 30%, rgba(56,189,248,0.26), transparent 68%), radial-gradient(ellipse 70% 70% at 52% 95%, rgba(139,92,246,0.22), transparent 70%), #050812',
  sunset: 'radial-gradient(ellipse 75% 65% at 50% 92%, rgba(251,146,60,0.34), transparent 68%), radial-gradient(ellipse 55% 55% at 20% 18%, rgba(236,72,153,0.24), transparent 65%), linear-gradient(180deg, #0d0816 0%, #1c1020 100%)',
  ocean: 'radial-gradient(ellipse 75% 70% at 50% 95%, rgba(6,182,212,0.30), transparent 72%), radial-gradient(ellipse 50% 50% at 80% 15%, rgba(37,99,235,0.24), transparent 65%), linear-gradient(180deg, #040b18 0%, #07192d 100%)',
  forest: 'radial-gradient(ellipse 70% 70% at 50% 95%, rgba(34,197,94,0.26), transparent 72%), radial-gradient(ellipse 55% 50% at 18% 20%, rgba(16,185,129,0.20), transparent 65%), linear-gradient(180deg, #040e0a 0%, #081c15 100%)',
  midnight: 'radial-gradient(ellipse 80% 65% at 50% 15%, rgba(99,102,241,0.26), transparent 70%), linear-gradient(180deg, #040614 0%, #090d22 100%)',
  ember: 'radial-gradient(ellipse 75% 70% at 50% 100%, rgba(239,68,68,0.32), transparent 72%), radial-gradient(ellipse 55% 45% at 85% 25%, rgba(245,158,11,0.20), transparent 62%), linear-gradient(180deg, #100608 0%, #1d0c0e 100%)',
  carbon: 'repeating-linear-gradient(45deg, rgba(255,255,255,0.03) 0 4px, transparent 4px 10px), repeating-linear-gradient(-45deg, rgba(255,255,255,0.025) 0 4px, transparent 4px 10px), radial-gradient(ellipse 65% 75% at 50% 100%, var(--accent-soft), transparent 75%), #090b10',
  mesh: 'radial-gradient(circle at 18% 26%, var(--accent-soft), transparent 46%), radial-gradient(circle at 82% 28%, rgba(168,85,247,0.22), transparent 46%), radial-gradient(circle at 50% 88%, rgba(14,165,233,0.20), transparent 52%), #070a14',
  grid: 'linear-gradient(rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.045) 1px, transparent 1px), radial-gradient(ellipse 70% 65% at 50% 100%, var(--accent-soft), transparent 74%), #050810',
  horizon: 'linear-gradient(180deg, #060913 0%, #0d1527 48%, rgba(56,189,248,0.22) 50%, #070c17 53%, #04070d 100%)',
}

export function BackgroundLayer({ background, accent, artwork, ambientFromArtwork }: Props) {
  const isGrid = background === 'grid'
  return (
    <div
      className="cl-bg"
      style={{
        background: PRESET_GRADIENTS[background] ?? PRESET_GRADIENTS.glow,
        backgroundSize: isGrid ? '44px 44px, 44px 44px, 100% 100%' : undefined,
      }}
    >
      {ambientFromArtwork && artwork && (
        <div
          className="cl-bg-artwork"
          style={{
            backgroundImage: `url(${artwork})`,
          }}
        />
      )}
      {background === 'horizon' && (
        <div
          className="cl-bg-horizon-line"
          style={{
            background: `linear-gradient(90deg, transparent 5%, ${accent}aa 50%, transparent 95%)`,
          }}
        />
      )}
    </div>
  )
}
