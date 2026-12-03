// Supabase is used in the browser for exactly three things: auth, realtime and direct (signed) uploads.
// All data reads/writes go through the Express API.
export let sb = null;

export function initSupabase() {
  const cfg = window.APP_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseKey || !window.supabase) return false;
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return true;
}

/**
 * Subscribe to a realtime channel, but give up cleanly on CHANNEL_ERROR / TIMED_OUT instead of letting the
 * client retry forever (which looks like a "loop" in the console and wastes resources).
 */
export function subscribeSafe(channel, label, onStatus) {
  return channel.subscribe((status, err) => {
    if (onStatus) onStatus(status);
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      console.warn(`[realtime] ${label} unavailable (${status}). ${err?.message || ''}`);
      sb.removeChannel(channel);
    }
  });
}
