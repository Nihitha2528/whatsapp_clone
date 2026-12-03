import { sb, subscribeSafe } from './supabase.js';
import { api } from './api.js';
import { state, on } from './state.js';
import { $, esc, initials, setText, show, hide, debounce, toast, timeOf } from './ui.js';
import { openConversation } from './messages.js';

const selectedMembers = new Map();

export async function initChats() {
  $('chatList').onclick = (e) => {
    const item = e.target.closest('[data-chat]');
    if (item) openConversation(item.dataset.chat);
  };
  $('userResults').onclick = onUserClick;
  $('search').oninput = debounce(() => searchUsers(false), 250);
  $('newChat').onclick = () => searchUsers(true);
  $('newGroup').onclick = () => { selectedMembers.clear(); setText('groupError', ''); $('groupName').value = ''; renderSelected(); show('groupModal'); searchUsers(true); };
  $('createGroup').onclick = createGroup;

  const refresh = debounce(loadChats, 300);
  on('chats:refresh', refresh);
  on('conversation:changed', renderChats);

  // Any message/membership change visible to me (RLS applies to realtime too) refreshes the sidebar.
  subscribeSafe(sb.channel('inbox-db')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, refresh)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, refresh)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_members', filter: `user_id=eq.${state.user.id}` }, refresh), 'inbox-db');

  await loadChats();
}

export async function loadChats() {
  try {
    state.chats = await api.get('/chats');
    renderChats();
  } catch (e) { toast(e.message); }
}

function renderChats() {
  const box = $('chatList');
  if (!state.chats.length) { box.innerHTML = '<div class="me">No conversations yet. Search for someone to start chatting.</div>'; return; }
  const sorted = [...state.chats].sort((a, b) => (b.lastMessage?.createdAt || b.createdAt).localeCompare(a.lastMessage?.createdAt || a.createdAt));
  box.innerHTML = sorted.map((c) => {
    const unread = c.id !== state.activeId && c.unread ? `<span class="badge">${c.unread > 99 ? '99+' : c.unread}</span>` : '';
    const preview = c.lastMessage ? (c.lastMessage.senderId === state.user.id ? 'You: ' : '') + (c.lastMessage.preview || '') : 'No messages yet';
    return `<div class="chat-item${c.id === state.activeId ? ' selected' : ''}" data-chat="${esc(c.id)}">
      <div class="avatar">${esc(initials(c.name))}</div>
      <div class="chat-info"><strong>${esc(c.name)}</strong><small>${esc(preview)}</small></div>
      <div class="chat-info end">${c.lastMessage ? `<small>${esc(timeOf(c.lastMessage.createdAt))}</small>` : ''}${unread}</div></div>`;
  }).join('');
}

let lastResults = [];
async function searchUsers(force) {
  const q = $('search').value.trim();
  const box = $('userResults');
  if (!force && !q) { box.innerHTML = ''; lastResults = []; return; }
  try {
    lastResults = await api.get('/users', { q, limit: 30 });
    renderUsers();
  } catch (e) { toast(e.message); }
}

function renderUsers() {
  const groupOpen = !$('groupModal').classList.contains('hidden');
  $('userResults').innerHTML = lastResults.length
    ? lastResults.map((p) => `<div class="user-item" data-user="${esc(p.id)}">
        <div class="avatar">${esc(initials(p.displayName))}</div>
        <div class="chat-info"><strong>${esc(p.displayName)}</strong><small>@${esc(p.username)}</small></div>
        ${groupOpen ? `<span>${selectedMembers.has(p.id) ? '✓' : '＋'}</span>` : ''}</div>`).join('')
    : '<div class="me">No people found.</div>';
}

async function onUserClick(e) {
  const row = e.target.closest('[data-user]');
  if (!row) return;
  const person = lastResults.find((p) => p.id === row.dataset.user);
  if (!person) return;
  if (!$('groupModal').classList.contains('hidden')) {
    selectedMembers.has(person.id) ? selectedMembers.delete(person.id) : selectedMembers.set(person.id, person);
    renderSelected();
    renderUsers();
    return;
  }
  try {
    const chat = await api.post('/chats/direct', { userId: person.id });
    $('userResults').innerHTML = '';
    $('search').value = '';
    await loadChats();
    openConversation(chat.id);
  } catch (err) { toast(err.message); }
}

function renderSelected() {
  $('selectedMembers').innerHTML = [...selectedMembers.values()].map((p) => `<span class="reaction">${esc(p.displayName)}</span>`).join('');
}

async function createGroup() {
  const name = $('groupName').value.trim();
  if (!name || !selectedMembers.size) { setText('groupError', 'Enter a group name and select at least one member.'); return; }
  $('createGroup').disabled = true;
  try {
    const chat = await api.post('/chats/group', { name, memberIds: [...selectedMembers.keys()] });
    hide('groupModal');
    $('userResults').innerHTML = '';
    $('search').value = '';
    await loadChats();
    openConversation(chat.id);
  } catch (e) { setText('groupError', e.message); } finally { $('createGroup').disabled = false; }
}

