import { sb } from './supabase.js';
import { api } from './api.js';
import { $, setText, show, hide, debounce } from './ui.js';

let mode = 'login';
let recoveryMode = 'password';

/** Never let a hung network call leave the form spinning forever. */
const withTimeout = (promise, ms = 20_000) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/** Turn raw Supabase/API errors into something a person can act on. */
export function friendlyError(err) {
  const m = String(err?.message || err || '');
  if (/auth session missing/i.test(m)) return 'This reset link has expired, was already used, or was opened in a different browser. Go back and use "Forgot password?" to get a new link, then open it in this same browser.';
  if (/different from the old password/i.test(m)) return 'Your new password must be different from the old one.';
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password. If you have not created an account yet, click "Create an account".';
  if (/email not confirmed/i.test(m)) return 'Please confirm your email first (check inbox and spam). For testing you can turn off "Confirm email" in Supabase → Authentication → Providers → Email.';
  if (/rate limit|too many/i.test(m)) return 'Too many attempts or emails sent. Wait a few minutes, or turn off email confirmation in Supabase while testing.';
  if (/already registered|already been registered/i.test(m)) return 'This email already has an account. Try signing in instead.';
  if (/invalid api key|apikey/i.test(m)) return 'The SUPABASE_ANON_KEY in your .env is wrong. Copy the "anon public" key from Supabase → Project Settings → API and restart the server.';
  if (/failed to fetch|networkerror|load failed/i.test(m)) return 'Cannot reach Supabase. Check SUPABASE_URL in .env and your internet connection.';
  if (m === 'timeout') return 'This is taking too long. Check SUPABASE_URL / SUPABASE_ANON_KEY in .env and your internet connection, then try again.';
  if (/password should be at least/i.test(m)) return 'Password is too short.';
  return m || 'Something went wrong. Please try again.';
}

function setMode(next, { keepMessage = false } = {}) {
  mode = next;
  const signup = mode === 'signup';
  $('authTitle').textContent = signup ? 'Create account' : 'Welcome back';
  $('authSubmit').textContent = signup ? 'Create account' : 'Sign in';
  $('toggleAuth').textContent = signup ? 'Already registered? Sign in' : 'New here? Create an account';
  $('name').classList.toggle('hidden', !signup);
  $('username').classList.toggle('hidden', !signup);
  $('usernameHint').classList.toggle('hidden', !signup);
  $('password').autocomplete = signup ? 'new-password' : 'current-password';
  if (!keepMessage) setText('authError', '');
}

async function checkUsername() {
  const hint = $('usernameHint');
  const u = $('username').value.trim().toLowerCase();
  hint.textContent = '';
  if (!u) return;
  if (!/^[a-z0-9_]{3,24}$/.test(u)) { hint.textContent = 'Use 3–24 letters, numbers or underscores.'; return; }
  try {
    const { available } = await api.get('/auth/username-available', { username: u });
    hint.textContent = available ? '✓ Username is available' : '✗ Username is taken';
  } catch { /* advisory only */ }
}

/** Tell the user up front if the server/database is not set up, instead of failing mysteriously later. */
async function checkSetup() {
  try {
    const s = await api.get('/auth/status');
    if (s.supabase === 'bad_key') setText('authError', 'Setup problem: the SUPABASE_ANON_KEY in .env is invalid.');
    else if (s.supabase === 'unreachable') setText('authError', `Setup problem: the app server cannot reach Supabase${s.detail ? ` (${s.detail})` : ''}. Check SUPABASE_URL in .env and your internet/firewall.`);
    else if (s.schema === 'missing') setText('authError', 'Setup problem: the database is not set up. Run supabase/schema.sql in the Supabase SQL Editor, then refresh.');
  } catch (e) { setText('authError', friendlyError(e)); }
}

function initPasswordToggles() {
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.onclick = () => {
      const input = $(btn.dataset.togglePassword);
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      btn.textContent = reveal ? 'Hide' : 'Show';
      btn.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
      btn.title = btn.getAttribute('aria-label');
    };
  });
}

