'use strict';
const { z } = require('zod');

const uuid = z.string().uuid();
const username = z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,24}$/, '3-24 letters, numbers or underscores');
const emoji = z
  .string()
  .max(16)
  .regex(/^\p{Extended_Pictographic}[\p{Extended_Pictographic}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]*$/u, 'Must be an emoji');

// Media types we accept. SVG and HTML are deliberately excluded (script execution risk).
const ALLOWED_MIME = [
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'video/mp4', 'video/webm', 'video/quicktime',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/mp4',
  'application/pdf', 'text/plain', 'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

const limit = (def, max) => z.coerce.number().int().min(1).max(max).default(def);

module.exports = {
  ALLOWED_MIME,
  idParam: z.object({ id: uuid }),
  chatMemberParams: z.object({ id: uuid, userId: uuid }),
  usernameQuery: z.object({ username }),
  recoverUsernameBody: z.object({ email: z.string().trim().email().max(254) }),
  updateProfileBody: z
    .object({
      displayName: z.string().trim().min(1).max(48).optional(),
      about: z.string().trim().max(140).optional(),
    })
    .refine((v) => Object.keys(v).length > 0, 'Nothing to update'),
  searchUsersQuery: z.object({ q: z.string().trim().max(50).default(''), limit: limit(20, 50) }),
  directChatBody: z.object({ userId: uuid }),
  groupChatBody: z.object({
    name: z.string().trim().min(1).max(60),
    memberIds: z.array(uuid).min(1).max(255),
  }),
  renameChatBody: z.object({ name: z.string().trim().min(1).max(60) }),
  addMembersBody: z.object({ userIds: z.array(uuid).min(1).max(50) }),
  listMessagesQuery: z.object({ before: z.string().datetime({ offset: true }).optional(), limit: limit(40, 100) }),
  sendMessageBody: z
    .object({
      content: z.string().max(4000).default(''),
      replyTo: uuid.optional(),
      media: z
        .object({ path: z.string().min(10).max(500), name: z.string().trim().min(1).max(200), mimeType: z.enum(ALLOWED_MIME), size: z.number().int().positive() })
        .optional(),
    })
    .refine((v) => v.media || v.content.trim().length > 0, { message: 'Message cannot be empty', path: ['content'] }),
  editMessageBody: z.object({ content: z.string().trim().min(1).max(4000) }),
  reactionBody: z.object({ emoji }),
  uploadBody: z.object({
    filename: z.string().trim().min(1).max(200),
    mimeType: z.enum(ALLOWED_MIME),
    size: z.number().int().positive(),
  }),
};
