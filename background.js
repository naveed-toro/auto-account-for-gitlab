// Auto Account for GitLab — keeps one saved session per gitlab.com account and
// swaps them so each link opens with the account that can access it.

const HOST = 'gitlab.com';
const ORIGIN = 'https://gitlab.com';
const SESSION_COOKIE = '_gitlab_session';

// Cloudflare cookies belong to the browser, not the account.
const SKIP_COOKIE = /^(__cf|cf_|_cfuvid)/;

// First path segments that are GitLab pages, not a group/user namespace.
const RESERVED = new Set([
  '-', 'admin', 'api', 'assets', 'dashboard', 'explore', 'groups', 'help',
  'import', 'jwt', 'oauth', 'profile', 'projects', 'public', 'search',
  'snippets', 'uploads', 'users', 'v2', 'favicon.ico', 'robots.txt',
]);

// tabId -> { ns, origin, tried:Set, switched, t } while a 404 is being retried
const pending = new Map();

const getState = () =>
  chrome.storage.local.get({ accounts: {}, rules: {}, active: null, awaitingNew: false, removed: [], recent: [] });

// Serialise cookie swaps: two tabs must never interleave them.
let chain = Promise.resolve();
function locked(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

function namespaceOf(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { return null; }
  if (u.hostname !== HOST) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (!parts.length) return null;
  const first = parts[0].toLowerCase();
  if (first === 'groups') {
    const g = (parts[1] || '').toLowerCase();
    return g && g !== '-' && g !== 'new' ? g : null;
  }
  return RESERVED.has(first) ? null : first;
}

// The project a page belongs to: "acme/web-app" for gitlab.com/acme/web-app/-/merge_requests/1.
function projectOf(urlStr) {
  if (!namespaceOf(urlStr)) return null;
  const parts = new URL(urlStr).pathname.split('/').filter(Boolean);
  if (parts[0].toLowerCase() === 'groups') return null;
  const dash = parts.indexOf('-');
  const project = dash >= 0 ? parts.slice(0, dash) : parts;
  return project.length >= 2 ? project.join('/') : null;
}

// The projects opened here, newest first, each with the account that opened it. Kept only here.
const RECENT_MAX = 10;

async function addRecent(url, account) {
  const path = projectOf(url);
  if (!path) return;
  const { recent } = await getState();
  const rest = recent.filter((r) => r.path.toLowerCase() !== path.toLowerCase());
  await chrome.storage.local.set({ recent: [{ path, account, at: Date.now() }, ...rest].slice(0, RECENT_MAX) });
}

// --- Safeguards: the extension must never push GitLab into rate-limiting the user ---

// A 429 from GitLab means "slow down": pause everything automatic until it says.
const PAUSE_DEFAULT_MS = 5 * 60000;
const PAUSE_MAX_MS = 60 * 60000;

async function pausedUntil() {
  const { pausedUntil: until = 0 } = await chrome.storage.local.get('pausedUntil');
  return until > Date.now() ? until : 0;
}

async function pause(retryAfter) {
  let ms = Number(retryAfter) * 1000; // Retry-After is seconds or an HTTP date
  if (!ms && retryAfter) ms = Date.parse(retryAfter) - Date.now();
  if (!(ms > 0)) ms = PAUSE_DEFAULT_MS;
  const until = Date.now() + Math.min(ms, PAUSE_MAX_MS);
  if (until > (await pausedUntil())) await chrome.storage.local.set({ pausedUntil: until });
}

// The extension reloads one tab at most 3 times a minute, so a loop can never form.
const RELOAD_LIMIT = 3;
const RELOAD_WINDOW_MS = 60000;
const reloads = new Map(); // tabId -> recent reload times

function mayReload(tabId) {
  const now = Date.now();
  const recent = (reloads.get(tabId) || []).filter((t) => now - t < RELOAD_WINDOW_MS);
  const ok = recent.length < RELOAD_LIMIT;
  if (ok) recent.push(now);
  reloads.set(tabId, recent);
  return ok;
}

// Username of the signed-in session: null when signed out, undefined when unknown
// (paused, rate-limited or offline). Asks GitLab at most once a minute per session.
const WHO_TTL_MS = 60000;

async function whoami() {
  if (await pausedUntil()) return undefined;
  const c = await chrome.cookies.get({ url: ORIGIN, name: SESSION_COOKIE });
  const session = c ? c.value : '';
  const { who } = await chrome.storage.session.get('who');
  if (who && who.session === session && Date.now() - who.at < WHO_TTL_MS) return who.user;
  let user;
  try {
    const r = await fetch(ORIGIN + '/api/v4/user', { credentials: 'include', cache: 'no-store' });
    if (r.status === 429) { await pause(r.headers.get('Retry-After')); return undefined; }
    user = r.ok ? (await r.json()).username || null : null;
  } catch {
    return undefined;
  }
  await chrome.storage.session.set({ who: { session, user, at: Date.now() } });
  return user;
}

async function accountCookies() {
  const all = await chrome.cookies.getAll({ domain: HOST });
  return all.filter(
    (c) => (c.domain === HOST || c.domain === '.' + HOST) && !SKIP_COOKIE.test(c.name)
  );
}

const cookieUrl = (c) => 'https://' + c.domain.replace(/^\./, '') + c.path;

// Which saved account the browser is signed in as right now (null if none).
async function identify() {
  const st = await getState();
  const cur = await chrome.cookies.get({ url: ORIGIN, name: SESSION_COOKIE });
  if (!cur) return null;
  for (const [name, acc] of Object.entries(st.accounts)) {
    if (acc.cookies.some((k) => k.name === SESSION_COOKIE && k.value === cur.value)) return name;
  }
  // Session cookie changed (fresh sign-in): fall back to asking GitLab.
  const user = await whoami();
  if (user) {
    for (const [name, acc] of Object.entries(st.accounts)) {
      if (name === user || acc.username === user) return name;
    }
  }
  return null;
}

async function snapshot(name, username) {
  const st = await getState();
  const prev = st.accounts[name] || {};
  st.accounts[name] = {
    username: username || prev.username || name,
    cookies: await accountCookies(),
    savedAt: Date.now(),
  };
  await chrome.storage.local.set({ accounts: st.accounts });
}

// The account signed in now, saved on its own if it is new: its name; null when signed out or
// when it is one the user removed; undefined when GitLab cannot be asked. Call inside locked().
async function rememberSignedIn() {
  const cur = await identify();
  const st = await getState();
  if (cur) {
    // Signed in to a saved account again (GitLab gave it a new session): keep the new session.
    const c = await chrome.cookies.get({ url: ORIGIN, name: SESSION_COOKIE });
    const kept = st.accounts[cur].cookies.some((k) => k.name === SESSION_COOKIE && k.value === (c && c.value));
    if (c && !kept) await snapshot(cur);
    return cur;
  }
  const user = await whoami();
  if (!user) return user;
  if (st.removed.includes(user) && !st.awaitingNew) return null; // removed stays removed
  await snapshot(user, user);
  await chrome.storage.local.set({ awaitingNew: false, removed: st.removed.filter((u) => u !== user) });
  await setActive(user);
  return user;
}

async function clearCookies() {
  for (const c of await accountCookies()) {
    const d = { url: cookieUrl(c), name: c.name };
    if (c.partitionKey) d.partitionKey = c.partitionKey;
    try { await chrome.cookies.remove(d); } catch {}
  }
}

async function restore(name) {
  const st = await getState();
  const acc = st.accounts[name];
  if (!acc) return;
  const now = Date.now() / 1000;
  for (const c of acc.cookies) {
    if (!c.session && c.expirationDate && c.expirationDate < now) continue;
    const d = {
      url: cookieUrl(c), name: c.name, value: c.value, path: c.path,
      secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
    };
    if (!c.hostOnly) d.domain = c.domain;
    if (!c.session && c.expirationDate) d.expirationDate = c.expirationDate;
    if (c.partitionKey) d.partitionKey = c.partitionKey;
    try { await chrome.cookies.set(d); } catch {}
  }
}

// Two letters for the badge. When another saved account starts with the same
// two, show what tells them apart: alex-home (vs alex-work) → HO, maria (vs mark) → MI.
function badgeText(name, names) {
  const mine = name.slice(0, 2).toUpperCase();
  const letters = (s) => s.replace(/[^a-z0-9]/gi, '');
  const a = name.toLowerCase();
  let shared = 0; // how far this name runs alike with a look-alike account
  for (const other of names) {
    const b = other.toLowerCase();
    if (b === a || other.slice(0, 2).toUpperCase() !== mine) continue;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    shared = Math.max(shared, i);
  }
  const rest = letters(name.slice(shared));
  if (!shared || !rest) return mine;
  // The difference starts a new word (alex-|home, team|2, John|Work): show that word.
  const prev = name[shared - 1], next = name[shared];
  const newWord = /[^a-z0-9]/i.test(prev + next) || /\d/.test(prev) !== /\d/.test(next) ||
    (/[a-z]/.test(prev) && /[A-Z]/.test(next));
  // Otherwise it starts mid-word (mar|ia): keep the first letter, add the one that differs.
  return (newWord ? rest.slice(0, 2) : letters(name)[0] + rest[0]).toUpperCase();
}

async function showBadge() {
  const { active, accounts } = await getState();
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#2f2f35' });
    await chrome.action.setBadgeText({ text: active ? badgeText(active, Object.keys(accounts)) : '' });
    await chrome.action.setTitle({ title: active ? 'GitLab: ' + active : 'Auto Account for GitLab' });
  } catch {}
}

