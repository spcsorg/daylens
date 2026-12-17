import type { CSSProperties, ReactNode } from 'react'
import doc from './welcome/doc.svg'
import video from './welcome/video.svg'
import './preview.css'

/**
 * A live picture of an invented day on the welcome stage. Phase 0 is empty, 1 fills the day in,
 * 2 adds the Teams call, 3 edits that call by asking. Cards enter on mount, so going back is instant.
 */
export function Preview({ phase }: { phase: number }) {
  if (phase < 1) return null
  const people = phase >= 3 ? ['Jules', 'Mia', 'Aline'] : ['Jules', 'Mia']
  return (
    <>
      <section className="wl-card pv-day">
        <header className="pv-head">
          <span>Tuesday</span>
          <span>{phase >= 2 ? '3h 45m' : '2h 45m'}</span>
        </header>
        <Block i={0} tint="lakeview" at="08:30" icon={doc} title="Reviewed sales forecasts" time="1h 30m" meta="Lakeview Breweries · Business plan" />
        {phase >= 2 && (
          <div className="pv-slot">
            <div>
              <Block i={1} tint="nyungwe wl-call" at="10:00" icon={video} title="Tax planning call" time="1h" meta="Nyungwe Logistics · VAT review · Teams">
                <div className="wl-people">
                  {people.map((name) => (
                    <span key={name} className={name === 'Aline' ? 'pv-chip pv-new' : 'pv-chip'}>
                      <b>{name[0]}</b>
                      {name}
                    </span>
                  ))}
                </div>
              </Block>
            </div>
          </div>
        )}
        <Block i={1} tint="akagera" at="11:15" icon={doc} title="Updated the board pack" time="45m" meta="Akagera Telecom · Board pack" />
        <Block i={2} tint="lakeview" at="12:00" icon={doc} title="Answered the audit queries" time="30m" meta="Lakeview Breweries · Year end audit" />
      </section>
      {phase >= 3 && (
        <section className="wl-card wl-ask">
          <p className="pv-you">Add Aline from Nyungwe to the 10:00 call</p>
          <p className="pv-reply">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <circle cx="8" cy="8" r="8" />
              <path d="M5 8.3l2 2 4-4.3" />
            </svg>
            Done. Aline Uwase joined the 10:00 call.
          </p>
        </section>
      )}
    </>
  )
}

type StaticAsset = string | { readonly src: string }

// Vite returns a URL string for imported SVGs; Next returns a StaticImageData object.
export function assetUrl(asset: StaticAsset): string {
  return typeof asset === 'string' ? asset : asset.src
}

type BlockProps = { i: number; tint: string; at: string; icon: StaticAsset; title: string; time: string; meta: string; children?: ReactNode }

function Block({ i, tint, at, icon, title, time, meta, children }: BlockProps) {
  return (
    <div className={`pv-block ${tint}`} style={{ '--i': i } as CSSProperties}>
      <span className="pv-at">{at}</span>
      <div className="pv-body">
        <div className="pv-row">
          <img src={assetUrl(icon)} width={14} height={14} alt="" />
          <span className="pv-title">{title}</span>
          <span className="pv-at">{time}</span>
        </div>
        <span className="pv-meta">{meta}</span>
        {children}
      </div>
    </div>
  )
}
