'use strict';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_ANON_KEY = 'x'.repeat(40);
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/schemas');
const { fromSupabase, AppError } = require('../src/lib/errors');

test('username is trimmed, lowercased and validated', () => {
  assert.equal(S.usernameQuery.parse({ username: '  Alice_01 ' }).username, 'alice_01');
  assert.equal(S.usernameQuery.safeParse({ username: 'a b' }).success, false);
  assert.equal(S.usernameQuery.safeParse({ username: 'ab' }).success, false);
});

test('message body requires text or media and caps length', () => {
  assert.equal(S.sendMessageBody.safeParse({ content: '   ' }).success, false);
  assert.equal(S.sendMessageBody.safeParse({ content: 'hi' }).success, true);
  assert.equal(S.sendMessageBody.safeParse({ content: 'x'.repeat(4001) }).success, false);
});

test('dangerous upload types such as SVG/HTML are rejected', () => {
  const base = { filename: 'a', size: 10 };
  assert.equal(S.uploadBody.safeParse({ ...base, mimeType: 'image/svg+xml' }).success, false);
  assert.equal(S.uploadBody.safeParse({ ...base, mimeType: 'text/html' }).success, false);
  assert.equal(S.uploadBody.safeParse({ ...base, mimeType: 'image/png' }).success, true);
});

test('reaction must be an emoji', () => {
  assert.equal(S.reactionBody.safeParse({ emoji: '👍' }).success, true);
  assert.equal(S.reactionBody.safeParse({ emoji: '❤️' }).success, true);
  assert.equal(S.reactionBody.safeParse({ emoji: '<script>' }).success, false);
});

test('supabase errors map to safe HTTP errors', () => {
  assert.equal(fromSupabase({ code: '42501', message: 'new row violates row-level security policy' }).status, 403);
  assert.equal(fromSupabase({ code: 'PGRST116', message: 'no rows' }).status, 404);
  assert.equal(fromSupabase({ code: 'P0001', message: 'Choose someone else to chat with' }).message, 'Choose someone else to chat with');
  const unknown = fromSupabase({ code: 'XX000', message: 'secret internal detail' });
  assert.ok(unknown instanceof AppError);
  assert.equal(unknown.status, 500);
  assert.equal(unknown.message, 'Something went wrong');
});
