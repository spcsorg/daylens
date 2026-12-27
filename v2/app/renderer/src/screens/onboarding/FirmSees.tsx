import { Icon } from '../../ui/Icon.tsx'
import { FIRM_NEVER_SEES, FIRM_SEES, FIRM_WHEN, FIRM_WHO, firmSees } from './copy.ts'
import { Block } from './Preview.tsx'
import doc from './welcome/doc.svg'
import './firm-sees.css'

export function FirmSees({ firm }: { firm?: string }) {
  const name = firm ?? 'your firm'
  return (
    <>
      <h1>{firmSees(name)}</h1>
      <div className="wl-firm">
        <List title={`${name[0]!.toUpperCase()}${name.slice(1)} sees`} items={FIRM_SEES} />
        <List title={`${name[0]!.toUpperCase()}${name.slice(1)} never sees`} items={FIRM_NEVER_SEES} />
      </div>
      <p>{FIRM_WHO}</p>
      <p>{FIRM_WHEN}</p>
    </>
  )
}

function List({ title, items }: { title: string; items: typeof FIRM_SEES | typeof FIRM_NEVER_SEES }) {
  return (
    <section>
      <h2>{title}</h2>
      <ul>
        {items.map(([icon, text]) => (
          <li key={text}>
            <Icon name={icon} />
            {text}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One invented entry, with exactly what the firm gets of it. */
export function FirmEntry() {
  return (
    <section className="wl-card pv-day">
      <Block i={0} tint="lakeview" at="10:00" icon={doc} title="Excel" time="1h" meta="Marlow Bakery · 2026 audit" />
    </section>
  )
}
