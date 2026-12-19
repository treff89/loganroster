// Sign-in (password + e-mailed code), registration, e-mailed link handling, swap link page.
import { sb, fn, rpc, claims, store } from '../api.js';
import { h, toast, errText, field } from '../ui.js';
import { fmt } from '../lib/dates.js';

function page(title, ...body) {
  return h('div', { class: 'narrow' }, h('h1', null, title), ...body);
}

function input(type, name, attrs = {}) {
  return h('input', { type, name, autocomplete: attrs.autocomplete || 'off', required: true, ...attrs });
}

export function signin({ onDone }) {
  const email = input('email', 'email', { autocomplete: 'username' });
  const pass = input('password', 'password', { autocomplete: 'current-password' });
  const msg = h('div');
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Sign in');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      msg.replaceChildren();
      btn.disabled = true;
      try {
        const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
        if (error) {
          if (/confirm/i.test(error.message)) {
            msg.appendChild(h('div', { class: 'note warn' }, 'Your e-mail address is not confirmed yet. ',
              h('button', { type: 'button', class: 'link', onclick: async () => {
                const r = await sb.auth.resend({ type: 'signup', email: email.value.trim() });
                toast(r.error ? errText(r.error) : 'Confirmation e-mail sent again.', !!r.error);
              } }, 'Send the confirmation e-mail again')));
          } else {
            msg.appendChild(h('div', { class: 'note bad' }, /invalid/i.test(error.message) ? 'The e-mail or password is not right.' : errText(error)));
          }
          return;
        }
        await onDone();
      } finally { btn.disabled = false; }
    },
  },
  field('E-mail', email),
  field('Password', pass),
  msg,
  h('div', { class: 'btns' }, btn),
  h('p', null, h('a', { href: '#/forgot' }, 'Forgot your password?')),
  h('p', null, 'New to the roster? ', h('a', { href: '#/register' }, 'Create an account')));
  return page('Sign in', h('p', { class: 'muted' }, 'Logan Hospital Orthopaedics on-call roster for registrars and PHOs. After your password we e-mail you a 6-digit code.'), form);
}

export function code({ onDone }) {
  const box = input('text', 'code', { inputmode: 'numeric', pattern: '[0-9 ]*', maxlength: 7, class: 'code', autocomplete: 'one-time-code' });
  const msg = h('div');
  const email = store.session?.user?.email || 'your e-mail';
  const sid = claims(store.session).session_id;
  const send = async (manual) => {
    try {
      await fn('mfa', { action: 'send' });
      sessionStorage.setItem(`code-sent-${sid}`, String(Date.now()));
      if (manual) toast('A new code is on its way.');
    } catch (e) {
      msg.replaceChildren(h('div', { class: 'note bad' }, errText(e)));
    }
  };
  if (!sessionStorage.getItem(`code-sent-${sid}`)) send(false);
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Continue');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      msg.replaceChildren();
      try {
        await fn('mfa', { action: 'verify', code: box.value });
        const { error } = await sb.auth.refreshSession();
        if (error) throw error;
        await onDone();
      } catch (err) {
        msg.replaceChildren(h('div', { class: 'note bad' }, errText(err)));
      } finally { btn.disabled = false; }
    },
  },
  h('p', null, `We have e-mailed a 6-digit code to ${email}. It can take a minute to arrive; check junk mail if not.`),
  field('Code', box),
  msg,
  h('div', { class: 'btns' }, btn,
    h('button', { type: 'button', onclick: () => send(true) }, 'Send a new code'),
    h('button', { type: 'button', class: 'link', onclick: () => sb.auth.signOut() }, 'Use another account')),
  h('p', { class: 'muted' }, 'You stay signed in on this device for 30 days.'));
  setTimeout(() => box.focus(), 50);
  return page('Check your e-mail', form);
}

