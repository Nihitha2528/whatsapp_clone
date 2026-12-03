// Peer-to-peer voice/video calls (WebRTC). Signalling uses private Supabase Broadcast channels:
//   inbox:<userId>  -> ring / cancel / decline        call:<chatId> -> SDP offer/answer + ICE candidates
// Access to both is enforced by Realtime Authorization policies in supabase/schema.sql.
import { sb, subscribeSafe } from './supabase.js';
import { state } from './state.js';
import { $, setText, show, hide, toast } from './ui.js';

const RING_TIMEOUT_MS = 30_000;
let inbox = null;
let incoming = null; // pending invite we are asked to answer
let call = null;     // active call session

const channelReady = (ch) => new Promise((resolve, reject) => {
  ch.subscribe((status) => {
    if (status === 'SUBSCRIBED') resolve();
    else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new Error('Could not reach the other person'));
  });
});

async function sendInbox(userId, event, payload) {
  const ch = sb.channel(`inbox:${userId}`, { config: { private: true } });
  try {
    await channelReady(ch);
    await ch.send({ type: 'broadcast', event, payload });
  } finally { sb.removeChannel(ch); }
}

const signal = (payload) => call?.channel.send({ type: 'broadcast', event: 'signal', payload: { from: state.user.id, ...payload } });

export function initCalls() {
  inbox = subscribeSafe(sb.channel(`inbox:${state.user.id}`, { config: { private: true } })
    .on('broadcast', { event: 'invite' }, ({ payload }) => onInvite(payload))
    .on('broadcast', { event: 'cancel' }, ({ payload }) => onCancel(payload))
    .on('broadcast', { event: 'decline' }, ({ payload }) => onDecline(payload)), 'call-inbox');

  $('callAccept').onclick = acceptCall;
  $('callDecline').onclick = declineCall;
  $('hangup').onclick = () => hangup(true);
}

/* ------------------------------------------------------------- caller */
export async function startCall({ chatId, peerId, peerName, video }) {
  if (call || incoming) { toast('You are already in a call.'); return; }
  call = { id: crypto.randomUUID(), chatId, peerId, video, role: 'caller', queue: [], remoteSet: false };
  try {
    await acquireMedia();
    await joinCallChannel();
    setText('callStatus', `Calling ${peerName}…`);
    show('callBar');
    await sendInbox(peerId, 'invite', { callId: call.id, chatId, from: state.user.id, fromName: state.profile.displayName, video });
    call.timer = setTimeout(() => { toast('No answer'); hangup(true); }, RING_TIMEOUT_MS);
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Microphone/camera permission denied.' : `Call failed: ${e.message}`);
    cleanup();
  }
}

/* ------------------------------------------------------------- callee */
function onInvite(p) {
  if (!p?.callId || p.from === state.user.id) return;
  if (call || incoming) { sendInbox(p.from, 'decline', { callId: p.callId, reason: 'busy' }).catch(() => {}); return; }
  incoming = { ...p, timer: setTimeout(() => dismissIncoming(), RING_TIMEOUT_MS) };
  setText('callTitle', p.video ? 'Incoming video call' : 'Incoming voice call');
  setText('callText', `${p.fromName || 'Someone'} is calling you`);
  show('callModal');
}

function dismissIncoming() {
  if (incoming) clearTimeout(incoming.timer);
  incoming = null;
  hide('callModal');
}

function onCancel(p) {
  if (incoming?.callId !== p?.callId) return;
  dismissIncoming();
  toast('Missed call');
}

function onDecline(p) {
  if (call?.id !== p?.callId) return;
  toast(p.reason === 'busy' ? 'User is busy' : 'Call declined');
  cleanup();
}

async function declineCall() {
  const inv = incoming;
  dismissIncoming();
  if (inv) sendInbox(inv.from, 'decline', { callId: inv.callId }).catch(() => {});
}