async function setActive(name) {
  await chrome.storage.local.set({ active: name });
  await showBadge();
}

function switchTo(name) {
  return locked(async () => {
    const st = await getState();
    if (!st.accounts[name]) return false;
    const cur = await identify();
    if (cur === name) { await setActive(name); return true; }
    if (cur) await snapshot(cur); // keep the outgoing session fresh
    await clearCookies();
    await restore(name);
    await setActive(name);
    return true;
  });
}

// --- A link whose namespace already has a rule: switch before it loads -------
async function switchForRule(d) {
  const ns = namespaceOf(d.url);
  if (!ns) return;
  const st = await getState();
  const target = st.rules[ns];
  if (!target || !st.accounts[target] || st.active === target) return;
  if ((await pausedUntil()) || !mayReload(d.tabId)) return;
  if (await switchTo(target)) chrome.tabs.update(d.tabId, { url: d.url });
}

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId >= 0 && d.method === 'GET') switchForRule(d);
  },
  { urls: [ORIGIN + '/*'], types: ['main_frame'] }
);

// --- A page that answers 404: try the other accounts, remember what works ----
async function handle404(d) {
  const ns = namespaceOf(d.url);
  if (!ns) return;
  const st = await getState();
  const names = Object.keys(st.accounts);
  if (names.length < 2) return;
  if (await pausedUntil()) { pending.delete(d.tabId); return; }

  const me = await identify();
  if (me && me !== st.active) await setActive(me);
  if (st.rules[ns] && st.rules[ns] === me) { pending.delete(d.tabId); return; } // real 404

  let p = pending.get(d.tabId);
  if (!p || p.ns !== ns || Date.now() - p.t > 30000) {
    p = { ns, origin: me, tried: new Set(), switched: false, t: Date.now() };
    pending.set(d.tabId, p);
  }
  if (me) p.tried.add(me);

  const next = [st.rules[ns], ...names].find((n) => n && st.accounts[n] && !p.tried.has(n));
  if (!next) {
    // Nobody can open it: put the starting account back.
    pending.delete(d.tabId);
    if (p.origin && p.origin !== me) await switchTo(p.origin);
    return;
  }
  if (!mayReload(d.tabId)) { pending.delete(d.tabId); return; }
  p.tried.add(next);
  p.switched = true;
  if (await switchTo(next)) chrome.tabs.update(d.tabId, { url: d.url });
}

