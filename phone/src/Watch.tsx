import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as Touch, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Eye, Maximize2, Minimize2, Square } from 'lucide-react'
import type { IceServer, PhoneLinkAnswer, PhoneLinkInfo, PhoneLinkOffer } from '@shared/phone'
import { ADDRESS, gathered, outsideAddress, type PeerLike } from '@shared/direct'
import { PictureLine, newTries } from '@shared/picture'
import { TAP_SLOP, WHOLE, ZOOM_DOUBLE_TAP, distance, isDoubleTap, middle, onTurned, panView, pinchZoom, zoomView, type Point, type View } from '@shared/pinch'
import { PUBLIC_ICE } from '@shared/signal'
import { useApp } from './store'
import { buzz } from './ui'

const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/*
 * The computer's screen, live, while the assistant uses it (docs/PHONE_PLAN.md 7.3) or this phone is its remote. The phone makes a WebRTC offer that only
 * wants video, the computer answers with its screen (when this phone was allowed to watch, in Celeste's Settings on the
 * computer), and the video plays here. Nothing can be tapped through it: watching only. It ends with the sheet, with Stop on
 * the computer, or when the assistant is done.
 */

type State = { phase: 'asking' } | { phase: 'connecting' } | { phase: 'live' } | { phase: 'failed'; message: string }

/** The video in one place. The same stream can be in two of them. `onShape`: its width over its height, each time that changes. */
function Picture({ stream, onShape, style }: { stream: MediaStream | null; onShape: (shape: number) => void; style?: CSSProperties }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const v = video.current
    if (!v) return
    // The line begins with an empty square of 64 by 64. With its shape, all that lies on the large picture would stand upright for a moment.
    const tell = () => v.videoWidth > 64 && onShape(v.videoWidth / v.videoHeight)
    v.addEventListener('loadedmetadata', tell)
    v.addEventListener('resize', tell)
    v.srcObject = stream
    if (stream) void v.play().catch(() => undefined)
    return () => {
      v.removeEventListener('loadedmetadata', tell)
      v.removeEventListener('resize', tell)
      v.srcObject = null
    }
  }, [stream, onShape])
  // A blank poster stops the webview drawing its own big grey play symbol while there is no picture yet.
  return <video ref={video} className={`watchvid${stream ? ' on' : ''}`} style={style} poster={BLANK} muted playsInline autoPlay controls={false} disablePictureInPicture />
}

/** What lies over the picture while it fills the phone. A tap puts it away and brings it back; with `keep` it stays. */
export interface OverScreen {
  top?: ReactNode
  bottom?: ReactNode
  keep?: boolean
}

/**
 * The picture over the phone's whole screen. A wide one is turned on a phone that is held upright, so it is as large as it can be. Two fingers zoom,
 * one finger moves it, a double tap zooms in and out: only the picture, nothing is pressed on the computer.
 */
