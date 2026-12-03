'use strict';
const { unwrap, notFound, badRequest } = require('../lib/errors');
const { toProfile } = require('./profileService');

function toChatSummary(r) {
  const peer = r.peer_id ? { id: r.peer_id, username: r.peer_username, displayName: r.peer_display_name, avatarUrl: r.peer_avatar_url } : null;
  return {
    id: r.id,
    isGroup: r.is_group,
    name: r.is_group ? r.name : peer?.displayName || 'Conversation',
    createdBy: r.created_by,
    createdAt: r.created_at,
    peer,
    unread: Number(r.unread_count || 0),
    lastMessage: r.last_id
      ? {
          id: r.last_id,
          senderId: r.last_sender_id,
          kind: r.last_kind,
          preview: r.last_deleted ? 'Message deleted' : r.last_kind !== 'text' ? `[${r.last_kind}] ${r.last_content || ''}`.trim() : r.last_content,
          createdAt: r.last_created_at,
        }
      : null,
  };
}

async function listChats(db) {
  return (unwrap(await db.rpc('get_my_chats')) || []).map(toChatSummary);
}

async function getChat(db, chatId) {
  const chat = unwrap(await db.from('chats').select('id,name,is_group,created_by,created_at').eq('id', chatId).maybeSingle());
  if (!chat) throw notFound('Chat not found');
  const rows = unwrap(
    await db.from('chat_members').select('user_id,role,joined_at,profile:profiles(id,username,display_name,about,avatar_url,created_at)').eq('chat_id', chatId),
  );
  const members = (rows || []).map((m) => {
    const p = Array.isArray(m.profile) ? m.profile[0] : m.profile;
    return { userId: m.user_id, role: m.role, joinedAt: m.joined_at, profile: p ? toProfile(p) : null };
  });
  return { id: chat.id, name: chat.name, isGroup: chat.is_group, createdBy: chat.created_by, createdAt: chat.created_at, members };
}

async function openDirectChat(db, peerId) {
  const id = unwrap(await db.rpc('get_or_create_dm', { peer: peerId }));
  return getChat(db, id);
}

async function createGroup(db, { name, memberIds }) {
  const id = unwrap(await db.rpc('create_group', { group_name: name, member_ids: memberIds }));
  return getChat(db, id);
}

async function renameGroup(db, chatId, name) {
  const row = unwrap(await db.from('chats').update({ name }).eq('id', chatId).eq('is_group', true).select('id').maybeSingle());
  if (!row) throw notFound('Group not found or you are not an admin');
  return getChat(db, chatId);
}

async function addMembers(db, chatId, userIds) {
  const rows = userIds.map((user_id) => ({ chat_id: chatId, user_id, role: 'member' }));
  unwrap(await db.from('chat_members').upsert(rows, { onConflict: 'chat_id,user_id', ignoreDuplicates: true }));
  return getChat(db, chatId);
}

async function removeMember(db, chatId, userId) {
  const row = unwrap(await db.from('chat_members').delete().eq('chat_id', chatId).eq('user_id', userId).select('user_id').maybeSingle());
  if (!row) throw badRequest('Member not found or you are not allowed to remove them');
}

module.exports = { listChats, getChat, openDirectChat, createGroup, renameGroup, addMembers, removeMember };