async function acceptCall() {
  const inv = incoming;
  if (!inv) return;
  dismissIncoming();
  call = { id: inv.callId, chatId: inv.chatId, peerId: inv.from, video: inv.video, role: 'callee', queue: [], remoteSet: false };
  try {
    await acquireMedia();
    await joinCallChannel();
    setText('callStatus', 'Connecting…');
    show('callBar');
    await signal({ type: 'ready' });
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Microphone/camera permission denied.' : `Call failed: ${e.message}`);
    cleanup();
  }
}

/* ------------------------------------------------------------- shared */
async function acquireMedia() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Calls need HTTPS (or localhost) and a supported browser');
  call.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: call.video });
  if (call.video) addVideo('localVideo', call.stream, true);
}

async function joinCallChannel() {
  call.channel = sb.channel(`call:${call.chatId}`, { config: { private: true, broadcast: { self: false } } })
    .on('broadcast', { event: 'signal' }, ({ payload }) => onSignal(payload).catch((e) => toast(`Call error: ${e.message}`)));
  await channelReady(call.channel);
}

function createPeer() {
  const pc = new RTCPeerConnection({ iceServers: state.config.iceServers });
  call.stream.getTracks().forEach((t) => pc.addTrack(t, call.stream));
  pc.onicecandidate = (e) => { if (e.candidate) signal({ type: 'candidate', data: e.candidate }); };
  pc.ontrack = (e) => addVideo('remoteVideo', e.streams[0], false, !call.video);
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { clearTimeout(call?.timer); setText('callStatus', 'In call'); }
    if (pc.connectionState === 'failed') { toast('Connection failed. A TURN server may be required.'); hangup(true); }
  };
  call.pc = pc;
  return pc;
}

async function onSignal(p) {
  if (!call || p.from === state.user.id || p.from !== call.peerId) return;
  switch (p.type) {
    case 'ready': { // caller: callee is on the channel, start negotiating
      if (call.role !== 'caller' || call.pc) return;
      clearTimeout(call.timer);
      setText('callStatus', 'Connecting…');
      const pc = createPeer();
      await pc.setLocalDescription(await pc.createOffer());
      await signal({ type: 'offer', data: pc.localDescription });
      break;
    }
    case 'offer': {
      const pc = call.pc || createPeer();
      await pc.setRemoteDescription(p.data);
      await flushCandidates();
      await pc.setLocalDescription(await pc.createAnswer());
      await signal({ type: 'answer', data: pc.localDescription });
      break;
    }
    case 'answer':
      await call.pc?.setRemoteDescription(p.data);
      await flushCandidates();
      break;
    case 'candidate':
      if (call.remoteSet) await call.pc.addIceCandidate(p.data).catch(() => {});
      else call.queue.push(p.data);
      break;
    case 'hangup':
      toast('Call ended');
      cleanup();
      break;
    default:
  }
}

async function flushCandidates() {
  call.remoteSet = true;
  for (const c of call.queue.splice(0)) await call.pc.addIceCandidate(c).catch(() => {});
}

function addVideo(id, stream, muted, hidden = false) {
  let el = document.getElementById(id);
  if (!el) { el = document.createElement('video'); el.id = id; el.autoplay = true; el.playsInline = true; document.body.append(el); }
  el.className = `call-video${id === 'localVideo' ? ' local' : ''}${hidden ? ' hidden' : ''}`;
  el.muted = muted;
  el.srcObject = stream;
}

export async function hangup(notify) {
  if (!call) return;
  const { role, peerId, id, pc } = call;
  if (notify) {
    await Promise.resolve(signal({ type: 'hangup' })).catch(() => {});
    if (role === 'caller' && !pc?.connectionState?.match(/connected|connecting/)) await sendInbox(peerId, 'cancel', { callId: id }).catch(() => {});
  }
  cleanup();
}

function cleanup() {
  if (!call) return;
  clearTimeout(call.timer);
  call.pc?.close();
  call.stream?.getTracks().forEach((t) => t.stop());
  if (call.channel) sb.removeChannel(call.channel);
  ['localVideo', 'remoteVideo'].forEach((id) => document.getElementById(id)?.remove());
  hide('callBar');
  call = null;
}
