'use strict';
const env = require('../config/env');
const { unwrap, notFound, badRequest, forbidden } = require('../lib/errors');

const COLUMNS = 'id,chat_id,sender_id,content,kind,media_path,media_name,media_mime,media_size,reply_to,edited_at,deleted_at,created_at';
const SIGNED_URL_TTL = 60 * 60; // seconds. URLs are minted on every read, so expiry never breaks old messages.

const kindFromMime = (mime) =>
  mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'file';

/** Enrich raw message rows with reactions, read receipts, reply previews and fresh signed media URLs. */
async function hydrate(db, userId, rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);

  const [reactionRows, readRows] = await Promise.all([
    db.from('message_reactions').select('message_id,user_id,emoji').in('message_id', ids).then(unwrap),
    db.from('message_reads').select('message_id,user_id').in('message_id', ids).then(unwrap),
  ]);

  const replyIds = [...new Set(rows.map((r) => r.reply_to).filter(Boolean))];
  const replies = new Map();
  if (replyIds.length) {
    const rs = unwrap(await db.from('messages').select('id,sender_id,content,kind,deleted_at').in('id', replyIds));
    (rs || []).forEach((r) => replies.set(r.id, r));
  }

  const paths = [...new Set(rows.filter((r) => r.media_path && !r.deleted_at).map((r) => r.media_path))];
  const urls = new Map();
  if (paths.length) {
    const { data } = await db.storage.from(env.mediaBucket).createSignedUrls(paths, SIGNED_URL_TTL);
    (data || []).forEach((d) => d.signedUrl && urls.set(d.path, d.signedUrl));
  }

  const reactionsBy = new Map();
  (reactionRows || []).forEach((r) => {
    const list = reactionsBy.get(r.message_id) || new Map();
    const e = list.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false };
    e.count += 1;
    e.mine = e.mine || r.user_id === userId;
    list.set(r.emoji, e);
    reactionsBy.set(r.message_id, list);
  });
  const readsBy = new Map();
  (readRows || []).forEach((r) => readsBy.set(r.message_id, [...(readsBy.get(r.message_id) || []), r.user_id]));

  return rows.map((r) => {
    const deleted = Boolean(r.deleted_at);
    const reply = r.reply_to ? replies.get(r.reply_to) : null;
    return {
      id: r.id,
      chatId: r.chat_id,
      senderId: r.sender_id,
      kind: r.kind,
      content: deleted ? '' : r.content,
      media: r.media_path && !deleted ? { name: r.media_name, mimeType: r.media_mime, size: r.media_size, url: urls.get(r.media_path) || null } : null,
      replyTo: reply
        ? { id: reply.id, senderId: reply.sender_id, preview: reply.deleted_at ? null : (reply.content || `[${reply.kind}]`).slice(0, 120) }
        : null,
      reactions: [...(reactionsBy.get(r.id)?.values() || [])],
      readBy: readsBy.get(r.id) || [],
      editedAt: r.edited_at,
      deletedAt: r.deleted_at,
      createdAt: r.created_at,
    };
  });
}

async function listMessages(db, userId, chatId, { before, limit }) {
  let q = db.from('messages').select(COLUMNS).eq('chat_id', chatId).order('created_at', { ascending: false }).limit(limit + 1);
  if (before) q = q.lt('created_at', before);
  const rows = unwrap(await q) || [];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  return { messages: await hydrate(db, userId, page), hasMore };
}

async function getMessage(db, userId, id) {
  const row = unwrap(await db.from('messages').select(COLUMNS).eq('id', id).maybeSingle());
  if (!row) throw notFound('Message not found');
  return (await hydrate(db, userId, [row]))[0];
}

async function sendMessage(db, userId, chatId, { content, replyTo, media }) {
  if (media && !media.path.startsWith(`${chatId}/${userId}/`)) throw forbidden('Invalid attachment path');
  if (replyTo) {
    const target = unwrap(await db.from('messages').select('id').eq('id', replyTo).eq('chat_id', chatId).maybeSingle());
    if (!target) throw badRequest('Replied-to message not found in this chat');
  }
  const row = unwrap(
    await db
      .from('messages')
      .insert({
        chat_id: chatId,
        sender_id: userId,
        content: content.trim(),
        kind: media ? kindFromMime(media.mimeType) : 'text',
        media_path: media?.path ?? null,
        media_name: media?.name ?? null,
        media_mime: media?.mimeType ?? null,
        media_size: media?.size ?? null,
        reply_to: replyTo ?? null,
      })
      .select(COLUMNS)
      .single(),
  );
  return (await hydrate(db, userId, [row]))[0];
}

async function editMessage(db, userId, id, content) {
  const row = unwrap(
    await db.from('messages').update({ content }).eq('id', id).eq('sender_id', userId).eq('kind', 'text').is('deleted_at', null).select(COLUMNS).maybeSingle(),
  );
  if (!row) throw notFound('Message not found, already deleted, or not editable');
  return (await hydrate(db, userId, [row]))[0];
}

async function deleteMessage(db, userId, id) {
  const row = unwrap(
    await db.from('messages').update({ deleted_at: new Date().toISOString(), content: '' }).eq('id', id).eq('sender_id', userId).is('deleted_at', null).select('id,media_path').maybeSingle(),
  );
  if (!row) throw notFound('Message not found or already deleted');
  if (row.media_path) await db.storage.from(env.mediaBucket).remove([row.media_path]); // best effort
}

async function toggleReaction(db, userId, messageId, emoji) {
  const existing = unwrap(
    await db.from('message_reactions').select('message_id').eq('message_id', messageId).eq('user_id', userId).eq('emoji', emoji).maybeSingle(),
  );
  if (existing) unwrap(await db.from('message_reactions').delete().eq('message_id', messageId).eq('user_id', userId).eq('emoji', emoji));
  else unwrap(await db.from('message_reactions').insert({ message_id: messageId, user_id: userId, emoji }));
  return getMessage(db, userId, messageId);
}

async function markChatRead(db, chatId) {
  return unwrap(await db.rpc('mark_chat_read', { cid: chatId }));
}

module.exports = { listMessages, getMessage, sendMessage, editMessage, deleteMessage, toggleReaction, markChatRead };
