import { lakeLife } from './motion.ts'

export function mountDaylight(
  stage: HTMLElement,
  sun: HTMLElement,
  lake: HTMLCanvasElement,
  water: HTMLCanvasElement,
  boat: HTMLButtonElement,
  garden: HTMLCanvasElement,
  grain: HTMLCanvasElement,
  initial: number,
) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let W = 0,
    H = 0,
    R = 0,
    X = 0,
    Y = 0,
    dpr = 1,
    day = initial,
    aim = initial,
    wind = 0,
    breeze = 0,
    lean = 0,
    tilt = 0,
    frame = 0,
    drag: number | null = null,
    seed = 8,
    last = 0
  let visible = true
  const mix = (a: number, b: number, t: number) => a + (b - a) * t,
    limit = (a: number, n: number, b: number) => Math.min(b, Math.max(a, n)),
    rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  const palettes = [
    '8cbaca f8c7a0 ffe598 fffda4 a79089 987f74 706d60 435748 243f34 c7aa75 ffdf89 e88a46 20472e 99a937 f7cf56 ff6942',
    '56a9d6 ace1ed fff4c3 fffff0 9ebcc0 719e9c 447b76 2c6551 154c40 46898c a4dbcc fffdda 134736 70aa3b f2dc56 ff643b',
    '353868 d67a79 ffab4b fff177 c06765 945366 653f58 41334a 242b40 70435c ff9351 d56241 141e34 624051 e06947 e54639',
  ].map((set) => set.split(' ').map((c) => c.match(/../g)!.map((i) => parseInt(i, 16))))
  const tone = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(mix(v, b[i]!, t)))
  const rgb = (a: number[], k = 1) => 'rgba(' + a.join(',') + ',' + k + ')'
  const path = (
    c: CanvasRenderingContext2D,
    d: string,
    fill: string | CanvasGradient | null,
    stroke?: string,
    width = 1,
  ) => {
    let p = new Path2D(d)
    if (fill) {
      c.fillStyle = fill
      c.fill(p)
    }
    if (stroke) {
      c.lineWidth = width
      c.strokeStyle = stroke
      c.stroke(p)
    }
  }
  function oval(
    c: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    color: string | CanvasGradient,
    r = 0,
  ) {
    c.fillStyle = color
    c.beginPath()
    c.ellipse(x, y, w, h, r, 0, Math.PI * 2)
    c.fill()
  }
  function stops(g: CanvasGradient, ...colors: string[]) {
    colors.forEach((s, i) => g.addColorStop(i / (colors.length - 1), s))
    return g
  }
  const veins = new Path2D(
    Array.from(
      { length: 12 },
      (_, i) => 'M-2 ' + (-12 - i * 6) + 'q5 -12 20 -18 M-2 ' + (-12 - i * 6) + 'q-9 -12 -18 -17',
    ).join(' '),
  )
  const events = new AbortController()
  const life = lakeLife(stage, boat, water, reduced, events.signal, wake)
  let drawFlowers = () => {}
  function paint() {
    if (!W || !H) return
    const t = limit(0, day, 1),
      n = t < 0.5 ? 0 : 1,
      f = t * 2 - n,
      P = palettes[n]!.map((col, i) => tone(col, palettes[n + 1]![i]!, f)),
      C = (i: number, k?: number) => rgb(P[i]!, k)
    const mobile = innerWidth <= 850
    R = limit(27, Math.min(W, H) * 0.075, 80)
    X = W * (0.21 + 0.58 * day)
    Y = H * ((mobile ? 0.38 : 0.337) - (mobile ? 0.155 : 0.17) * Math.sin(Math.PI * t))
    sun.style.width = sun.style.height = 2 * R + 'px'
    sun.style.transform = 'translate3d(' + (X - R) + 'px,' + (Y - R) + 'px,0)'
    sun.setAttribute('aria-valuenow', String(Math.round(t * 100)))
    sun.setAttribute('aria-valuetext', t < 0.28 ? 'Morning' : t > 0.73 ? 'Evening' : 'Midday')
    stage.style.color = t > 0.72 ? '#fff8e3' : '#142f37'
    const c = lake.getContext('2d')!
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.fillStyle = stops(c.createLinearGradient(0, 0, 0, H * 0.58), C(0), C(1), C(2))
    c.fillRect(0, 0, W, H)
    let halo = c.createRadialGradient(X, Y, R * 0.7, X, Y, R * 5.8)
    halo.addColorStop(0, C(3, 0.98))
    halo.addColorStop(0.13, C(3, 0.56))
    halo.addColorStop(0.5, C(3, 0.16))
    halo.addColorStop(1, C(3, 0))
    c.fillStyle = halo
    c.fillRect(0, 0, W, H)
    seed = 1421
    if (t > 0.68) {
      for (let i = 0; i < 56; i++)
        oval(c, rand() * W, rand() * H * 0.26, 0.4 + rand(), 0.9, rgb([255, 246, 224], (t - 0.68) * rand() * 2.4))
    }
    seed = 1421
    c.save()
    c.translate(-wind * 3, 0)
    c.scale(W / 1000, H / 1000)
    for (let [x, y, k] of [
      [735, 311, 1.3],
      [164, 219, 0.58],
      [533, 116, 0.36],
      [864, 382, 0.57],
      [-10, 376, 0.95],
    ] as const) {
      c.save()
      c.translate(x, y)
      c.scale(k, k * 0.63)
      path(
        c,
        'M-144 3Q-126 0 -106 -3 Q-85 -13 -55 -10 Q-40 -15 -23 -15 Q-9 -31 18 -26 Q66 -69 104 -23 Q129 -26 148 -8 Q194 -8 224 -1 Q110 4 38 1Z',
        C(3, 0.33),
      )
      path(c, 'M-94 12Q23 5 122 9Q26 16-94 12M-159 19 Q-94 14 -63 19Z', C(3, 0.36))
      c.restore()
    }
    c.restore()
    oval(c, X, Y, R, R, stops(c.createLinearGradient(0, Y - R, 0, Y + R), '#fffef3', C(3)))
    c.save()
    c.translate(3 * wind, tilt * 2)
    c.scale(W / 1000, H / 1000)
    for (let [x, y, s] of [
      [547, 339, 1],
      [605, 311, 0.62],
      [514, 296, 0.49],
    ] as const) {
      c.save()
      c.translate(x, y)
      c.scale(s, s)
      path(c, 'M-22 -10 Q-7 -9 1 -1 Q10 -8 25 -5 Q11 -5 1 4 Q-10 -7 -22 -10Z', C(8, 0.89))
      c.restore()
    }
    c.restore()
    c.fillStyle = stops(c.createLinearGradient(0, H * 0.58, 0, H * 0.94), C(10), C(9), C(8))
    c.fillRect(0, H * 0.58, W, H * 0.44)
    for (let i = 0; i < 410; i++) {
      let y = rand() ** 1.3,
        x = rand() * W
      oval(c, x, H * (0.59 + y * 0.33), W * rand() * 0.05, 0.28 + rand() * 0.8, C(i % 3 ? 3 : 8, 0.07 + rand() * 0.22))
    }
    for (let i = 0; i < 157; i++) {
      let y = rand() ** 1.55
      oval(
        c,
        X + (rand() + rand() - 1) * R * (0.93 + y * 1.5),
        H * (0.59 + y * 0.31),
        W * (0.002 + rand() * 0.025),
        0.5 + rand() * H * 0.0018,
        C(3, 0.8 - y * 0.57),
      )
    }
    const hills = [
      'M-40 422Q20 418 80 455Q145 452 216 487Q280 493 379 431Q452 401 492 416Q551 436 581 450Q630 464 652 456Q742 425 804 452Q899 473 1040 403V594H-40Z',
      'M-40 531Q74 520 132 541Q282 586 455 484Q543 444 594 470Q667 496 733 501Q881 401 1040 504V595H-40Z',
      'M1040 422Q959 422 904 450Q846 471 800 468Q760 466 687 508Q561 532 452 579L391 593Q765 599 1040 590Z',
      'M-40 446Q13 437 80 467Q139 493 208 504Q258 511 350 566Q415 595 499 614L-40 615Z',
      'M1040 515Q970 510 898 549Q850 563 795 565Q722 575 697 597Q663 618 606 629Q807 644 1040 628Z',
    ]
    for (let [i, d] of hills.entries()) {
      c.save()
      c.scale(W / 1000, H / 1000)
      let light = c.createLinearGradient(0, 0, 1000, 0),
        at = X / W
      light.addColorStop(0, C(4 + i))
      light.addColorStop(at, rgb(tone(P[4 + i]!, P[2]!, (0.53 - i * 0.075) * (1 - 0.58 * Math.sin(t * Math.PI)))))
      light.addColorStop(1, C(4 + i))
      path(c, d, light)
      c.clip(new Path2D(d))
      for (let j = 0; j < 70; j++) {
        let u = rand() * 1000,
          v = rand() * 140 + 450
        oval(c, u, v, rand() * 95, 1 + rand() * 3, C(2, 0.034), 0.28 * Math.sin(j))
      }
      c.restore()
    }
    c.save()
    c.scale(W / 1000, H / 1000)
    for (let [x, y, s] of [
      [74, 471, 1],
      [95, 481, 0.5],
      [138, 498, 0.75],
      [796, 575, 0.45],
      [867, 563, 0.8],
      [917, 552, 1],
      [943, 540, 1.3],
      [766, 585, 0.6],
      [189, 510, 0.5],
      [259, 535, 0.65],
    ] as const) {
      const cast = (0.5 - t) * 120 * s
      c.save()
      c.translate(x, y)
      c.transform(cast < 0 ? -s : s, cast < 0 ? -0.37 * s : 0.37 * s, cast / 24, -0.46 * s, 0, 1)
      oval(c, 0, -22, 25, 6, C(8, 0.38))
      path(c, 'M-2 3V-21H2V3Z', C(8, 0.45))
      c.restore()
      c.save()
      c.translate(x, y)
      c.scale(s, s)
      path(c, 'M-2 5L-2 -16L-15 -25L-3 -20L0 -27L3 -19L16 -29L3 -15L2 5Z', C(7))
      for (let i = 0; i < 16; i++) oval(c, rand() * 35 - 18, -19 - rand() * 8, rand() * 16 + 4, rand() * 6 + 2, C(7))
      c.restore()
    }
    c.restore()
    life.light(W, H, dpr, C(8), C(3), C(11))
    drawFlowers = () => {
      let bloomIndex = 0
      seed = 403
      const g = garden.getContext('2d')!
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, W, H)
      const unit = Math.min(W / 850, H / 810)
      function leaf(x: number, y: number, h: number, angle: number, breadth: number, back: boolean, flip: number) {
        g.save()
        g.translate(x, y)
        g.rotate(angle)
        g.scale(breadth * flip, h / 100)
        const bias = Math.sin(angle) * (0.5 - t) + 0.5
        const dark = tone(P[12]!, P[8]!, rand() * 0.36),
          bright = tone(P[13]!, P[14]!, rand() * 0.22)
        const top = tone(dark, bright, (back ? 0.34 : 0.62) + rand() * 0.19)
        let d = 'M0 0C-14 -22 -23 -54 -1 -100C-1 -73 34 -56 0 0Z'
        path(g, d, stops(g.createLinearGradient(0, 0, 0, -100), rgb(dark), rgb(top)))
        path(
          g,
          'M0 0Q-6 -53 -1 -100C-1 -73 34 -56 0 0Z',
          rgb(bias > 0.48 ? bright : P[12]!, 0.2 + Math.abs(bias - 0.48) * 0.54),
        )
        g.clip(new Path2D(d))
        path(g, 'M0 0Q-6 -53 -1 -100', null, rgb(bright, 0.54), 0.6)
        g.strokeStyle = rgb(bright, 0.18)
        g.lineWidth = 0.36
        g.stroke(veins)
        g.restore()
      }
      function bloom(x: number, y: number, k: number, a: number) {
        g.save()
        g.translate(x, y)
        g.rotate(a + t * 0.37)
        g.scale(k, k * 0.84)
        for (let j = 0; j < 9; j++) {
          g.rotate(0.698)
          g.save()
          g.scale(0.86 + rand() * 0.29, 0.8 + rand() * 0.37)
          path(
            g,
            'M0 0C-6 -7 -20 -23 -9 -29Q-5 -34 0 -30Q8 -35 11 -27C15 -15 5 -6 0 0Z',
            stops(
              g.createLinearGradient(0, 0, 0, -31),
              rgb(tone(P[15]!, P[8]!, 0.4)),
              C(15),
              rgb(tone(P[15]!, P[3]!, 0.15 + rand() * 0.36)),
            ),
          )
          path(g, 'M0 -3L-5 -27M2 -7L6 -22', null, C(3, 0.31), 0.7)
          g.restore()
        }
        oval(g, 0, 0, 8, 7, C(8))
        for (let i = 0; i < 27; i++) {
          let a = i * 2.4,
            r = Math.sqrt(i) * 1.5
          oval(g, Math.cos(a) * r, Math.sin(a) * r, 1.35, 1.5, C(i % 3 ? 14 : 11))
        }
        g.restore()
      }
      for (let side of [1, -1]) {
        g.save()
        g.translate(side === 1 ? -4 : W + 4, H + 5)
        g.scale(unit * side, unit)
        g.transform(1, 0, side * 0.095 * (0.5 - t), 1, 0, 0)
        for (let j = 0; j < 22; j++) {
          let x = rand() * 330,
            h = rand() * 107 + 30 + Math.max(0, 175 - x) * 0.79
          leaf(x, 27, h, rand() * 1.8 - 0.9, h * (0.005 + rand() * 0.005), true, j % 2 ? 1 : -1)
        }
        for (let [x, h, bend, s] of side === 1
          ? ([
              [73, 399, 82, 1],
              [55, 301, 179, 0.73],
              [194, 187, 115, 0.58],
            ] as const)
          : ([
              [70, 342, 20, 0.83],
              [43, 252, 145, 0.77],
              [114, 145, 157, 0.5],
            ] as const)) {
          const stem = life.flowers[bloomIndex++]!
          const anchor = x + bend
          stem.x = (side === 1 ? -4 : W + 4) + unit * (side * anchor - 0.095 * (0.5 - t) * h)
          stem.y = H + 5 - unit * h
          stem.radius = Math.max(38, unit * 84 * s)
          const curve = side * stem.angle
          const cx = anchor + h * curve,
            cy = -h + Math.abs(curve) * h * 0.17
          path(g, 'M' + x + ' 30 Q' + (x - 8) + ' ' + -h * 0.73 + ' ' + cx + ' ' + cy, null, C(12), 4 * s)
          path(g, 'M' + (x + 2) + ' 30 Q' + (x - 6) + ' ' + -h * 0.73 + ' ' + cx + ' ' + cy, null, C(13, 0.85), 1.6 * s)
          for (let j = 1; j < 7; j++) {
            let f = j / 8,
              u = x - 16 * f * (1 - f) + (cx - x) * f * f,
              v = 30 * (1 - f) ** 2 - 1.46 * h * f * (1 - f) + cy * f * f,
              sign = j % 2 ? 1 : -1
            leaf(u, v, s * (133 - j * 10), 0.32 + sign * (0.71 + rand() * 0.39), s * (1.42 - j * 0.113), false, sign)
          }
          bloom(cx, cy, s * 1.2, side * 0.3 + curve * 1.8)
        }
        for (let i = 0; i < 18; i++) {
          let x = rand() * 260,
            h = rand() * 132 + 63 + Math.max(0, 132 - x)
          leaf(x, 39, h, rand() * 1.95 - 0.82, h * (0.006 + rand() * 0.006), false, i % 2 ? 1 : -1)
        }
        for (let j = 0; j < 57; j++) {
          let x = rand() * 468,
            y = 26 + rand() * 94,
            h = rand() * 115 + 43 + (1 - x / 468) * 72
          leaf(x, y, h, rand() * 1.7 - 0.8, h * 0.0035, true, 1)
        }
        g.restore()
      }
    }
    drawFlowers()
  }

  function tick(now: number) {
    frame = 0
    // The springs and fades use elapsed time, so slow frames need no catch-up draws.
    const dt = last ? Math.max(0, now - last) : 16
    last = now
    const k = 1 - Math.exp(-dt / 43)
    const swaying = life.tick(dt / 1000)
    if (day !== aim) {
      day = drag !== null || reduced.matches || Math.abs(aim - day) < 0.0005 ? aim : mix(day, aim, k)
      paint()
    } else if (swaying) drawFlowers()
    if (lean !== wind || breeze !== tilt) {
      wind = Math.abs(lean - wind) < 0.005 ? lean : mix(wind, lean, k)
      tilt = Math.abs(breeze - tilt) < 0.005 ? breeze : mix(tilt, breeze, k)
      garden.style.transform =
        wind || tilt
          ? 'scale(1.035) translate(' + wind * 6 + 'px,' + tilt * 3 + 'px) skewX(' + wind * 0.7 + 'deg)'
          : 'scale(1.035)'
    }
    if (wind !== lean || tilt !== breeze || day !== aim) wake()
    if (!frame) last = 0
  }
  function wake() {
    if (!frame && !document.hidden && visible) frame = requestAnimationFrame(tick)
  }
  function size() {
    W = stage.clientWidth
    H = stage.clientHeight
    dpr = Math.min(devicePixelRatio, 1.5, 1800 / Math.max(W, H))
    for (let c of [lake, water, garden]) {
      c.width = Math.round(W * dpr)
      c.height = Math.round(H * dpr)
    }
    garden.style.transform = 'scale(1.035)'
    grain.width = W
    grain.height = H
    const g = grain.getContext('2d')!,
      tile = document.createElement('canvas')
    tile.width = tile.height = 173
    let ct = tile.getContext('2d')!,
      img = ct.createImageData(173, 173)
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = img.data[i + 1] = img.data[i + 2] = rand() < 0.5 ? 0 : 255
      img.data[i + 3] = rand() * 16
    }
    ct.putImageData(img, 0, 0)
    g.fillStyle = g.createPattern(tile, 'repeat')!
    g.fillRect(0, 0, W, H)
    paint()
  }

  const resize = new ResizeObserver(size)
  resize.observe(stage)
  const visibility = new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting)
    if (visible) wake()
  })
  visibility.observe(stage)
  const { signal } = events
  document.addEventListener('visibilitychange', wake, { signal })
  let offset = 0
  sun.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button || drag !== null) return
      drag = e.pointerId
      offset = e.clientX - stage.getBoundingClientRect().left - X
      sun.setPointerCapture(drag)
    },
    { signal },
  )
  document.addEventListener(
    'pointermove',
    (e) => {
      if (drag !== null) {
        if (e.pointerId !== drag) return
        const q = ((e.clientX - stage.getBoundingClientRect().left - offset) / W - 0.21) / 0.58
        const bound = limit(0, q, 1),
          extra = q - bound
        aim = bound + (reduced.matches ? 0 : Math.sign(extra) * 0.074 * (1 - Math.exp(-Math.abs(extra) * 4)))
        wake()
      } else if (visible && !reduced.matches && e.pointerType === 'mouse') {
        lean = limit(-1, (e.clientX / innerWidth) * 2 - 1, 1)
        breeze = (e.clientY / innerHeight) * 2 - 1
        wake()
      }
    },
    { signal },
  )
  document.documentElement.addEventListener(
    'pointerleave',
    () => {
      if (!lean && !breeze) return
      lean = breeze = 0
      wake()
    },
    { signal },
  )
  sun.addEventListener(
    'lostpointercapture',
    () => {
      drag = null
      aim = limit(0, aim, 1)
      wake()
    },
    { signal },
  )
  sun.addEventListener(
    'keydown',
    (e) => {
      const values: Record<string, number> = {
        ArrowLeft: aim - 0.05,
        ArrowDown: aim - 0.05,
        ArrowRight: aim + 0.05,
        ArrowUp: aim + 0.05,
        Home: 0,
        End: 1,
        PageUp: aim + 0.25,
        PageDown: aim - 0.25,
      }
      const v = values[e.key]
      if (v === undefined) return
      e.preventDefault()
      aim = limit(0, v, 1)
      wake()
    },
    { signal },
  )
  reduced.addEventListener(
    'change',
    () => {
      lean = breeze = 0
      if (reduced.matches) {
        wind = tilt = 0
        garden.style.transform = 'scale(1.035)'
      }
      wake()
    },
    { signal },
  )
  return () => {
    events.abort()
    resize.disconnect()
    visibility.disconnect()
    cancelAnimationFrame(frame)
  }
}
