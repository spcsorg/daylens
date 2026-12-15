import { useEffect, useRef } from 'react'

// Sun and horizon positions are fractions of the frame. Elevation is in radians.
const LOOK = [
  { x: 0.23, y: 0.625, turbidity: 1.5, exposure: 1.1, elevation: 0.066, horizon: 0.63, ambient: 0.85 },
  { x: 0.3, y: 0.19, turbidity: 1.14, exposure: 1.38, elevation: 0.35, horizon: 1.01, ambient: 0.64 },
  { x: 0.53, y: 0.1, turbidity: 0.49, exposure: 1.17, elevation: 1.0, horizon: 1.06, ambient: 0.5 },
  { x: 0.8, y: 0.21, turbidity: 2, exposure: 1.15, elevation: 0.098, horizon: 1.03, ambient: 0.72 },
]
const sunDot = (x: string, y: string) =>
  `radial-gradient(circle at ${x} ${y}, #fffdf7 0 1.45cqh, rgba(255,244,226,0.78) 1.65cqh, rgba(255,240,220,0) 24cqh)`
const FALLBACK = [
  `${sunDot('23%', '62.5%')}, linear-gradient(#83a9df, #f2c5bd 34%, #ffe1af 62.9%, #f3dfcd 63%, #d3dae7)`,
  `${sunDot('30%', '19%')}, linear-gradient(#81b2ed, #b7d4f5 56%, #faf8ef)`,
  `${sunDot('53%', '10%')}, linear-gradient(#65a1e5, #83b9ef 50%, #d4edf7)`,
  `${sunDot('80%', '21%')}, linear-gradient(#7399d6, #d1afbd 45%, #f7c5aa 80%, #ffdaaf)`,
]
const MAX_DPR = 1.5
const MAX_PIXELS = 2_400_000
const STIFFNESS = 48
const DAMPING = 2 * Math.sqrt(STIFFNESS) * 0.95

const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.0,1.0);}'
const FRAG = `precision highp float;
uniform vec2 u_res;
uniform vec2 u_sun;
uniform vec4 u_look;
uniform float u_amb;
const float FOV = 1.2;
const float E = 40.0;
const vec3 RAY = vec3(0.0464, 0.108, 0.265);
const vec3 OZONE = vec3(0.006, 0.018, 0.0008);

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
}
// Kasten and Young relative air mass.
float airmass(float el) {
  float e = max(el, 0.0);
  return 1.0 / (sin(e) + 0.15 * pow(degrees(e) + 3.885, -1.253));
}
vec3 sky(float el, float cosT, float haze, vec3 sunT, float low, float flare) {
  vec3 ext = RAY + haze;
  float phR = 0.0597 * (1.0 + cosT * cosT);
  float phM = 0.0796 * 0.4224 / pow(1.5776 - 1.52 * cosT, 1.5);
  vec3 fog = 1.0 - exp(-ext * airmass(el));
  // Blue diffuse skylight above the warm, aerosol-rich layer along the horizon.
  float dawn = 1.0 - smoothstep(0.65, 0.95, u_look.w);
  float warm = exp(-el * el * (2.6 + 2.6 * dawn));
  vec3 diffuse = mix(sunT, vec3(0.13, 0.48, 1.04), (0.52 + 0.38 * low) * (1.0 - warm));
  vec3 light = E * (diffuse * RAY * phR * 0.87 + sunT * haze * phM * 0.68) / ext * fog;
  light += u_amb * vec3(0.07, 0.32, 0.93) * (0.6 + 0.38 * fog) * (1.0 - 0.7 * low * warm);
  light.b *= exp(-low * (0.24 + 1.6 * warm + flare));
  vec3 mist = mix(vec3(0.8, 0.55, 0.07) * warm, vec3(2.0, 0.46, 0.5), low);
  light += (1.0 - smoothstep(0.1, 0.92, u_look.z)) * mist * warm;
  return light + low * vec3(1.6, 0.56, 0.2) * flare;
}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float top = 1.0 - uv.y, aspect = u_res.x / u_res.y, px = FOV / u_res.y;
  float el = (u_look.w - top) * FOV;
  vec2 dv = vec2((uv.x - u_sun.x) * aspect, top - u_sun.y) * FOV;
  float d = length(dv), cosT = cos(d);
  float haze = 0.01 * u_look.x * (0.8 + 0.4 * noise(vec2(uv.x * aspect, top) * 2.5));
  vec3 sunT = exp(-(RAY + 0.01 * u_look.x + OZONE) * airmass(u_look.z));
  float low = 1.0 - smoothstep(0.06, 0.34, u_look.z);
  float flare = exp(-dot(dv * dv, vec2(4.0, 6.0)));
  vec3 col = sky(el, cosT, haze, sunT, low, flare);
  float dc = length(dv * vec2(1.0, 1.0 + 0.65 * low));
  col += E * mix(sunT, vec3(1.0, 0.65, 0.35), 0.6) * (0.052 * exp(-dc * 30.0) + 0.012 * exp(-dc * 7.0));
  float disk = 1.0 - smoothstep(0.0175 - px, 0.0175 + px, d);
  col = mix(col, vec3(30.0), disk);
  // At dawn the sun reflects through a shallow layer of mist, fading towards the viewer.
  float reflected = exp(min(el, 0.0) * 5.0) * (0.62 + 0.38 * exp(-dv.x * dv.x * 6.0));
  vec3 water = vec3(0.85, 1.04, 1.39) + vec3(1.35, 0.31, -0.61) * reflected;
  col = mix(water, col, smoothstep(-0.5 * px, 0.5 * px, el));
  col = pow(1.0 - exp(-col * u_look.y), vec3(0.4545));
  col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, 1.15);
  col += (hash(gl_FragCoord.xy) - hash(gl_FragCoord.xy + 19.19)) * (1.5 / 255.0);
  gl_FragColor = vec4(col, 1.0);
}`

