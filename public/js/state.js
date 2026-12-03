export const state = {
  user: null,
  profile: null,
  chats: [],
  activeId: null,
  detail: null,      // active chat with members
  messages: [],      // active chat messages, oldest -> newest
  hasMore: false,
  context: null,     // { type: 'reply' | 'edit', message }
  config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], maxUploadBytes: 50 * 1024 * 1024 },
};

// Minimal pub/sub so feature modules don't import each other in cycles.
const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