function WholeScreen({ stream, shape, onShape, over, onClose }: { stream: MediaStream; shape: number; onShape: (shape: number) => void; over: OverScreen; onClose: () => void }) {
  const [upright, setUpright] = useState(() => matchMedia('(orientation:portrait)').matches)
  const [view, setView] = useState<View>(WHOLE)
  const [bare, setBare] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const fingers = useRef(new Map<number, Point>())
  const pinch = useRef<{ from: number; at: Point; view: View } | null>(null)
  const moved = useRef(0)
  const lastTap = useRef<{ at: number; point: Point } | null>(null)
  const tapped = useRef<ReturnType<typeof setTimeout>>(undefined)
  const turn = upright && shape > 1

  useEffect(() => {
    const held = matchMedia('(orientation:portrait)')
    const look = () => setUpright(held.matches)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    held.addEventListener('change', look)
    window.addEventListener('keydown', onKey)
    return () => {
      held.removeEventListener('change', look)
      window.removeEventListener('keydown', onKey)
      clearTimeout(tapped.current)
    }
  }, [onClose])
  useEffect(() => setView(WHOLE), [turn])

  // Its size and the fingers are counted as the picture lies, turned or not.
  const size = () => ({ width: stage.current?.offsetWidth ?? 1, height: stage.current?.offsetHeight ?? 1 })
  const place = (e: Touch) => (turn ? onTurned({ x: e.clientX, y: e.clientY }, window.innerWidth) : { x: e.clientX, y: e.clientY })
  const two = () => [...fingers.current.values()] as [Point, Point]

  const down = (e: Touch<HTMLDivElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* a pointer that is already gone: nothing to hold */
    }
    fingers.current.set(e.pointerId, place(e))
    if (fingers.current.size === 1) moved.current = 0
    if (fingers.current.size === 2) pinch.current = { from: distance(...two()), at: middle(...two()), view }
  }
  const move = (e: Touch<HTMLDivElement>) => {
    const before = fingers.current.get(e.pointerId)
    if (!before) return
    const now = place(e)
    fingers.current.set(e.pointerId, now)
    const p = pinch.current
    if (p && fingers.current.size === 2) {
      moved.current = TAP_SLOP + 1
      setView(zoomView(p.view, pinchZoom(p.view.z, p.from, distance(...two())), p.at, middle(...two()), size()))
    } else if (fingers.current.size === 1) {
      moved.current += distance(before, now)
      setView((v) => panView(v, { x: now.x - before.x, y: now.y - before.y }, size()))
    }
  }
  const up = (e: Touch<HTMLDivElement>) => {
    if (!fingers.current.delete(e.pointerId)) return
    pinch.current = null
    if (fingers.current.size || e.type !== 'pointerup' || moved.current >= TAP_SLOP) return
    const tap = { at: performance.now(), point: place(e) }
    clearTimeout(tapped.current)
    if (isDoubleTap(lastTap.current, tap)) {
      lastTap.current = null
      setView((v) => (v.z > 1.05 ? WHOLE : zoomView(v, ZOOM_DOUBLE_TAP, tap.point, tap.point, size())))
      return
    }
    lastTap.current = tap
    tapped.current = setTimeout(() => setBare((b) => !b), 330)
  }

  return createPortal(
    <div className="live-whole" role="dialog" aria-modal="true" aria-label="The computer’s screen">
      <div ref={stage} className={`live-stage${turn ? ' turned' : ''}`}>
        <div className="live-touch" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <Picture stream={stream} onShape={onShape} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }} />
        </div>
        {(!bare || over.keep) && (
          <div className="live-over">
            <div className="live-top">
              {over.top}
              <button className="iconbtn" aria-label="Leave the whole screen" onClick={onClose}>
                <Minimize2 size={20} />
              </button>
            </div>
            {over.bottom && <div className="live-bottom">{over.bottom}</div>}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

/** Away from the Wi-Fi of the computer some networks let nothing straight through. All else goes through the relay, so only the picture is missing. */
const noWay = (route: string | null | undefined) =>
  route === 'wifi' ? 'The picture could not get through.' : 'This phone and the computer cannot reach each other directly here, so there is no picture. Everything else works. With both on the same Wi-Fi, or the computer on this phone’s hotspot, it comes.'

const closeWhole = () => useApp.setState({ screenBig: false })

/** The picture itself. A tap shows it on the phone's whole screen, with `over` on it. `onLive`: whether there is one now. */
export function LiveScreen({ onLive, over = {} }: { onLive?: (on: boolean) => void; over?: OverScreen }) {
  const link = useApp((s) => s.link)
  const big = useApp((s) => s.screenBig)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [shape, setShape] = useState(16 / 10)
  const [state, setState] = useState<State>({ phase: 'asking' })
  const [round, setRound] = useState(0)
  const tries = useRef(newTries())
  const live = state.phase === 'live'
  useEffect(() => closeWhole, [])
  useEffect(() => {
    onLive?.(live)
    return () => onLive?.(false)
  }, [live, onLive])

  useEffect(() => {
    setState({ phase: 'asking' })
    if (!link) return setState({ phase: 'failed', message: 'Not connected to the computer.' })
    let live = true
    let pc: RTCPeerConnection | null = null
    const line = new PictureLine(tries.current, {
      live: () => setState({ phase: 'live' }),
      again: () => setRound((r) => r + 1),
      gone: (why) => setState({ phase: 'failed', message: why === 'lost' ? 'The picture was lost.' : noWay(link.route) })
    })
    void (async () => {
      try {
        const info = await link.call<PhoneLinkInfo>('phone.linkInfo').catch(() => ({ servers: null }) as PhoneLinkInfo)
        const servers: IceServer[] = info.servers && info.servers.length ? info.servers : PUBLIC_ICE
        pc = new RTCPeerConnection({ iceServers: servers })
        pc.addTransceiver('video', { direction: 'recvonly' })
        pc.ontrack = (e) => {
          if (!live) return
          setStream(e.streams[0] ?? new MediaStream([e.track]))
        }
        pc.onconnectionstatechange = () => pc && line.change(pc.connectionState)
        await pc.setLocalDescription(await pc.createOffer())
        await gathered(pc as unknown as PeerLike, ADDRESS.mostMs, outsideAddress(servers))
        const sdp = pc.localDescription?.sdp
        if (!sdp || !live) return
        const answer = await link.call<PhoneLinkAnswer>('phone.watch', { sdp } satisfies PhoneLinkOffer)
        if (!live) return
        setState({ phase: 'connecting' })
        await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
        line.begin()
      } catch (err) {
        if (live) setState({ phase: 'failed', message: err instanceof Error ? err.message : 'The screen could not be shown.' })
      }
    })()
    return () => {
      live = false
      line.stop()
      setStream(null)
      pc?.close()
      void link.call('phone.watchStop').catch(() => undefined)
    }
  }, [link, round])

  return (
    <div className="watchbox" style={{ aspectRatio: shape }}>
      <Picture stream={live ? stream : null} onShape={setShape} />
      {live && (
        <button
          className="watchopen"
          aria-label="Show it on the whole screen"
          onClick={() => {
            buzz(6)
            useApp.setState({ screenBig: true })
          }}
        >
          <span>
            <Maximize2 size={16} />
          </span>
        </button>
      )}
      {live && big && stream && <WholeScreen stream={stream} shape={shape} onShape={setShape} over={over} onClose={closeWhole} />}
      {state.phase === 'failed' ? (
        <div className="watchnote">
          {state.message}
          <button className="btn text sm" onClick={() => ((tries.current = newTries()), setRound((r) => r + 1))}>
            Try again
          </button>
        </div>
      ) : (
        !live && (
          <div className="watchload" role="status" aria-label="Loading the computer’s screen">
            <span className="orbit" />
          </div>
        )
      )}
    </div>
  )
}

export function WatchScreen({ onClose }: { onClose: () => void }) {
  const [leaving, setLeaving] = useState(false)
  const close = () => {
    setLeaving(true)
    setTimeout(onClose, 200)
  }

  return createPortal(
    <div className={`card-layer${leaving ? ' out' : ''}`}>
      <div className="scrim" onClick={close} />
      <div className="sheet tall watchsheet" role="dialog" aria-label="The computer’s screen">
        <div className="handle" />
        <div className="overline" style={{ fontSize: 10 }}>
          Live view
        </div>
        <h1 className="h-l" style={{ fontSize: 20, margin: '2px 0 12px' }}>
          The computer’s screen
        </h1>
        <LiveScreen />
        <p className="small faint watchnote2" style={{ margin: '10px 2px 0' }}>
          <Eye size={12} style={{ verticalAlign: '-1px' }} /> Watching only. It ends when Celeste stops using the computer, or when you close this.
        </p>
        <button className="btn primary block" style={{ marginTop: 14 }} onClick={close}>
          <Square size={14} /> Stop watching
        </button>
      </div>
    </div>,
    document.querySelector('.app') ?? document.body
  )
}
