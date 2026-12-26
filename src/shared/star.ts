/// <reference lib="dom" />
/*
 * The star: what a person talks to on the voice screen, in a chat's message box and on the bar (docs/plans/VOICE_CONTROL_PLAN.md, 5.1). A small sun in
 * Celeste's colours with two eyes, drawn by one shader. Its state can be read without a word: it breathes when it is ready, its inside turns faster
 * while it thinks, it looks at what it presses, it is eclipsed while it waits for an answer, and it smiles once when it is done.
 *
 * `makeStar` uses nothing but its arguments and the browser. The bar is a page without modules, and gets it as text (src/main/desktop/voice-bar.ts).
 */

export type StarMood = 'ready' | 'listening' | 'talking' | 'thinking' | 'working' | 'asking' | 'done'

export interface StarOptions {
  /** The fragment shader. */
  shader: string
  /** Whether it stands on something light. Read for every picture, so the theme can change under it. */
  light: () => boolean
  /** Less movement: it still breathes and blinks, and nothing sweeps or flares. */
  calm: () => boolean
}

export interface Star {
  mood(m: StarMood): void
  /** Looks that way: each from -1 to 1. Null: where it likes. */
  look(at: { x: number; y: number } | null): void
  /** How loud the person talks, from 0 to 1. Until it is told that, it listens to a voice that it only imagines. */
  hear(level: number): void
  /** Draws the next picture. `seconds` since the last one. */
  draw(seconds: number): void
  /** Draws by itself for as long as the page is seen, about 30 times a second. `every`: the milliseconds between two pictures. */
  run(every?: number): void
  stop(): void
  /** Gives the drawing surface back to the computer. */
  free(): void
}

export const STAR_SHADER = `precision highp float;uniform vec2 r;uniform float t,l,e,f,h,w;
float H(vec3 p){p=fract(p*.3183+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float N(vec3 x){vec3 i=floor(x),u=fract(x);u=u*u*(3.-2.*u);return mix(mix(mix(H(i),H(i+vec3(1,0,0)),u.x),mix(H(i+vec3(0,1,0)),H(i+vec3(1,1,0)),u.x),u.y),mix(mix(H(i+vec3(0,0,1)),H(i+vec3(1,0,1)),u.x),mix(H(i+vec3(0,1,1)),H(i+vec3(1,1,1)),u.x),u.y),u.z);}
float F(vec3 p){return N(p)*.68+N(p*2.03+3.)*.26+N(p*4.1+7.)*.06;}
void main(){vec2 p=(gl_FragCoord.xy*2.-r)/r.y;float d=length(p),a=atan(p.y,p.x);
vec2 c=vec2(cos(a),sin(a));
float R=.47+l*.17*(N(vec3(c*2.2,t*1.7))-.35)+l*.06*(N(vec3(c*5.,t*3.1))-.5);
vec3 blue=vec3(.33,.45,.98),vio=vec3(.55,.29,.86),mag=vec3(.80,.27,.60),rose=vec3(.98,.30,.52),pale=vec3(1.,.84,.90),deep=vec3(.08,.09,.27);
vec3 rim=mix(mix(blue,vio,smoothstep(-.9,-.1,c.x+c.y*.4)),mix(rose,pale,.15),smoothstep(-.1,.95,c.x*.7+c.y*.6));
vec4 o=vec4(0.);
if(d<R){vec2 q=p/R;float z=sqrt(max(0.,1.-dot(q,q)));vec3 n=vec3(q,z);float s=t*.22;vec3 m=vec3(n.x*cos(s)+n.z*sin(s),n.y,n.z*cos(s)-n.x*sin(s));
float g=F(m*1.1+vec3(0.,t*.12,0.)),v=F(m*1.35+g*1.9+vec3(t*.1,0.,t*.07));
float k=v+.27*dot(n,normalize(vec3(.55,.6,.42)))-.05+h*.09;
vec3 col=mix(deep,vio,smoothstep(.16,.56,k));col=mix(col,mag,smoothstep(.4,.7,k));col=mix(col,rose,smoothstep(.54,.84,k));col=mix(col,pale,smoothstep(.72,1.06,k+l*.12));
col*=.5+.62*smoothstep(-.5,.9,dot(n,normalize(vec3(.45,.6,.6))));
float fr=pow(1.-z,2.4);col+=rim*fr*(.85+l*.6);
col+=pale*.5*pow(max(0.,dot(n,normalize(vec3(.42,.62,.66)))),26.);
vec2 off=mix(vec2(-1.25,.45),vec2(.012,-.012),e);float sh=1.-smoothstep(R*.93,R*.965,length(p-off));
col=mix(col,vec3(.035,.04,.11)+rim*pow(d/R,9.)*.35,sh*min(1.,e*3.)*.97);
float aa=smoothstep(R,R-.012,d);o=vec4(col*aa,aa);}
float x=max(0.,d-R);float st=.72+.55*N(vec3(c*3.2,t*.5));
float ha=(exp(-x*16.)*.75+exp(-x*5.2)*.34*st)*(.72+l*.7+e*.55+h*.12)*smoothstep(1.,.62,d);
ha*=mix(1.,.8,w);vec3 hc=mix(rim,pale,exp(-x*30.)*.5);
if(f>0.&&f<1.){float y=abs(d-(R+f*.5));ha+=exp(-y*46.)*(1.-f)*1.1;}
ha=clamp(ha,0.,1.)*smoothstep(1.,.86,d);
gl_FragColor=o+vec4(hc*ha,ha)*(1.-o.a);}`

