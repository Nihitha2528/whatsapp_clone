import { sb } from './supabase.js';
import { emit } from './state.js';

async function request(method, path, { body, query } = {}) {
  const { data } = await sb.auth.getSession();
  const token = data.session?.access_token;

  const url = new URL(`/api${path}`, location.origin);
  Object.entries(query || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v); });

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError';
    throw Object.assign(new Error(timedOut ? 'The server took too long to respond.' : 'Cannot reach the app server. Is it still running?'), { code: 'network' });
  }

  if (res.status === 204) return null;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token && json?.error?.code === 'unauthorized') emit('auth:expired');
    throw Object.assign(new Error(json?.error?.message || `Request failed (${res.status})`), { status: res.status, code: json?.error?.code });
  }
  return json?.data ?? null;
}

export const api = {
  get: (path, query) => request('GET', path, { query }),
  post: (path, body) => request('POST', path, { body: body ?? {} }),
  patch: (path, body) => request('PATCH', path, { body }),
  put: (path, body) => request('PUT', path, { body }),
  del: (path) => request('DELETE', path),
};
