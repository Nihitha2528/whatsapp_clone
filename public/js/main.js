import { initSupabase, sb } from './supabase.js';
import { api } from './api.js';
import { state, on } from './state.js';
import { $, setText, show, hide, initModalClosers } from './ui.js';
import { initAuth, friendlyError, detectRecovery, runRecovery } from './auth.js';
import { initChats } from './chats.js';
import { initConversation, closeConversation } from './messages.js';
import { initCalls, hangup } from './calls.js';

let started = false;
const BOOT_TIMEOUT_MS = 25_000;

/* ----------------------------------------------------------- boot screen */
function bootMessage(text) {
  $('boot').classList.remove('failed');
  show('bootSpinner');
  hide('bootActions');
  setText('bootText', text);
  show('boot');
}

function bootFailed(message) {
  $('boot').classList.add('failed');
  hide('bootSpinner');
  show('bootActions');
  setText('bootText', message);
  show('boot');
}

/* ----------------------------------------------------------- app lifecycle */
async function startApp(user) {
  if (started) return;
  started = true;
  try {
    state.user = user;
    state.profile = await api.get('/me');
    api.get('/me/config').then((c) => { state.config = { ...state.config, ...c }; }).catch(() => {});

    renderMe();
    initConversation();
    await initChats();
    initCalls();
    initProfile();
    hide('auth');
    show('app');
  } catch (e) {
    started = false; // allow another attempt instead of leaving the UI dead
    throw e;
  }
}

/** Return to the login screen in place. Deliberately NO page reload, so it can never turn into a reload loop. */
function resetToLogin(message) {
  started = false;
  try { hangup(false); } catch { /* no active call */ }
  try { closeConversation(); } catch { /* not open */ }
  sb.removeAllChannels();
  Object.assign(state, { user: null, profile: null, chats: [], activeId: null, detail: null, messages: [], context: null });
  hide('app');
  hide('boot');
  show('auth');
  setText('authError', message || '');
}

async function signOut(message) {
  try { await sb.auth.signOut({ scope: 'local' }); } catch { /* local session is cleared anyway below */ }
  resetToLogin(typeof message === 'string' ? message : '');
}

function renderMe() {
  setText('me', `${state.profile.displayName} (@${state.profile.username})`);
}

function initProfile() {
  $('profileBtn').onclick = () => {
    $('profileName').value = state.profile.displayName;
    $('profileUsername').value = state.profile.username;
    $('profileAbout').value = state.profile.about || '';
    setText('profileError', '');
    show('profileModal');
  };
  $('saveProfile').onclick = async () => {
    try {
      state.profile = await api.patch('/me', { displayName: $('profileName').value, about: $('profileAbout').value });
      renderMe();
      hide('profileModal');
    } catch (e) { setText('profileError', e.message); }
  };
  $('logout').onclick = () => signOut();
}

/** Used by the sign-in form: the boot screen is hidden there, so just start the app. */
async function onSignedIn(user) {
  await startApp(user);
  hide('boot');
}

/* ----------------------------------------------------------- boot */
async function attemptResume() {
  bootMessage('Loading your chats…');
  const watchdog = setTimeout(() => bootFailed('Starting is taking too long. Check that the server is running and that SUPABASE_URL in .env is correct.'), BOOT_TIMEOUT_MS);
  try {
    const { data } = await sb.auth.getSession();
    if (!data.session) { resetToLogin(); return; }
    await startApp(data.session.user);
    hide('boot');
  } catch (e) {
    if (e.status === 401) { await signOut('Your session expired. Please sign in again.'); return; }
    bootFailed(`Could not load your account: ${friendlyError(e)}`);
  } finally {
    clearTimeout(watchdog);
  }
}

(async function boot() {
  const recovery = detectRecovery(); // must run before the Supabase client rewrites the URL
  initModalClosers();
  if (!initSupabase()) {
    hide('boot');
    setText('authError', 'Could not load Supabase. Check your internet connection (the Supabase library loads from a CDN) and that .env is configured, then refresh.');
    return;
  }
  initAuth({ onSignedIn });
  on('auth:expired', () => { if (started) signOut('Your session expired. Please sign in again.'); });
  $('bootRetry').onclick = attemptResume;
  $('bootSignOut').onclick = () => signOut();
  if (recovery.active) { await runRecovery(recovery); return; }
  await attemptResume();
})();