const clampPhase = (n: number) => Math.min(3, Math.max(0, Math.round(n))) || 0

function compile(gl: WebGLRenderingContext) {
  const prog = gl.createProgram()
  if (!prog) return null
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const shader = gl.createShader(type)
    if (!shader) {
      gl.deleteProgram(prog)
      return null
    }
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    gl.attachShader(prog, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(prog)
  if (gl.getProgramParameter(prog, gl.LINK_STATUS)) return prog
  gl.deleteProgram(prog)
  return null
}

export function Sky({ phase }: { phase: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const go = useRef<(target: number) => void>(() => {})
  const initial = useRef(clampPhase(phase))

  useEffect(() => {
    const canvas = ref.current!
    const stage = canvas.parentElement!
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    let target = initial.current
    let p = target
    let v = 0
    let raf = 0
    let last = 0
    let draw: (() => void) | null = null
    let release = () => {}

    const paint = () => {
      if (draw) draw()
      else {
        // A lost context can leave an opaque surface over the CSS sky.
        stage.style.background = FALLBACK[target]!
        canvas.style.opacity = '0'
      }
    }
    const settle = () => {
      cancelAnimationFrame(raf)
      raf = 0
      p = target
      v = 0
      canvas.dataset.phase = String(target)
      paint()
    }

    const init = () => {
      draw = null
      // failIfMajorPerformanceCaveat keeps software renderers, which burn CPU, on the CSS sky.
      const gl = canvas.getContext('webgl', {
        alpha: false, antialias: false, depth: false, stencil: false,
        powerPreference: 'low-power', failIfMajorPerformanceCaveat: true,
      })
      const prog = gl && !gl.isContextLost() ? compile(gl) : null
      if (!gl || !prog) {
        canvas.dataset.renderer = 'fallback'
        return
      }
      const buf = gl.createBuffer()
      if (!buf) {
        gl.deleteProgram(prog)
        canvas.dataset.renderer = 'fallback'
        return
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
      gl.useProgram(prog)
      const loc = gl.getAttribLocation(prog, 'a')
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
      const u = (name: string) => gl.getUniformLocation(prog, name)
      const [uRes, uSun, uLook, uAmb] = [u('u_res'), u('u_sun'), u('u_look'), u('u_amb')]
      release = () => {
        gl.deleteBuffer(buf)
        gl.deleteProgram(prog)
      }
      draw = () => {
        const phase = Math.min(Math.max(p, 0), LOOK.length - 1)
        const i = Math.min(Math.floor(phase), LOOK.length - 2)
        const a = LOOK[i]!, b = LOOK[i + 1]!
        const at = (key: keyof typeof a) => a[key] + (b[key] - a[key]) * (phase - i)
        gl.viewport(0, 0, canvas.width, canvas.height)
        gl.uniform2f(uRes, canvas.width, canvas.height)
        gl.uniform2f(uSun, at('x'), at('y'))
        gl.uniform4f(uLook, at('turbidity'), at('exposure'), at('elevation'), at('horizon'))
        gl.uniform1f(uAmb, at('ambient'))
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      stage.style.background = ''
      canvas.style.opacity = ''
      canvas.dataset.renderer = 'webgl'
    }

    const step = (now: number) => {
      const dt = Math.min((now - last) / 1000, 1 / 30)
      last = now
      v += (STIFFNESS * (target - p) - DAMPING * v) * dt
      p += v * dt
      if (Math.abs(target - p) < 5e-4 && Math.abs(v) < 5e-3) return settle()
      paint()
      raf = requestAnimationFrame(step)
    }

    go.current = (next) => {
      if (next === target && !raf) return
      target = next
      if (reduce.matches || !draw) return settle()
      if (!raf) {
        last = performance.now()
        raf = requestAnimationFrame(step)
      }
    }

    const resize = () => {
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      const scale = Math.min(window.devicePixelRatio || 1, MAX_DPR, Math.sqrt(MAX_PIXELS / Math.max(w * h, 1)))
      canvas.width = Math.max(1, Math.round(w * scale))
      canvas.height = Math.max(1, Math.round(h * scale))
      if (!raf) paint()
    }
    const onReduce = () => {
      if (reduce.matches && raf) settle()
    }
    const onLost = (e: Event) => {
      e.preventDefault()
      draw = null
      canvas.dataset.renderer = 'fallback'
      settle()
    }
    const onRestored = () => {
      init()
      paint()
    }

    init()
    settle()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    reduce.addEventListener('change', onReduce)
    canvas.addEventListener('webglcontextlost', onLost)
    canvas.addEventListener('webglcontextrestored', onRestored)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      reduce.removeEventListener('change', onReduce)
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
      stage.style.background = ''
      release()
      go.current = () => {}
    }
  }, [])

  useEffect(() => {
    go.current(clampPhase(phase))
  }, [phase])

  return (
    <canvas
      ref={ref}
      className="wl-sky"
      aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
    />
  )
}
