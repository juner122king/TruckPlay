import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { encodeQr, qrSvgPath } from '../qr'
import { Button, Note, Row, Switch } from '../room/parts'
import type { HostStatus } from '../useHostStatus'
import type { SettingsState } from '../useSettings'
import type { CompanionWords } from './words'

/**
 * Mobile WebUI pairing modal: allows toggling Mobile WebUI, switching between Cab Screen and Digital
 * Instrument Cluster QR codes, and copying either pairing URL.
 */
export function MobileWebUiSheet({
  status,
  settings: state,
  cw,
  close,
}: {
  status: HostStatus | null
  settings: SettingsState
  cw: CompanionWords
  close(): void
}) {
  const { settings, update, error } = state
  const w = cw.setup.mobileWebUi
  const [target, setTarget] = useState<'cabin' | 'cluster'>('cabin')
  const [copiedUrl, setCopiedUrl] = useState('')
  const [copyFailedUrl, setCopyFailedUrl] = useState('')
  const root = document.querySelector('.cp')
  if (!root || !settings) return null

  const enabled = settings.mobileWebUi
  const service = status?.mobileWebUi
  const running = enabled && service?.state === 'running'
  const cabinUrl = running ? service.pairingUrl : null
  const clusterUrl = running ? (service.clusterPairingUrl ?? null) : null
  const url = target === 'cluster' ? (clusterUrl ?? cabinUrl) : cabinUrl
  const busy = enabled && (!service || service.state === 'off')

  return createPortal(
    <div className="cp-veil" onClick={close}>
      <section
        className="cp-sheet cp-sheet-lan"
        role="dialog"
        aria-label={w.title}
        onClick={(event) => event.stopPropagation()}
      >
        <h2>{w.title}</h2>
        <div className="cp-sheet-body">
          <div className="ob-group">
            <Row
              title={w.title}
              accessory={
                <Switch on={enabled} label={w.title} change={(on) => void update({ ...settings, mobileWebUi: on })} />
              }
            />
            {url && (
              <>
                <div className="ob-row cp-lan-target">
                  <div className="cz-segments cp-lan-segments" role="radiogroup" aria-label={w.title}>
                    {(['cabin', 'cluster'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={target === option}
                        onClick={() => setTarget(option)}
                      >
                        {w.targets[option]}
                      </button>
                    ))}
                  </div>
                </div>
                <PairingQr
                  url={url}
                  hint={target === 'cluster' ? w.qrHintCluster : w.qrHint}
                  label={target === 'cluster' ? w.qrLabelCluster : w.qrLabel}
                />
                <Row
                  title={url}
                  detail={w.copy}
                  wrap
                  onClick={() => {
                    setCopyFailedUrl('')
                    navigator.clipboard.writeText(url).then(
                      () => setCopiedUrl(url),
                      () => setCopyFailedUrl(url),
                    )
                  }}
                />
                {copyFailedUrl === url && (
                  <input aria-label={w.link} readOnly value={url} onFocus={(event) => event.target.select()} />
                )}
              </>
            )}
          </div>
          {!url && <p className="cz-note">{w.detail}</p>}
          {busy && <Note>{w.starting}</Note>}
          {enabled && service?.state === 'error' && (
            <Note tone="bad">
              {w.unavailable} {service.message}
            </Note>
          )}
          {running && !url && <Note>{w.noAddress}</Note>}
          {url && (
            <Note>
              {copiedUrl === url ? w.copied : w.keepPrivate} {w.dualDeviceHint}
            </Note>
          )}
          {error && <Note tone="bad">{error}</Note>}
        </div>
        <div className="cp-sheet-actions">
          <Button small onClick={close}>
            {w.close}
          </Button>
        </div>
      </section>
    </div>,
    root,
  )
}

function PairingQr({ url, hint, label }: { url: string; hint: string; label: string }) {
  const qr = useMemo(() => encodeQr(url), [url])
  const path = useMemo(() => qrSvgPath(qr, 4), [qr])
  const box = qr.size + 8
  return (
    <div className="ob-row cp-lan-qr">
      <div className="cp-lan-qr-card">
        <svg className="cp-lan-qr-svg" viewBox={`0 0 ${box} ${box}`} role="img" aria-label={label}>
          <rect width={box} height={box} fill="#fff" />
          <path d={path} fill="#000" />
        </svg>
      </div>
      <span className="cp-lan-qr-hint">{hint}</span>
    </div>
  )
}
