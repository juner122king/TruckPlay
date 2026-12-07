import { memo } from 'react'
import type { ClusterBackground } from '../../shared/host'

interface Props {
  background: ClusterBackground
  accent: string
  artwork?: string | null
  ambientFromArtwork?: boolean
}

/**
 * Restrained Apple CarPlay Ultra optical ambient backgrounds.
 * Every theme stays anchored to pure optical black (`#000`) so the cluster melts cleanly
 * into the cab bezel while maintaining high contrast for all foreground typography.
 */
const PRESET_GRADIENTS: Record<ClusterBackground, string | undefined> = {
  none: undefined,
  glow: 'radial-gradient(ellipse 64% 58% at 50% 108%, var(--cl-accent-wash), transparent 72%)',
  aurora:
    'radial-gradient(ellipse 52% 48% at 22% 102%, rgba(48, 209, 88, 0.13), transparent 70%), radial-gradient(ellipse 56% 52% at 78% 100%, rgba(10, 132, 255, 0.14), transparent 72%)',
  sunset:
    'radial-gradient(ellipse 66% 54% at 50% 108%, rgba(255, 149, 0, 0.15), transparent 70%), radial-gradient(ellipse 46% 40% at 18% 96%, rgba(255, 55, 95, 0.10), transparent 68%)',
  ocean:
    'radial-gradient(ellipse 68% 58% at 50% 108%, rgba(10, 132, 255, 0.16), transparent 72%), radial-gradient(ellipse 48% 42% at 82% 8%, rgba(100, 210, 255, 0.08), transparent 65%)',
  forest:
    'radial-gradient(ellipse 64% 56% at 50% 108%, rgba(48, 209, 88, 0.14), transparent 72%), radial-gradient(ellipse 46% 42% at 20% 10%, rgba(0, 218, 195, 0.07), transparent 65%)',
  midnight:
    'radial-gradient(ellipse 72% 52% at 50% -8%, rgba(94, 92, 230, 0.16), transparent 70%), radial-gradient(ellipse 50% 42% at 50% 108%, rgba(10, 132, 255, 0.08), transparent 72%)',
  ember:
    'radial-gradient(ellipse 66% 56% at 50% 108%, rgba(255, 69, 58, 0.16), transparent 72%), radial-gradient(ellipse 44% 38% at 84% 96%, rgba(255, 159, 10, 0.09), transparent 68%)',
  carbon:
    'repeating-linear-gradient(45deg, rgba(255, 255, 255, 0.018) 0 2px, transparent 2px 6px), repeating-linear-gradient(-45deg, rgba(255, 255, 255, 0.014) 0 2px, transparent 2px 6px), radial-gradient(ellipse 68% 60% at 50% 108%, var(--cl-accent-wash-subtle), transparent 74%)',
  mesh: 'radial-gradient(ellipse 52% 48% at 24% 88%, var(--cl-accent-wash), transparent 66%), radial-gradient(ellipse 48% 44% at 78% 18%, rgba(94, 92, 230, 0.11), transparent 66%)',
  grid: 'linear-gradient(rgba(255, 255, 255, 0.028) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, 0.028) 1px, transparent 1px), radial-gradient(ellipse 64% 58% at 50% 106%, var(--cl-accent-wash-subtle), transparent 72%)',
  horizon:
    'radial-gradient(ellipse 68% 34% at 50% 50%, var(--cl-accent-wash-subtle), transparent 70%), linear-gradient(180deg, #000000 0%, #05070c 49.5%, #020306 50.5%, #000000 100%)',
}

export const BackgroundLayer = memo(function BackgroundLayer({
  background,
  accent,
  artwork,
  ambientFromArtwork,
}: Props) {
  const isGrid = background === 'grid'
  return (
    <div
      className={`cl-bg ${isGrid ? 'cl-bg-grid' : ''}`}
      style={{
        backgroundColor: background === 'carbon' ? '#020305' : '#000000',
        backgroundImage: PRESET_GRADIENTS[background] ?? PRESET_GRADIENTS.glow,
        backgroundSize: isGrid ? '48px 48px, 48px 48px, 100% 100%' : undefined,
      }}
    >
      {isGrid && <div className="cl-bg-vignette" />}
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
            backgroundImage: `linear-gradient(90deg, transparent 8%, color-mix(in oklab, ${accent} 52%, transparent) 50%, transparent 92%)`,
          }}
        />
      )}
    </div>
  )
})
