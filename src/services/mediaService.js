'use strict';
const crypto = require('crypto');
const env = require('../config/env');
const { unwrap, forbidden, badRequest, fromSupabase } = require('../lib/errors');

const safeName = (name) => name.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(-100) || 'file';

/**
 * Issues a one-time signed upload URL scoped to `<chatId>/<userId>/<uuid>-<name>`.
 * The browser uploads straight to Supabase Storage, so file bytes never pass through this server,
 * while Storage RLS still guarantees the path belongs to a chat the user is in.
 */
async function createUpload(db, userId, chatId, { filename, mimeType, size }) {
  if (size > env.maxUploadBytes) throw badRequest(`File too large (max ${env.MAX_UPLOAD_MB} MB)`);
  const membership = unwrap(await db.from('chat_members').select('chat_id').eq('chat_id', chatId).eq('user_id', userId).maybeSingle());
  if (!membership) throw forbidden('You are not a member of this chat');

  const path = `${chatId}/${userId}/${crypto.randomUUID()}-${safeName(filename)}`;
  const { data, error } = await db.storage.from(env.mediaBucket).createSignedUploadUrl(path);
  if (error) throw fromSupabase(error);
  return { path, token: data.token, bucket: env.mediaBucket, maxBytes: env.maxUploadBytes };
}

module.exports = { createUpload };
