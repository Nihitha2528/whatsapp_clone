'use strict';
const { unwrap, notFound } = require('../lib/errors');

const COLUMNS = 'id,username,display_name,about,avatar_url,created_at';

const toProfile = (p) => ({
  id: p.id,
  username: p.username,
  displayName: p.display_name,
  about: p.about || '',
  avatarUrl: p.avatar_url || null,
  createdAt: p.created_at,
});

async function getMe(db, userId) {
  let row = unwrap(await db.from('profiles').select(COLUMNS).eq('id', userId).maybeSingle());
  if (!row) {
    unwrap(await db.rpc('ensure_profile'));
    row = unwrap(await db.from('profiles').select(COLUMNS).eq('id', userId).maybeSingle());
  }
  if (!row) throw notFound('Profile not found');
  return toProfile(row);
}

async function updateMe(db, userId, { displayName, about }) {
  const patch = {};
  if (displayName !== undefined) patch.display_name = displayName;
  if (about !== undefined) patch.about = about;
  const row = unwrap(await db.from('profiles').update(patch).eq('id', userId).select(COLUMNS).single());
  return toProfile(row);
}

async function searchUsers(db, { q, limit }) {
  const rows = unwrap(await db.rpc('search_profiles', { q, lim: limit }));
  return (rows || []).map(toProfile);
}

module.exports = { toProfile, getMe, updateMe, searchUsers };
