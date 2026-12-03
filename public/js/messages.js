import { sb, subscribeSafe } from './supabase.js';
import { api } from './api.js';
import { state, emit } from './state.js';
import { $, esc, initials, setText, show, hide, debounce, toast, timeOf, dayLabel, formatBytes } from './ui.js';
import { startCall } from './calls.js';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const PAGE_SIZE = 40;

let dbChannel = null;
let typingChannel = null;
let typingReady = false;
let typingSentAt = 0;
const typingUsers = new Map();
const pending = new Set();

/* ------------------------------------------------------------------ helpers */
const me = () => state.user.id;
const memberOf = (uid) => state.detail?.members.find((m) => m.userId === uid)?.profile;
const nameOf = (uid) => (uid === me() ? 'You' : memberOf(uid)?.displayName || 'Unknown');
const previewOf = (m) => (m.deletedAt ? 'Message deleted' : m.content || `[${m.media?.name || m.kind}]`).slice(0, 80);

function upsert(msg) {
  const i = state.messages.findIndex((m) => m.id === msg.id);
  if (i >= 0) state.messages[i] = msg;
  else {
    state.messages.push(msg);
    state.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
}

/* ------------------------------------------------------------------ rendering */
function renderHeader() {
  const d = state.detail;
  const peer = d.isGroup ? null : d.members.find((m) => m.userId !== me())?.profile;
  const title = d.isGroup ? d.name : peer?.displayName || 'Conversation';
  setText('chatTitle', title);
  setText('chatSub', d.isGroup ? `${d.members.length} members` : peer ? `@${peer.username}` : '');
  setText('chatAvatar', initials(title));
}

function mediaHtml(m) {
  if (!m.media) return '';
  const { url, name, mimeType, size } = m.media;
  if (!url) return `<div class="attachment">📎 ${esc(name)} (unavailable)</div>`;
  if (m.kind === 'image') return `<img class="media" src="${esc(url)}" alt="${esc(name)}" loading="lazy">`;
  if (m.kind === 'video') return `<video class="media" controls preload="metadata" src="${esc(url)}"></video>`;
  if (m.kind === 'audio') return `<audio controls preload="metadata" src="${esc(url)}"></audio>`;
  return `<a class="attachment" href="${esc(url)}" target="_blank" rel="noopener noreferrer" download="${esc(name)}">📎 ${esc(name)} <small>${esc(formatBytes(size))}</small></a>`;
}

function bubbleHtml(m) {
  const mine = m.senderId === me();
  const deleted = Boolean(m.deletedAt);
  const others = (state.detail?.members || []).filter((x) => x.userId !== me());
  const read = mine && others.length > 0 && others.every((x) => m.readBy.includes(x.userId));
  const id = esc(m.id);

  const sender = !mine && state.detail?.isGroup ? `<div class="sender">${esc(nameOf(m.senderId))}</div>` : '';
  const reply = m.replyTo ? `<div class="reply-quote"><strong>${esc(nameOf(m.replyTo.senderId))}</strong><br>${esc(m.replyTo.preview ?? 'Message deleted')}</div>` : '';
  const text = deleted ? '🚫 This message was deleted' : m.content ? esc(m.content).replace(/\n/g, '<br>') : '';
  const reactions = m.reactions.length
    ? `<div class="reactions">${m.reactions.map((r) => `<button class="reaction${r.mine ? ' mine' : ''}" data-action="toggle-reaction" data-id="${id}" data-emoji="${esc(r.emoji)}">${esc(r.emoji)} ${r.count}</button>`).join('')}</div>`
    : '';
  const tools = deleted ? '' : `<div class="msg-tools">
      <button data-action="react" data-id="${id}" title="React" aria-label="React">☺</button>
      <button data-action="reply" data-id="${id}" title="Reply" aria-label="Reply">↩</button>
      ${mine && m.kind === 'text' ? `<button data-action="edit" data-id="${id}" title="Edit" aria-label="Edit">✎</button>` : ''}
      ${mine ? `<button data-action="delete" data-id="${id}" title="Delete" aria-label="Delete">🗑</button>` : ''}</div>`;

  return `<div class="bubble${mine ? ' mine' : ''}${deleted ? ' deleted' : ''}" data-msg="${id}">${tools}${sender}${reply}${mediaHtml(m)}${text ? `<div class="text">${text}</div>` : ''}${reactions}
    <div class="meta">${m.editedAt && !deleted ? '<span>edited</span>' : ''}<span>${esc(timeOf(m.createdAt))}</span>${mine && !deleted ? `<span class="tick${read ? ' read' : ''}">${read ? '✓✓' : '✓'}</span>` : ''}</div></div>`;
}

function render({ stickBottom = false, anchor = null } = {}) {
  const pane = $('messages');
  const nearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 150;
  let html = state.hasMore ? '<button class="load-older" data-action="older">Load older messages</button>' : '';
  let lastDay = '';
  for (const m of state.messages) {
    const day = new Date(m.createdAt).toDateString();
    if (day !== lastDay) { html += `<div class="day">${esc(dayLabel(m.createdAt))}</div>`; lastDay = day; }
    html += bubbleHtml(m);
  }
  pane.innerHTML = html || '<div class="day">No messages yet. Say hello 👋</div>';
  if (anchor) pane.scrollTop = pane.scrollHeight - anchor.height + anchor.top;
  else if (stickBottom || nearBottom) pane.scrollTop = pane.scrollHeight;
}

/* ------------------------------------------------------------------ open / close */
function teardown() {
  if (dbChannel) sb.removeChannel(dbChannel);
  if (typingChannel) sb.removeChannel(typingChannel);
  dbChannel = typingChannel = null;
  typingReady = false;
  typingUsers.forEach((t) => clearTimeout(t.timer));
  typingUsers.clear();
  pending.clear();
  setText('typing', '');
}

export async function openConversation(chatId) {
  if (state.activeId === chatId) return;
  teardown();
  Object.assign(state, { activeId: chatId, detail: null, messages: [], hasMore: false });
  setContext(null);
  $('messages').innerHTML = '';
  hide('welcome');
  show('chatPane');
  $('app').classList.add('chat-open');
  const summary = state.chats.find((c) => c.id === chatId);
  setText('chatTitle', summary?.name || '');
  setText('chatSub', '');
  setText('chatAvatar', initials(summary?.name));
  emit('conversation:changed');

  try {
    const [detail, page] = await Promise.all([api.get(`/chats/${chatId}`), api.get(`/chats/${chatId}/messages`, { limit: PAGE_SIZE })]);
    if (state.activeId !== chatId) return; // user switched chats while loading
    state.detail = detail;
    state.messages = page.messages;
    state.hasMore = page.hasMore;
    renderHeader();
    render({ stickBottom: true });
    subscribe(chatId);
    scheduleRead();
  } catch (e) {
    toast(e.message);
    closeConversation();
  }
}

export function closeConversation() {
  teardown();
  Object.assign(state, { activeId: null, detail: null, messages: [], hasMore: false });
  hide('chatPane');
  show('welcome');
  $('app').classList.remove('chat-open');
  emit('conversation:changed');
}

async function loadOlder() {
  const first = state.messages[0];
  if (!first || !state.activeId) return;
  const chatId = state.activeId;
  const pane = $('messages');
  const anchor = { height: pane.scrollHeight, top: pane.scrollTop };
  try {
    const page = await api.get(`/chats/${chatId}/messages`, { before: first.createdAt, limit: PAGE_SIZE });
    if (state.activeId !== chatId) return;
    page.messages.forEach(upsert);
    state.hasMore = page.hasMore;
    render({ anchor });
  } catch (e) { toast(e.message); }
}

/* ------------------------------------------------------------------ realtime */
const flushPending = debounce(async () => {
  const chatId = state.activeId;
  const ids = [...pending];
  pending.clear();
  if (!chatId || !ids.length) return;
  const results = await Promise.allSettled(ids.map((id) => api.get(`/messages/${id}`)));
  if (state.activeId !== chatId) return;
  let incoming = false;
  results.forEach((r) => {
    if (r.status !== 'fulfilled' || r.value?.chatId !== chatId) return;
    if (r.value.senderId !== me() && !state.messages.some((m) => m.id === r.value.id)) incoming = true;
    upsert(r.value);
  });
  render();
  if (incoming) scheduleRead();
  emit('chats:refresh');
}, 200);

const queueFetch = (id) => { pending.add(id); flushPending(); };

function subscribe(chatId) {
  dbChannel = subscribeSafe(sb.channel(`db:${chatId}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `chat_id=eq.${chatId}` },
      (p) => { if (!state.messages.some((m) => m.id === p.new.id)) queueFetch(p.new.id); })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `chat_id=eq.${chatId}` }, (p) => queueFetch(p.new.id))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions' }, (p) => {
      const id = p.new?.message_id || p.old?.message_id;
      if (state.messages.some((m) => m.id === id)) queueFetch(id);
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_reads' }, (p) => {
      const msg = state.messages.find((m) => m.id === p.new.message_id);
      if (msg && msg.senderId === me() && p.new.user_id !== me()) queueFetch(msg.id);
    }), `db:${chatId}`);

  // Typing indicators ride on a *private* broadcast channel (members only, see schema.sql policies).
  typingChannel = subscribeSafe(sb.channel(`chat:${chatId}`, { config: { private: true } })
    .on('broadcast', { event: 'typing' }, ({ payload }) => onTyping(payload)), 'typing', (status) => { typingReady = status === 'SUBSCRIBED'; });
}

function onTyping({ uid, name } = {}) {
  if (!uid || uid === me()) return;
  clearTimeout(typingUsers.get(uid)?.timer);
  typingUsers.set(uid, { name, timer: setTimeout(() => { typingUsers.delete(uid); renderTyping(); }, 3000) });
  renderTyping();
}

function renderTyping() {
  const names = [...typingUsers.values()].map((t) => t.name);
  setText('typing', !names.length ? '' : names.length === 1 ? `${names[0]} is typing…` : `${names.join(', ')} are typing…`);
}

const scheduleRead = debounce(async () => {
  const chatId = state.activeId;
  if (!chatId || document.visibilityState !== 'visible') return;
  if (!state.messages.some((m) => m.senderId !== me() && !m.readBy.includes(me()))) return;
  try { await api.post(`/chats/${chatId}/read`); emit('chats:refresh'); } catch { /* non-critical */ }
}, 500);

/* ------------------------------------------------------------------ composer */
function setContext(ctx) {
  state.context = ctx;
  if (!ctx) { hide('composerContext'); return; }
  setText('contextText', ctx.type === 'reply' ? `Replying to ${nameOf(ctx.message.senderId)}: ${previewOf(ctx.message)}` : 'Editing message');
  show('composerContext');
  if (ctx.type === 'edit') $('message').value = ctx.message.content;
  $('message').focus();
}

async function submitMessage(e) {
  e.preventDefault();
  const input = $('message');
  const text = input.value.trim();
  const chatId = state.activeId;
  const ctx = state.context;
  if (!text || !chatId) return;

  input.value = '';
  setContext(null);
  try {
    const msg = ctx?.type === 'edit'
      ? await api.patch(`/messages/${ctx.message.id}`, { content: text })
      : await api.post(`/chats/${chatId}/messages`, { content: text, replyTo: ctx?.type === 'reply' ? ctx.message.id : undefined });
    if (state.activeId === chatId) { upsert(msg); render({ stickBottom: true }); }
    emit('chats:refresh');
  } catch (err) {
    toast(err.message);
    if (ctx) setContext(ctx);
    input.value = text;
  }
}

async function onFileChosen() {
  const input = $('file');
  const file = input.files[0];
  input.value = '';
  const chatId = state.activeId;
  if (!file || !chatId) return;
  if (file.size > state.config.maxUploadBytes) { toast(`Maximum upload size is ${formatBytes(state.config.maxUploadBytes)}`); return; }

  const caption = $('message').value.trim();
  toast('Uploading…');
  try {
    const mimeType = file.type || 'application/octet-stream';
    const up = await api.post(`/chats/${chatId}/uploads`, { filename: file.name, mimeType, size: file.size });
    const { error } = await sb.storage.from(up.bucket).uploadToSignedUrl(up.path, up.token, file, { contentType: mimeType });
    if (error) throw error;
    const msg = await api.post(`/chats/${chatId}/messages`, { content: caption, media: { path: up.path, name: file.name, mimeType, size: file.size } });
    $('message').value = '';
    if (state.activeId === chatId) { upsert(msg); render({ stickBottom: true }); }
    emit('chats:refresh');
  } catch (err) {
    toast(err.status === 400 ? 'That file type is not supported or the file is invalid.' : err.message);
  }
}

/* ------------------------------------------------------------------ message actions */
async function react(id, emoji) {
  try { upsert(await api.put(`/messages/${id}/reactions`, { emoji })); render(); } catch (e) { toast(e.message); }
}

async function removeMessage(id) {
  if (!confirm('Delete this message for everyone?')) return;
  try {
    await api.del(`/messages/${id}`);
    const m = state.messages.find((x) => x.id === id);
    if (m) Object.assign(m, { deletedAt: new Date().toISOString(), content: '', media: null });
    render();
    emit('chats:refresh');
  } catch (e) { toast(e.message); }
}

function openPicker(button, id) {
  const picker = $('reactionPicker');
  picker.innerHTML = QUICK_REACTIONS.map((e) => `<button data-emoji="${e}" data-id="${esc(id)}">${e}</button>`).join('');
  show('reactionPicker');
  const r = button.getBoundingClientRect();
  picker.style.top = `${Math.max(8, r.top - 52)}px`;
  picker.style.left = `${Math.min(window.innerWidth - 270, Math.max(8, r.left - 110))}px`;
}

function onMessagesClick(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const m = state.messages.find((x) => x.id === id);
  switch (btn.dataset.action) {
    case 'older': loadOlder(); break;
    case 'react': e.stopPropagation(); openPicker(btn, id); break;
    case 'toggle-reaction': react(id, btn.dataset.emoji); break;
    case 'reply': if (m) setContext({ type: 'reply', message: m }); break;
    case 'edit': if (m) setContext({ type: 'edit', message: m }); break;
    case 'delete': removeMessage(id); break;
    default:
  }
}

function openInfo() {
  const d = state.detail;
  if (!d) return;
  setText('infoTitle', d.isGroup ? `${d.name} · ${d.members.length} members` : 'Contact info');
  $('infoMembers').innerHTML = d.members.map((m) => `<div class="info-member"><div class="avatar">${esc(initials(m.profile?.displayName))}</div>
    <div class="chat-info"><strong>${esc(m.profile?.displayName)}${m.userId === me() ? ' (you)' : ''}</strong>
    <small>@${esc(m.profile?.username)} · ${esc(m.role)}${m.profile?.about ? ` · ${esc(m.profile.about)}` : ''}</small></div></div>`).join('');
  $('leaveGroup').classList.toggle('hidden', !d.isGroup);
  show('infoModal');
}

async function leaveGroup() {
  if (!state.detail?.isGroup || !confirm('Leave this group?')) return;
  try {
    await api.post(`/chats/${state.activeId}/leave`);
    hide('infoModal');
    closeConversation();
    emit('chats:refresh');
  } catch (e) { toast(e.message); }
}

function callPeer(video) {
  const d = state.detail;
  if (!d || d.isGroup) { toast('Calls currently support direct chats only.'); return; }
  const peer = d.members.find((m) => m.userId !== me());
  if (peer) startCall({ chatId: d.id, peerId: peer.userId, peerName: peer.profile?.displayName || 'contact', video });
}

let listenersBound = false;
export function initConversation() {
  $('composer').onsubmit = submitMessage;
  $('file').onchange = onFileChosen;
  $('messages').onclick = onMessagesClick;
  $('backBtn').onclick = closeConversation;
  $('infoBtn').onclick = openInfo;
  $('leaveGroup').onclick = leaveGroup;
  $('callBtn').onclick = () => callPeer(false);
  $('videoBtn').onclick = () => callPeer(true);
  $('contextCancel').onclick = () => { if (state.context?.type === 'edit') $('message').value = ''; setContext(null); };

  $('message').oninput = () => {
    if (!typingReady || !typingChannel || Date.now() - typingSentAt < 2000) return;
    typingSentAt = Date.now();
    typingChannel.send({ type: 'broadcast', event: 'typing', payload: { uid: me(), name: state.profile.displayName } });
  };

  if (listenersBound) return;
  listenersBound = true;

  $('reactionPicker').onclick = (e) => {
    const b = e.target.closest('[data-emoji]');
    if (b) { hide('reactionPicker'); react(b.dataset.id, b.dataset.emoji); }
  };
  document.addEventListener('click', (e) => { if (!e.target.closest('#reactionPicker')) hide('reactionPicker'); });
  document.addEventListener('visibilitychange', scheduleRead);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { hide('reactionPicker'); if (state.context) setContext(null); } });
}