async function handleSuccess(d) {
  // Whoever signs in to GitLab here is remembered, with no click in the menu.
  if (!new URL(d.url).pathname.startsWith('/users/')) {
    await locked(async () => {
      const me = await rememberSignedIn();
      if (me) await addRecent(d.url, me);
    });
  }

  const p = pending.get(d.tabId);
  if (!p) return;
  pending.delete(d.tabId);
  if (!p.switched || namespaceOf(d.url) !== p.ns) return;
  const me = await identify();
  if (!me) return;
  const fresh = await getState();
  fresh.rules[p.ns] = me;
  await chrome.storage.local.set({ rules: fresh.rules });
}

chrome.webRequest.onCompleted.addListener(
  (d) => {
    if (d.tabId < 0 || d.method !== 'GET') return;
    if (d.statusCode === 404) handle404(d);
    else if (d.statusCode >= 200 && d.statusCode < 300) handleSuccess(d);
  },
  { urls: [ORIGIN + '/*'], types: ['main_frame'] }
);

// Any 429 from gitlab.com, from a page or a request inside it, pauses the extension.
chrome.webRequest.onCompleted.addListener(
  (d) => {
    if (d.statusCode !== 429) return;
    const h = (d.responseHeaders || []).find((x) => x.name.toLowerCase() === 'retry-after');
    pause(h && h.value);
  },
  { urls: [ORIGIN + '/*'] },
  ['responseHeaders']
);

chrome.tabs.onRemoved.addListener((id) => { pending.delete(id); reloads.delete(id); });