/** A star on a canvas. Its size is the canvas's own width in pixels (the height is the same); the body takes a little under half of it. */
export function makeStar(canvas: HTMLCanvasElement, first: StarMood, options: StarOptions): Star {
  const x = canvas.getContext('2d') as CanvasRenderingContext2D
  // How loud, how fast, how much eclipsed, how warm.
  const LOOKS: Record<StarMood, [number, number, number, number]> = {
    ready: [0.03, 0.5, 0, 0.2],
    listening: [0.3, 0.9, 0, 0.5],
    talking: [0.16, 1.1, 0, 0.9],
    thinking: [0.09, 3.4, 0, 0.6],
    working: [0.07, 1.5, 0, 0.6],
    asking: [0.03, 0.35, 1, 0.2],
    done: [0.05, 0.8, 0, 1]
  }
  let mood = first
  const now = [...LOOKS[first]] as [number, number, number, number]
  let time = Math.random() * 40
  let clock = Math.random() * 40
  let flare = 0
  let blink = 2 + Math.random() * 3
  const gaze = { x: 0, y: 0 }
  let aim: { x: number; y: number } | null = null
  let loud: number | null = null
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let every = 33
  let last = 0

  // The light of it is drawn on a surface of its own, and copied, because the eyes are drawn over it with ordinary strokes.
  const surface = document.createElement('canvas')
  let gl: WebGLRenderingContext | null = null
  let at: Record<string, WebGLUniformLocation | null> | null = null
  const begin = () => {
    at = null
    surface.width = surface.height = canvas.width
    gl = surface.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' })
    const program = gl?.createProgram()
    if (!gl || !program) return
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'],
      [gl.FRAGMENT_SHADER, options.shader]
    ] as const) {
      const part = gl.createShader(kind)
      if (!part) return
      gl.shaderSource(part, source)
      gl.compileShader(part)
      gl.attachShader(program, part)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const corner = gl.getAttribLocation(program, 'a')
    gl.enableVertexAttribArray(corner)
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)
    const places: Record<string, WebGLUniformLocation | null> = {}
    for (const name of ['r', 't', 'l', 'e', 'f', 'h', 'w']) places[name] = gl.getUniformLocation(program, name)
    at = places
  }
  begin()
  // The computer's graphics can be taken away for a moment (a sleeping laptop, a driver that starts again).
  surface.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    at = null
  })
  surface.addEventListener('webglcontextrestored', begin)

  const light = (S: number) => {
    if (gl && at) {
      if (surface.width !== S) surface.width = surface.height = S
      gl.viewport(0, 0, S, S)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform2f(at['r'] ?? null, S, S)
      const values: Record<string, number> = { t: time, l: now[0], e: now[2], f: flare, h: now[3], w: options.light() ? 1 : 0 }
      for (const name of Object.keys(values)) gl.uniform1f(at[name] ?? null, values[name] ?? 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      x.drawImage(surface, 0, 0)
      return
    }
    // No WebGL: a plain disc in the same colours.
    const g = x.createRadialGradient(S * 0.56, S * 0.42, 0, S / 2, S / 2, S * 0.46)
    const stops: [number, string][] = [
      [0, '#ffd6e4'],
      [0.2, '#f5487f'],
      [0.42, '#7440a0'],
      [0.5, '#2a2460'],
      [0.52, 'rgba(200,88,214,.5)'],
      [1, 'rgba(200,88,214,0)']
    ]
    for (const [where, colour] of stops) g.addColorStop(where, colour)
    x.fillStyle = g
    x.fillRect(0, 0, S, S)
  }

  const face = (dt: number, S: number, calm: boolean) => {
    const R = S * 0.235
    let to = { x: 0, y: 0 }
    if (aim) to = aim
    else if (mood === 'thinking') to = calm ? { x: 0.5, y: -0.55 } : { x: Math.sin(clock * 1.5) * 0.55, y: -0.55 }
    else if (mood === 'listening') to = { x: 0.05, y: 0.12 }
    else if (mood === 'working') to = { x: calm || Math.sin(clock * 0.9) > 0 ? 0.7 : -0.6, y: 0.25 }
    else if (mood === 'ready') to = { x: Math.sin(clock * 0.43) * 0.3, y: Math.sin(clock * 0.31) * 0.15 }
    const ease = 1 - Math.exp(-dt * 9)
    gaze.x += (to.x - gaze.x) * ease
    gaze.y += (to.y - gaze.y) * ease
    blink -= dt
    if (blink < -0.16) blink = 2.2 + Math.random() * 3.4
    const open = blink < 0 ? Math.abs(blink + 0.08) / 0.08 : 1
    const wide = R * 0.14
    const tall = R * (mood === 'listening' ? 0.4 : mood === 'asking' ? 0.33 : 0.35) * Math.max(0.1, Math.min(1, open))
    x.save()
    x.translate(S / 2 + gaze.x * R * 0.4, S / 2 + gaze.y * R * 0.34)
    x.fillStyle = x.strokeStyle = mood === 'asking' ? '#ffd9e6' : '#fff'
    x.shadowColor = mood === 'asking' ? '#f5487f' : 'rgba(40,10,60,.55)'
    x.shadowBlur = R * 0.16
    x.lineCap = 'round'
    x.lineWidth = wide * 0.82
    for (const side of [-1, 1]) {
      const cx = side * R * 0.3 * (1 - Math.abs(gaze.x) * 0.12)
      x.beginPath()
      if (mood === 'done') {
        x.arc(cx, R * 0.1, R * 0.17, Math.PI * 1.12, Math.PI * 1.88)
        x.stroke()
      } else {
        x.ellipse(cx, 0, wide * (1 - side * gaze.x * 0.1) * 0.78, tall / 2, 0, 0, 7)
        x.fill()
      }
    }
    x.restore()
  }

  const draw = (dt: number) => {
    const calm = options.calm()
    const goal = LOOKS[mood]
    const speed = [mood === 'listening' || mood === 'talking' ? 14 : 6, 6, 3.2, 6]
    clock += dt
    for (let i = 0; i < 4; i++) {
      let to = goal[i] as number
      if (i === 0 && !calm) {
        const voice = Math.max(0, Math.sin(clock * 7) * 0.5 + Math.sin(clock * 17) * 0.3 + Math.sin(clock * 2.3) * 0.4)
        if (mood === 'listening') to = loud === null ? 0.2 + voice * 0.5 : 0.12 + loud * 0.75
        else if (mood === 'talking') to = 0.08 + voice * 0.32
      }
      now[i] = (now[i] as number) + (to - (now[i] as number)) * (1 - Math.exp(-dt * (speed[i] as number)))
    }
    // Calm: the light inside still turns, at the pace of something at rest, whatever it does.
    time += dt * (0.5 + (calm ? Math.min(now[1], 0.5) : now[1]))
    if (flare > 0) flare += dt / 1.1
    if (flare >= 1) flare = 0
    const S = canvas.width
    x.clearRect(0, 0, S, S)
    light(S)
    face(dt, S, calm)
  }

  // Between two pictures it sleeps, so the computer can too.
  const step = (ms: number) => {
    draw(Math.min(0.15, Math.max(0, ms - last) / 1000))
    last = ms
    timer = setTimeout(() => {
      frame = requestAnimationFrame(step)
    }, every - 10)
  }
  const halt = () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    frame = 0
  }

  return {
    mood(m) {
      if (m === 'done' && mood !== 'done' && !options.calm()) flare = 0.001
      if (m !== mood) aim = null
      mood = m
    },
    look(p) {
      aim = p
    },
    hear(level) {
      loud = level
    },
    draw,
    run(ms) {
      if (ms) every = ms
      if (frame) return
      last = performance.now()
      frame = requestAnimationFrame(step)
    },
    stop: halt,
    free() {
      halt()
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }
}

/** The mood that goes with what is happening. */
export function moodOf(state: { kind: string; done?: string[]; says?: string } | null | undefined): StarMood {
  switch (state?.kind) {
    case 'listening':
      return 'listening'
    case 'working':
      return state.done?.length ? 'working' : 'thinking'
    case 'asking':
      return state.says === 'now' ? 'listening' : 'asking'
    case 'paused':
      return 'asking'
    case 'done':
      return 'done'
    default:
      return 'ready'
  }
}
