type Spring = { angle: number; speed: number }

export function settle(spring: Spring, target: number, dt: number) {
  const gap = spring.angle - target
  const inertia = (spring.speed + 8 * gap) / 15
  const damping = Math.exp(-8 * dt)
  const wave = Math.sin(15 * dt)
  const phase = Math.cos(15 * dt)
  const displacement = damping * (gap * phase + inertia * wave)
  spring.speed = damping * 15 * (inertia * phase - gap * wave) - 8 * displacement
  spring.angle = target + displacement
  if (Math.abs(displacement) < 0.0005 && Math.abs(spring.speed) < 0.006) {
    spring.speed = 0
    spring.angle = target
    return false
  }
  return true
}

export function onWater(x: number, y: number) {
  const depth = Math.max(0.652, Math.min(0.808, y))
  const bank = 0.31 + Math.max(0, depth - 0.745) * 1.28
  return { x: Math.max(bank, Math.min(1 - bank, x)), y: depth }
}

export function lakeLife(
  stage: HTMLElement,
  boat: HTMLButtonElement,
  water: HTMLCanvasElement,
  reduced: MediaQueryList,
  signal: AbortSignal,
  wake: () => void,
) {
  const home = { x: 0.545, y: 0.69 }
  let position = home
  const rock = { angle: 0, speed: 0 }
  const flowers = Array.from({ length: 6 }, () => ({ angle: 0, speed: 0, target: 0, x: 0, y: 0, radius: 0 }))
  let width = 0,
    height = 0,
    scale = 1
  let pointer: number | null = null
  let pickup = { x: 0, y: 0 }
  const marks: { x: number; y: number; age: number; swell: number }[] = []
  let dirty = false
  let ink = '',
    sail = '',
    pennant = ''
  const hull = new Path2D('M-18 -3H17L10 2H-11Z')
  const mainsail = new Path2D('M0 -41V-6H-14Z')
  const jib = new Path2D('M3 -33L14 -6H3Z')
  const reflection = new Path2D('M-10 6L16 5L-3 9L9 12L-8 13Z')
  const ctx = water.getContext('2d')!
  const options = { signal }
  function ring(x: number, y: number, swell: number) {
    if (reduced.matches) return
    if (marks.length === 22) marks.shift()
    marks.push({ x, y, age: 0, swell })
    wake()
  }
  function sailTo(x: number, y: number) {
    const next = onWater(x, y)
    const dx = next.x - position.x
    const dy = next.y - position.y
    if (!dx && !dy) return
    if (!reduced.matches) {
      const tail = marks.at(-1)
      if (!tail || Math.hypot((tail.x - position.x) * width, (tail.y - position.y) * height) > 6)
        ring(position.x, position.y, 1)
      rock.speed = Math.max(-3.4, Math.min(3.4, rock.speed + 27 * dx + 10 * dy))
    }
    position = next
    dirty = true
    wake()
  }
  function release() {
    if (pointer === null) return
    pointer = null
    if (!reduced.matches) rock.speed -= 0.85
    ring(position.x, position.y, 1.5)
    wake()
  }
  boat.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button || pointer !== null) return
      const bounds = stage.getBoundingClientRect()
      pointer = e.pointerId
      pickup = { x: e.clientX - bounds.left - position.x * width, y: e.clientY - bounds.top - position.y * height }
      boat.setPointerCapture(pointer)
      if (!reduced.matches) rock.speed += 1.1
      wake()
    },
    options,
  )
  boat.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerId !== pointer) return
      const bounds = stage.getBoundingClientRect()
      sailTo((e.clientX - bounds.left - pickup.x) / width, (e.clientY - bounds.top - pickup.y) / height)
    },
    options,
  )
  boat.addEventListener('lostpointercapture', release, options)
  boat.addEventListener(
    'keydown',
    (e) => {
      const step = e.shiftKey ? 0.08 : 0.025
      const { x, y } = position
      switch (e.key) {
        case 'ArrowLeft':
          sailTo(x - step, y)
          break
        case 'ArrowRight':
          sailTo(x + step, y)
          break
        case 'ArrowUp':
          sailTo(x, y - step)
          break
        case 'ArrowDown':
          sailTo(x, y + step)
          break
        case 'Home':
          sailTo(home.x, home.y)
          break
        default:
          return
      }
      e.preventDefault()
    },
    options,
  )
  boat.addEventListener(
    'click',
    (e) => {
      if (e.detail === 0) sailTo(home.x, home.y)
    },
    options,
  )
  function rest() {
    if (!flowers.some((f) => f.target)) return
    for (const f of flowers) f.target = 0
    wake()
  }
  function brush(e: PointerEvent) {
    if (reduced.matches || e.target !== stage || pointer !== null || !width) return
    const x = e.offsetX,
      y = e.offsetY
    for (const f of flowers) {
      const dx = x - f.x,
        dy = y - f.y
      const weight = Math.max(0, 1 - Math.hypot(dx, dy) / f.radius)
      const force = (dx === 0 ? (x < width / 2 ? 1 : -1) : -Math.sign(dx)) * 0.14 * weight * weight
      if (force !== f.target) {
        f.target = force
        if (e.type === 'pointerdown') f.speed = force * 12
        wake()
      }
    }
    if (e.type === 'pointerdown' && y > height * 0.65 && y < height * 0.84) ring(x / width, y / height, 2.3)
  }
  stage.addEventListener('pointermove', brush, options)
  stage.addEventListener('pointerdown', brush, options)
  stage.addEventListener('pointerleave', rest, options)
  stage.addEventListener('pointercancel', rest, options)
  stage.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerType !== 'mouse') rest()
    },
    options,
  )
  stage.addEventListener(
    'pointerover',
    (e) => {
      if (e.target !== stage) rest()
    },
    options,
  )

  function draw() {
    const { x, y } = position
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.strokeStyle = sail
    for (const m of marks) {
      const q = m.age / 0.84
      const radius = (3 + q * (2 - q) * 23) * m.swell
      ctx.globalAlpha = 0.68 * (1 - q) ** 2
      ctx.beginPath()
      ctx.ellipse(m.x * width, m.y * height, radius, radius * 0.23, 0, 0.08, Math.PI * 1.86)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    const w = Math.max(0.52, width / 1000),
      h = Math.max(0.42, height / 1000)
    ctx.translate(x * width, y * height)
    ctx.scale(w, h)
    ctx.fillStyle = ink
    ctx.globalAlpha = 0.3
    ctx.fill(reflection)
    ctx.globalAlpha = 1
    ctx.translate(0, -Math.abs(rock.angle) * 7)
    ctx.rotate(rock.angle)
    ctx.fill(hull)
    ctx.fillStyle = sail
    ctx.fill(mainsail)
    ctx.fillStyle = pennant
    ctx.fill(jib)
    boat.style.transform = 'translate(' + x * width + 'px,' + (y * height - h * 17) + 'px) translate(-50%,-50%)'
  }
  return {
    flowers,
    light(w: number, h: number, dpr: number, shade: string, canvas: string, flag: string) {
      width = w
      height = h
      scale = dpr
      ink = shade
      sail = canvas
      pennant = flag
      draw()
      dirty = false
    },
    tick(dt: number) {
      let petals = false,
        again = false
      for (const f of flowers) {
        if (reduced.matches) f.target = 0
        if (f.angle === f.target && !f.speed) continue
        petals = true
        if (reduced.matches) f.angle = f.target = f.speed = 0
        else if (settle(f, f.target, dt)) again = true
      }
      if (marks.length || rock.angle || rock.speed) dirty = true
      if (reduced.matches) {
        rock.angle = rock.speed = 0
        marks.length = 0
      } else {
        if (settle(rock, 0, dt)) again = true
        for (const m of marks) m.age += dt
        while (marks.length && marks[0]!.age >= 0.84) marks.shift()
      }
      if (dirty) {
        draw()
        dirty = false
      }
      if (again || marks.length) wake()
      return petals
    },
  }
}
