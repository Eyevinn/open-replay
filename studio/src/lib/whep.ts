// How long a component waits before it opens a viewer. React (StrictMode, in dev) mounts, unmounts and mounts
// again at once, which would open a viewer and drop it a moment later. Strom's WHEP server (gst-plugin-webrtc
// 0.15.4) can panic on a session torn down while its SDP answer is being set up, and the panic aborts Strom, so
// a viewer that is dropped before it was ever needed is not opened at all.
export const WHEP_CONNECT_DELAY_MS = 400

// A connection that is only `disconnected` may come back by itself (a flaky network); one that stays so this long is given up.
export const WHEP_DISCONNECT_GRACE_MS = 5000

// Minimal WHEP client: POST an SDP offer, apply the SDP answer. Not yet tested against Strom.
// The caller decides what to do with the stream, so a connection that has been cancelled (React
// StrictMode mounts effects twice in dev) can never put its dying stream on the video element.
//
// `onLost` is called once when a connection that was set up is lost: the browser says it failed, or it stayed disconnected for
// WHEP_DISCONNECT_GRACE_MS. It is not called for a connection that was closed on purpose, or for one that never got set up (that throws).
//
// With `audioTracks` N above 0 (#272) N audio tracks are asked for, and `onStream` is called once, after the answer, with a stream of all the
// received tracks and the audio tracks in the order they were asked for (track k of the output at index k).
export async function connectWhep(url: string, onStream: (stream: MediaStream, audio?: MediaStreamTrack[]) => void, onLost?: () => void, audioTracks = 0): Promise<() => void> {
  // A Strom behind NAT, such as the deployed one, is reached only through the TURN server it lists for browsers.
  const base = url.split('/whep/')[0] ?? ''
  const pc = new RTCPeerConnection(await iceConfig(base))
  let closed = false
  let lost: ReturnType<typeof setTimeout> | undefined
  const giveUp = () => {
    clearTimeout(lost)
    if (closed) return
    closed = true
    onLost?.()
  }
  pc.onconnectionstatechange = () => {
    if (closed) return
    if (pc.connectionState === 'failed') giveUp()
    else if (pc.connectionState === 'disconnected') {
      clearTimeout(lost)
      lost = setTimeout(giveUp, WHEP_DISCONNECT_GRACE_MS)
    } else clearTimeout(lost)
  }
  const video = pc.addTransceiver('video', { direction: 'recvonly' })
  const audio = Array.from({ length: Math.max(1, audioTracks) }, () => pc.addTransceiver('audio', { direction: 'recvonly' }))
  if (audioTracks === 0) {
    pc.ontrack = (e) => {
      if (e.streams[0]) onStream(e.streams[0])
    }
  }
  const offer = await pc.createOffer()
  await pc.setLocalDescription(offer)
  await new Promise<void>((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve()
    const done = () => {
      if (pc.iceGatheringState === 'complete') {
        pc.removeEventListener('icegatheringstatechange', done)
        resolve()
      }
    }
    pc.addEventListener('icegatheringstatechange', done)
    setTimeout(resolve, 2000)
  })
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/sdp' },
    body: pc.localDescription?.sdp ?? '',
  })
  if (!res.ok) {
    closed = true
    pc.close()
    throw new Error(`WHEP ${res.status}`)
  }
  // Strom names the session from its own root, which is not where this page reaches it when Strom is proxied.
  const header = res.headers.get('Location')
  const location = header && header.startsWith('/') && !header.startsWith(new URL(base, window.location.href).pathname + '/') ? `${base}${header}` : header
  await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() })
  if (audioTracks > 0) {
    const tracks = audio.map((t) => t.receiver.track)
    onStream(new MediaStream([video.receiver.track, ...tracks]), tracks)
  }
  return () => {
    closed = true
    clearTimeout(lost)
    pc.close()
    if (location) void fetch(new URL(location, url), { method: 'DELETE' }).catch(() => {})
  }
}

/** The ICE servers Strom lists for browsers. A Strom that lists none, or cannot be asked, is used with the defaults. */
async function iceConfig(base: string): Promise<RTCConfiguration> {
  try {
    const res = await fetch(`${base}/api/ice-servers`)
    if (!res.ok) return {}
    const body = (await res.json()) as { ice_servers?: RTCIceServer[]; ice_transport_policy?: RTCIceTransportPolicy }
    return { iceServers: body.ice_servers ?? [], iceTransportPolicy: body.ice_transport_policy ?? 'all' }
  } catch {
    return {}
  }
}