export function initAuth({ onSignedIn }) {
  setMode('login');
  initPasswordToggles();
  checkSetup();
  $('toggleAuth').onclick = () => setMode(mode === 'login' ? 'signup' : 'login');
  $('username').oninput = debounce(checkUsername, 400);

  $('authForm').onsubmit = async (e) => {
    e.preventDefault();
    setText('authError', '');
    const email = $('email').value.trim();
    const password = $('password').value;
    const btn = $('authSubmit');
    const label = btn.textContent;
    if (!email || password.length < 8) { setText('authError', 'Enter your email and a password of at least 8 characters.'); return; }

    btn.disabled = true;
    btn.textContent = mode === 'signup' ? 'Creating account…' : 'Signing in…';
    try {
      let result;
      if (mode === 'signup') {
        const username = $('username').value.trim().toLowerCase();
        const displayName = $('name').value.trim();
        if (!/^[a-z0-9_]{3,24}$/.test(username)) throw new Error('Username must be 3–24 letters, numbers or underscores.');
        if (!displayName) throw new Error('Please enter your name.');
        // Only a definite "taken" blocks sign-up; if the check itself fails, the database still enforces uniqueness.
        const taken = await api.get('/auth/username-available', { username }).then((r) => r.available === false, () => false);
        if (taken) throw new Error('That username is already taken.');
        result = await withTimeout(sb.auth.signUp({ email, password, options: { data: { username, display_name: displayName } } }));
      } else {
        result = await withTimeout(sb.auth.signInWithPassword({ email, password }));
      }
      if (result.error) throw result.error;

      if (mode === 'signup' && result.data.user && result.data.user.identities?.length === 0) {
        throw new Error('already registered');
      }
      if (!result.data.session) {
        setMode('login', { keepMessage: true });
        setText('authError', 'Account created! Check your email to confirm it, then sign in here.');
        return;
      }
      $('password').value = '';
      $('password').type = 'password';
      await onSignedIn(result.data.session.user);
    } catch (err) {
      setText('authError', friendlyError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  };

  const openRecovery = (m, title, hint, cta) => {
    recoveryMode = m;
    setText('recoveryTitle', title); setText('recoveryHint', hint); setText('recoverySubmit', cta); setText('recoveryResult', '');
    show('recoveryModal');
  };
  $('forgotPassword').onclick = () => openRecovery('password', 'Reset password', 'Enter your registered email. We will send a reset link if the account exists.', 'Send reset link');
  $('forgotUsername').onclick = () => openRecovery('username', 'Recover username', 'Enter your registered email address.', 'Find username');

  $('recoverySubmit').onclick = async () => {
    const email = $('recoveryEmail').value.trim().toLowerCase();
    setText('recoveryResult', '');
    if (!email) { setText('recoveryResult', 'Enter your email address.'); return; }
    try {
      if (recoveryMode === 'password') {
        localStorage.setItem('wc_reset_pending', '1'); // lets us recognise the returning link even if it uses the PKCE ?code= format
        const { error } = await withTimeout(sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin }));
        if (error) throw error;
        setText('recoveryResult', 'If an account exists for this email, a reset link has been sent. Check your inbox and spam folder.');
      } else {
        const { username } = await api.post('/auth/recover-username', { email });
        setText('recoveryResult', username ? `Your username is @${username}` : 'If an account exists for this email, recovery information is available.');
      }
    } catch (err) { setText('recoveryResult', friendlyError(err)); }
  };

  // Reset-password screen (opened from the email link; see runRecovery below).
  sb.auth.onAuthStateChange((event) => { if (event === 'PASSWORD_RECOVERY') show('newPasswordModal'); });
  $('newPasswordBack').onclick = () => { leaveRecovery(); };
  $('newPasswordSubmit').onclick = async () => {
    const password = $('newPassword').value;
    setText('newPasswordResult', '');
    if (password.length < 8) { setText('newPasswordResult', 'Password must be at least 8 characters.'); return; }
    const btn = $('newPasswordSubmit');
    btn.disabled = true;
    try {
      const { data } = await sb.auth.getSession();
      if (!data.session) throw new Error('Auth session missing');
      const { error } = await withTimeout(sb.auth.updateUser({ password }));
      if (error) throw error;
      await sb.auth.signOut({ scope: 'local' });
      $('newPassword').value = '';
      leaveRecovery('Password updated. Please sign in with your new password.');
    } catch (err) {
      setText('newPasswordResult', friendlyError(err));
    } finally { btn.disabled = false; }
  };
}

/* ------------------------------------------------------------------ password recovery */
function leaveRecovery(message = '') {
  localStorage.removeItem('wc_reset_pending');
  history.replaceState(null, '', location.pathname);
  hide('newPasswordModal');
  show('auth');
  setMode('login');
  setText('authError', message);
}

/** Look at the URL *before* the Supabase client consumes it: is this someone arriving from a reset email? */
export function detectRecovery() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(location.search);
  const error = hash.get('error_description') || query.get('error_description') || null;
  const active = hash.get('type') === 'recovery' || Boolean(error) || (query.has('code') && localStorage.getItem('wc_reset_pending') === '1');
  return { active, error };
}

/** Dedicated flow: verify the link produced a session, then let the user choose a new password. No app start, no race. */
export async function runRecovery({ error }) {
  hide('boot');
  show('auth');
  show('newPasswordModal');
  const input = $('newPassword');
  const submit = $('newPasswordSubmit');
  input.disabled = submit.disabled = true;
  setText('newPasswordHint', 'Verifying your reset link…');
  setText('newPasswordResult', '');

  let session = null;
  try {
    // Supabase exchanges the token in the URL during client start-up; give it a moment to finish.
    for (let i = 0; i < 20 && !session && !error; i += 1) {
      session = (await sb.auth.getSession()).data.session;
      if (!session) await new Promise((r) => setTimeout(r, 250));
    }
  } catch { /* handled below */ }

  if (!session) {
    setText('newPasswordHint', '');
    setText('newPasswordResult', error ? `Reset link problem: ${error.replace(/\+/g, ' ')}. Request a new link with "Forgot password?" and open it in this same browser.` : friendlyError('Auth session missing'));
    return;
  }
  setText('newPasswordHint', 'Choose a new password for your account.');
  input.disabled = submit.disabled = false;
  input.focus();
}