export function register() {
  const first = input('text', 'first', { autocomplete: 'given-name' });
  const last = input('text', 'last', { autocomplete: 'family-name' });
  const mobile = input('tel', 'mobile', { autocomplete: 'tel', placeholder: '04xx xxx xxx' });
  const email = input('email', 'email', { autocomplete: 'email' });
  const pass = input('password', 'pw', { autocomplete: 'new-password', minlength: 8 });
  const role = h('select', null, h('option', { value: 'registrar' }, 'Registrar'), h('option', { value: 'pho' }, 'PHO'));
  const msg = h('div');
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Create account');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        const { error } = await sb.auth.signUp({
          email: email.value.trim(), password: pass.value,
          options: { data: { first_name: first.value.trim(), surname: last.value.trim(), mobile: mobile.value.trim(), role: role.value } },
        });
        if (error) throw error;
        form.replaceWith(h('div', { class: 'note good' }, `Thanks. We have e-mailed a confirmation link to ${email.value.trim()}. Open it to finish creating your account. If the admin has not already added you, they will be asked to approve your account.`));
      } catch (err) {
        msg.replaceChildren(h('div', { class: 'note bad' }, /already/i.test(errText(err)) ? 'An account with this e-mail already exists. Sign in, or use "Forgot your password?".' : errText(err)));
      } finally { btn.disabled = false; }
    },
  },
  h('div', { class: 'row' }, field('First name', first), field('Surname', last)),
  field('Mobile', mobile),
  field('E-mail', email, 'Use the address you want roster e-mails sent to.'),
  field('Role', role),
  field('Password', pass, 'At least 8 characters.'),
  msg,
  h('div', { class: 'btns' }, btn),
  h('p', null, 'Already registered? ', h('a', { href: '#/signin' }, 'Sign in')));
  return page('Create an account', form);
}

export function forgot() {
  const email = input('email', 'email', { autocomplete: 'email' });
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Send reset link');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      const { error } = await sb.auth.resetPasswordForEmail(email.value.trim());
      btn.disabled = false;
      if (error) { toast(errText(error), true); return; }
      form.replaceWith(h('div', { class: 'note good' }, 'If that address has an account, a link to choose a new password is on its way.'));
    },
  }, field('E-mail', email), h('div', { class: 'btns' }, btn), h('p', null, h('a', { href: '#/signin' }, 'Back to sign in')));
  return page('Reset your password', form);
}

// Arrived from an e-mailed link (?confirm=<token_hash>&type=...). The token is only used when
// the person clicks Continue, so link scanners in mail systems cannot use it up.
export function confirm(tokenHash, type, { onDone }) {
  const wrap = h('div');
  const titles = { invite: 'Open your account', magiclink: 'Open your account', signup: 'Confirm your account', recovery: 'Choose a new password', email_change: 'Confirm your new e-mail' };
  const btn = h('button', { class: 'primary', onclick: async () => {
    btn.disabled = true;
    try {
      await sb.auth.signOut({ scope: 'local' }).catch(() => {});
      const { data, error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type: type === 'signup' ? 'signup' : type });
      if (error) throw error;
      store.session = data.session;
      const { data: me } = await sb.from('people').select('*').eq('user_id', data.user.id).maybeSingle();
      store.me = me;
      if (type === 'recovery') { wrap.replaceChildren(newPassword({ onDone })); return; }
      if (type === 'email_change') { toast('E-mail address updated.'); onDone(); return; }
      if (!me) throw new Error('No roster account is linked to this e-mail. Ask the admin.');
      if (type === 'invite' || type === 'magiclink' || me.status === 'invited') {
        wrap.replaceChildren(complete({ onDone, needPassword: type === 'invite' || type === 'magiclink' }));
        return;
      }
      onDone();
    } catch (e) {
      btn.disabled = false;
      wrap.appendChild(h('div', { class: 'note bad' }, /expired|invalid/i.test(errText(e))
        ? 'This link has expired or has already been used. Sign in, use "Forgot your password?", or ask the admin to send a new invitation.'
        : errText(e)));
      wrap.appendChild(h('p', null, h('a', { href: location.pathname + '#/signin' }, 'Go to sign in')));
    }
  } }, 'Continue');
  wrap.appendChild(page(titles[type] || 'Continue', h('p', null, 'Click Continue to carry on.'), h('div', { class: 'btns' }, btn)));
  return wrap;
}