// --- Popup commands ---------------------------------------------------------
const commands = {
  // quick: answer from what is saved, so the popup fills at once. The full answer
  // asks GitLab who is signed in, which takes a network round trip.
  async state({ url, quick }) {
    const before = await getState();
    // The full answer first remembers a signed-in account the extension has not seen yet.
    const me = quick ? null : (await locked(rememberSignedIn)) || null;
    const st = quick ? before : await getState();
    const saved = {
      awaitingNew: st.awaitingNew,
      accounts: Object.entries(st.accounts).map(([name, a]) => ({ name, savedAt: a.savedAt })),
      rules: st.rules,
      recent: st.recent.filter((r) => st.accounts[r.account]),
      here: url ? namespaceOf(url) : null, // group of the tab the popup was opened on
      paused: await pausedUntil(), // when GitLab asked to slow down: time it ends
    };
    if (quick) return { ...saved, quick: true, active: st.active };
    // While paused GitLab cannot be asked, so an unknown session keeps the saved active account.
    const active = me === null && saved.paused ? before.active : me;
    if (active !== st.active) await setActive(active);
    const user = await whoami(); // null: signed out; undefined: unknown (paused or offline)
    // Refresh the saved session without making the popup wait. Check again inside the lock:
    // a link clicked meanwhile may have switched accounts, and that session is not `me`'s.
    if (me && user) locked(async () => { if ((await identify()) === me) await snapshot(me); });
    return { ...saved, paused: await pausedUntil(), // the check itself may just have paused us
      active, signedOut: Boolean(active) && user === null,
      removedUser: !active && user && st.removed.includes(user) ? user : null };
  },
  // Brings back an account the user removed while it is signed in.
  async remember() {
    await chrome.storage.local.set({ awaitingNew: true });
    const name = await locked(rememberSignedIn);
    if (!name) await chrome.storage.local.set({ awaitingNew: false });
    return { ok: Boolean(name) };
  },
  async addAnother() {
    const r = await locked(async () => {
      // A sign-in not saved yet is saved first, or clearing would sign it out for good.
      const cur = await rememberSignedIn();
      if (cur === undefined && (await chrome.cookies.get({ url: ORIGIN, name: SESSION_COOKIE }))) {
        return { unknown: true }; // GitLab cannot be asked now: leave the session be
      }
      if (cur) await snapshot(cur); // keep the outgoing session fresh
      await clearCookies(); // local only — the saved sessions stay valid
      await chrome.storage.local.set({ awaitingNew: true });
      await setActive(null);
      return { ok: true };
    });
    if (r.ok) await chrome.tabs.create({ url: ORIGIN + '/users/sign_in' });
    return r;
  },
  // A recent project opens with the account it needs: its group's rule, else the one that opened it.
  async open({ path }) {
    const st = await getState();
    const item = st.recent.find((r) => r.path === path);
    if (!item) return { ok: false };
    const target = st.rules[namespaceOf(ORIGIN + '/' + path)] || item.account;
    if (st.accounts[target]) await switchTo(target); // checks who is signed in now; no-op if it is them
    await chrome.tabs.create({ url: ORIGIN + '/' + path });
    return { ok: true };
  },
  async forget({ path }) {
    const { recent } = await getState();
    await chrome.storage.local.set({ recent: recent.filter((r) => r.path !== path) });
    return { ok: true };
  },
  async switch({ name }) {
    const ok = await switchTo(name);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (ok && tab && tab.url && tab.url.startsWith(ORIGIN)) chrome.tabs.reload(tab.id);
    return { ok };
  },
  async remove({ name }) {
    const st = await getState();
    const user = (st.accounts[name] || {}).username || name;
    delete st.accounts[name];
    for (const [ns, acc] of Object.entries(st.rules)) if (acc === name) delete st.rules[ns];
    // Removed means removed: it is not saved again just because it is still signed in.
    const removed = st.removed.includes(user) ? st.removed : [...st.removed, user];
    const recent = st.recent.filter((r) => r.account !== name);
    await chrome.storage.local.set({ accounts: st.accounts, rules: st.rules, removed, recent });
    if (st.active === name) await setActive(null);
    await showBadge();
    return { ok: true };
  },
  async setRule({ ns, name }) {
    // Takes "acme", "gitlab.com/acme" or a whole link; the rule is for its first part.
    const path = (ns || '').trim().replace(/^https?:\/\//i, '').replace(/^(www\.)?gitlab\.com(\/|$)/i, '');
    const key = namespaceOf(ORIGIN + '/' + path.replace(/^\/+/, ''));
    if (!key) return { ok: false };
    const st = await getState();
    st.rules[key] = name;
    await chrome.storage.local.set({ rules: st.rules });
    return { ok: true };
  },
  async deleteRule({ ns }) {
    const st = await getState();
    delete st.rules[ns];
    await chrome.storage.local.set({ rules: st.rules });
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const fn = commands[msg && msg.type];
  if (!fn) return false;
  fn(msg).then(reply, (e) => reply({ error: String(e) }));
  return true;
});

// Restore the badge when the browser starts.
showBadge();
