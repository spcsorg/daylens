import './askMotion.css'

export const SAYS = { thinking: 'Working out your question', reading: 'Reading your day', writing: 'Writing' }

// Reports answer synchronously. Play the writing mark once there, without announcing a pending step.
export function AskMotion({ stage }: { stage: keyof typeof SAYS | 'answered' }) {
  const compact = stage === 'writing' || stage === 'answered'
  return (
    <div className="ask-motion" data-stage={stage} data-compact={compact || undefined} aria-hidden="true">
      <Mark stage={compact ? 'writing' : stage} />
      {stage === 'writing' && SAYS.writing}
      {!compact && (
        <span className="ask-phase">
          <span data-active={stage === 'thinking'}>{SAYS.thinking}</span>
          <span data-active={stage === 'reading'}>{SAYS.reading}</span>
        </span>
      )}
      <div className="ask-dots">
        {[0, 1, 2, 3, 4, 5].map(row => (
          <i key={row} style={{ animationDelay: `${stage === 'answered' ? row * 0.07 : -1.25 + row * 0.27}s` }} />
        ))}
      </div>
    </div>
  )
}

function Mark({ stage }: { stage: keyof typeof SAYS }) {
  return (
    <svg className={`ask-mark ${stage}`} viewBox="0 0 24 20">
      <rect className="frame" x="1" y="1" width="22" height="18" rx="4" />
      <path className="frame" d="M1 6.5h22" />
      <g>
        <circle className="dot" cx="5" cy="3.75" r="1.3" />
        <circle className="dot" cx="8.5" cy="3.75" r="1.3" />
        <circle className="dot" cx="12" cy="3.75" r="1.3" />
      </g>
      <rect className="scan" x="4" y="9" width="16" height="1.6" rx="0.8" />
      <g>
        <rect className="line" x="4" y="9.5" width="16" height="1.6" rx="0.8" />
        <rect className="line" x="4" y="12.5" width="12" height="1.6" rx="0.8" />
        <rect className="line" x="4" y="15.5" width="8" height="1.6" rx="0.8" />
      </g>
    </svg>
  )
}