export function complete({ onDone, needPassword }) {
  const me = store.me || {};
  const first = input('text', 'first', { value: me.first_name || '', autocomplete: 'given-name' });
  const last = input('text', 'last', { value: me.surname || '', autocomplete: 'family-name' });
  const mobile = input('tel', 'mobile', { value: me.mobile || '', autocomplete: 'tel', placeholder: '04xx xxx xxx' });
  const pass = input('password', 'pw', { autocomplete: 'new-password', minlength: 8 });
  const pass2 = input('password', 'pw2', { autocomplete: 'new-password', minlength: 8 });
  const msg = h('div');
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Save and continue');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      msg.replaceChildren();
      if (needPassword && pass.value !== pass2.value) { msg.appendChild(h('div', { class: 'note bad' }, 'The passwords do not match.')); return; }
      btn.disabled = true;
      try {
        if (needPassword) {
          const { error } = await sb.auth.updateUser({ password: pass.value });
          if (error && !/different from the old/i.test(error.message)) throw error;
        }
        store.me = await rpc('complete_profile', { p_first: first.value, p_surname: last.value, p_mobile: mobile.value });
        await onDone();
      } catch (err) {
        msg.appendChild(h('div', { class: 'note bad' }, errText(err)));
      } finally { btn.disabled = false; }
    },
  },
  h('p', null, `Signed in as ${store.session?.user?.email || me.email || ''}. Check your details${needPassword ? ' and choose a password' : ''}.`),
  h('div', { class: 'row' }, field('First name', first), field('Surname', last)),
  field('Mobile', mobile, 'Shown to colleagues and on the roster sent to Switchboard.'),
  needPassword ? field('Password', pass, 'At least 8 characters.') : null,
  needPassword ? field('Password again', pass2) : null,
  msg,
  h('div', { class: 'btns' }, btn));
  return page('Your details', form);
}

function newPassword({ onDone }) {
  const pass = input('password', 'pw', { autocomplete: 'new-password', minlength: 8 });
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Save password');
  return page('Choose a new password', h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      const { error } = await sb.auth.updateUser({ password: pass.value });
      btn.disabled = false;
      if (error) { toast(errText(error), true); return; }
      toast('Password saved.');
      onDone();
    },
  }, field('New password', pass, 'At least 8 characters.'), h('div', { class: 'btns' }, btn)));
}

export function blocked(state) {
  const me = store.me;
  const text = {
    pending: `Thanks${me ? ', ' + me.first_name : ''}. Your account is waiting for the roster admin to approve it. You will get an e-mail when it is approved.`,
    inactive: 'This account has been switched off. Contact the roster admin if you think this is a mistake.',
    missing: 'This login is not linked to a roster account. Contact the roster admin.',
  }[state] || 'Your account cannot be used yet.';
  return page('Account', h('div', { class: 'note' }, text),
    h('div', { class: 'btns' }, h('button', { onclick: () => sb.auth.signOut() }, 'Sign out')));
}

// Page for the Accept / Decline links in swap e-mails (no sign-in needed).
export async function swapLink(token, preferred) {
  const wrap = h('div', { class: 'narrow' });
  const { data: sw, error } = await sb.rpc('swap_by_token', { p_token: token });
  if (error || !sw) {
    wrap.appendChild(page('Swap', h('div', { class: 'note bad' }, 'This swap link is not valid.')));
    return wrap;
  }
  const lines = [];
  if (sw.give && sw.give.length) lines.push(h('li', null, `You take ${sw.give.map((d) => fmt(d)).join(', ')} from ${sw.proposer}`));
  if (sw.take && sw.take.length) lines.push(h('li', null, `${sw.proposer} takes ${sw.take.map((d) => fmt(d)).join(', ')} from you`));
  const out = h('div');
  const act = (approve) => async () => {
    yes.disabled = true; no.disabled = true;
    const { data, error: err } = await sb.rpc('respond_swap_token', { p_token: token, p_approve: approve });
    out.replaceChildren(h('div', { class: `note ${err || !data.ok ? 'bad' : 'good'}` }, err ? errText(err) : data.message));
  };
  const yes = h('button', { class: preferred === 'no' ? '' : 'primary', onclick: act(true) }, 'Accept swap');
  const no = h('button', { class: preferred === 'no' ? 'primary' : '', onclick: act(false) }, 'Decline');
  const pending = sw.status === 'pending';
  wrap.appendChild(h('h1', null, `Swap ${sw.ref}`));
  wrap.appendChild(h('p', null, `${sw.proposer} asked ${sw.counterpart} to swap on-call:`));
  wrap.appendChild(h('ul', null, lines));
  if (sw.message) wrap.appendChild(h('p', null, h('i', null, `"${sw.message}"`)));
  if (pending) wrap.appendChild(h('div', { class: 'btns' }, yes, no));
  else wrap.appendChild(h('div', { class: 'note' }, `This swap is ${sw.status.replace('_', ' ')}.${sw.fail_reason ? ' ' + sw.fail_reason : ''}`));
  wrap.appendChild(out);
  wrap.appendChild(h('p', { class: 'muted' }, h('a', { href: location.pathname + '#/roster' }, 'Open the roster')));
  return wrap;
}
