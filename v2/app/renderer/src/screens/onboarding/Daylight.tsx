'use client'

import { useEffect, useRef } from 'react'
import { mountDaylight } from './daylight/painting.ts'
import './daylight/daylight.css'
import './daylight/paper.css'

export function Daylight({ initial = 0 }: { initial?: number }) {
  const stage = useRef<HTMLDivElement>(null)
  const sun = useRef<HTMLDivElement>(null)
  const lake = useRef<HTMLCanvasElement>(null)
  const garden = useRef<HTMLCanvasElement>(null)
  const grain = useRef<HTMLCanvasElement>(null)
  useEffect(
    () => mountDaylight(stage.current!, sun.current!, lake.current!, garden.current!, grain.current!, initial),
    [initial],
  )
  return (
    <div ref={stage} className="daylight">
      <canvas ref={lake} aria-hidden="true" />
      <canvas ref={garden} aria-hidden="true" />
      <canvas ref={grain} aria-hidden="true" />
      <div className="daylight-brand">Daylens</div>
      <div
        ref={sun}
        className="daylight-sun"
        role="slider"
        tabIndex={0}
        aria-label="Sun, morning to evening"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(initial * 100)}
      />
    </div>
  )
}
