// Auto Account & MR Alerts for GitLab — keeps one saved session per gitlab.com account and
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
  chrome.storage.local.get({ accounts: {}, rules: {}, active: null, awaitingNew: false, removed: [], recent: [], mergeRequests: [], folded: [] });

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

async function addRecent(url, account, at = Date.now()) {
  const path = projectOf(url);
  if (!path) return;
  const { recent } = await getState();
  const rest = recent.filter((r) => r.path.toLowerCase() !== path.toLowerCase());
  const next = [...rest, { path, account, at }].sort((a, b) => b.at - a.at);
  await chrome.storage.local.set({ recent: next.slice(0, RECENT_MAX) });
}

// The merge request a page shows: { project: 'acme/web-app', iid: 12 } for gitlab.com/acme/web-app/-/merge_requests/12/diffs.
function mrOf(urlStr) {
  const project = projectOf(urlStr);
  if (!project) return null;
  const parts = new URL(urlStr).pathname.split('/').filter(Boolean);
  const dash = parts.indexOf('-');
  const iid = dash >= 0 && parts[dash + 1] === 'merge_requests' ? Number(parts[dash + 2]) : 0;
  return iid > 0 ? { project, iid } : null;
}

// The merge requests opened here (GitLab opens one's page as soon as it is created), newest first,
// each with the account that opened it and, once GitLab was asked, where it stands.
// An open one stays until it is merged or closed. A finished one stays until its result has been seen
// in the menu, then one more day (from the last time it was opened, if later); never seen, a week after it
// finished (or was last opened); or until ✕.
const MR_KEEP = 30;
const MR_SEEN_MS = 86400000;
const MR_UNSEEN_MS = 7 * 86400000;
const MR_TTL_MS = 60000; // at most once a minute per account when the menu opens
const MR_EVERY_MIN = 5; // and every 5 minutes in the background, while one is still open
const GOOD_NEWS = ['approved', 'merged'];
const NEEDS_YOU = ['changes', 'reviewed', 'conflict', 'closed'];

const sameMr = (a, b) => a.iid === b.iid && a.project.toLowerCase() === b.project.toLowerCase();
const mrGone = (m) => Boolean(m.finishedAt) && (m.seenDoneAt
  ? Date.now() - Math.max(m.seenDoneAt, m.at) > MR_SEEN_MS
  : Date.now() - Math.max(m.finishedAt, m.at) > MR_UNSEEN_MS);
// Still asked about: an open one, and a closed one while it is in the list, since it can be reopened. Merged is final.
const watched = (m) => !m.finishedAt || (m.status === 'closed' && !mrGone(m));
// The ones the menu shows: of saved accounts, and not gone yet.
const shownMrs = (st) => st.mergeRequests.filter((m) => st.accounts[m.account] && !mrGone(m));

async function addMr(url, account, at = Date.now()) {
  const mr = mrOf(url);
  if (!mr) return;
  const { mergeRequests: mrs } = await getState();
  const old = mrs.find((m) => sameMr(m, mr)) || {};
  const rest = mrs.filter((m) => !sameMr(m, mr) && !mrGone(m));
  const next = [...rest, { ...old, ...mr, account, at }].sort((a, b) => b.at - a.at);
  await chrome.storage.local.set({ mergeRequests: next.slice(0, MR_KEEP) });
  await scheduleChecks();
}

// Checks in the background only while there is an open merge request to follow, or a closed one in the list.
async function scheduleChecks() {
  const st = await getState();
  // One that has left the list is dropped from storage too, not kept until the list next changes.
  if (st.mergeRequests.some(mrGone)) await chrome.storage.local.set({ mergeRequests: st.mergeRequests.filter((m) => !mrGone(m)) });
  const follow = st.mergeRequests.some((m) => st.accounts[m.account] && watched(m));
  const set = await chrome.alarms.get('mrs');
  if (follow && !set) await chrome.alarms.create('mrs', { periodInMinutes: MR_EVERY_MIN });
  if (!follow && set) await chrome.alarms.clear('mrs');
}

// A page load can go unseen: the browser may not wake the extension in time, or GitLab may have asked us
// to slow down just then. So when the menu opens, open gitlab.com tabs that are not in the lists yet are
// added. Each tab and address only once, so ✕ is not undone by a tab that stays open.
async function addOpenTabs(me) {
  const { seenTabs = {} } = await chrome.storage.session.get('seenTabs');
  const st = await getState();
  const seen = {};
  for (const t of await chrome.tabs.query({ url: ORIGIN + '/*' })) {
    if (!t.url) continue;
    seen[t.id] = t.url;
    if (seenTabs[t.id] === t.url) continue;
    const account = st.rules[namespaceOf(t.url)] || me;
    const at = t.lastAccessed || Date.now();
    const project = projectOf(t.url), mr = mrOf(t.url);
    if (project && !st.recent.some((r) => r.path.toLowerCase() === project.toLowerCase())) await addRecent(t.url, account, at);
    if (mr && !st.mergeRequests.some((m) => sameMr(m, mr))) await addMr(t.url, account, at);
  }
  await chrome.storage.session.set({ seenTabs: seen });
}

async function markSeen(tabId, url) {
  const { seenTabs = {} } = await chrome.storage.session.get('seenTabs');
  await chrome.storage.session.set({ seenTabs: { ...seenTabs, [tabId]: url } });
}

async function api(path) {
  const r = await fetch(ORIGIN + '/api/v4/' + path, { credentials: 'include', cache: 'no-store' });
  if (r.status === 429) { await pause(r.headers.get('Retry-After')); throw Object.assign(new Error('429'), { paused: true }); }
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

// One word for where a merge request stands, as its author sees it.
function mrStatus(m, reviewers, approved) {
  if (m.state === 'merged' || m.state === 'closed') return m.state;
  if (m.draft) return 'draft';
  if (m.has_conflicts) return 'conflict';
  const seen = new Set(reviewers.map((r) => r.state));
  if (seen.has('requested_changes')) return 'changes';
  if (approved || seen.has('approved')) return 'approved';
  if (seen.has('reviewed')) return 'reviewed';
  return 'waiting';
}

// Approved, as its notes (newest first) tell: anyone may approve, not only a reviewer, and a reviewer's
// state shows only that reviewer's own approval. GitLab writes these notes in English.
function approvedIn(notes) {
  const last = notes.find((x) => x.system && /^(un)?approved this merge request/.test(x.body));
  return Boolean(last && last.body.startsWith('approved'));
}

// A person as the menu names them: the first word of their GitLab name, "Mark" for "mark smith".
function firstName(user) {
  const name = (user.name || user.username).split(' ')[0];
  return name[0].toUpperCase() + name.slice(1);
}

// What others did on it after the note seen last, as GitLab words it, cut short: "Mark commented",
// "Mark approved", "Mark added 1 commit", "Mark changed title". The newest leads; the account's own notes
// are not news to it. A comment, or an approval taken back, needs the author.
function othersDid(notes, after, me) {
  const fresh = notes.filter((x) => x.id > after && x.author.username !== me);
  if (!fresh.length) return null;
  const x = fresh[0];
  const what = !x.system ? 'commented'
    : x.body.split('\n')[0].replace(/<[^>]*>/g, '').split(' from ')[0].replace(' this merge request', '').trim();
  return { text: firstName(x.author) + ' ' + what, count: fresh.length,
    needs: fresh.some((y) => !y.system || y.body.startsWith('unapproved')) };
}

// News not seen yet adds up: the newest leads, the count grows, and it needs the author if any of it does.
const addUp = (old, did) => (old ? { ...did, count: old.count + did.count, needs: old.needs || did.needs } : did);

// Asks GitLab where the signed-in account's open merge requests, and closed ones still listed, stand: true when one changed.
// One request per project, plus the reviewers and the newest notes of each open one; never while GitLab
// asked us to slow down.
// At most once a minute, unless one was never asked about yet.
async function refreshMrs(account) {
  const { mrsAsked = {} } = await chrome.storage.session.get('mrsAsked');
  const todo = (await getState()).mergeRequests.filter((m) => m.account === account && watched(m));
  if (!todo.length || (await pausedUntil())) return false;
  if (Date.now() - (mrsAsked[account] || 0) < MR_TTL_MS && todo.every((m) => m.checkedAt)) return false;
  await chrome.storage.session.set({ mrsAsked: { ...mrsAsked, [account]: Date.now() } });
  const found = [];
  for (const project of new Set(todo.map((m) => m.project))) {
    const id = encodeURIComponent(project);
    const iids = todo.filter((m) => m.project === project).map((m) => 'iids[]=' + m.iid).join('&');
    try {
      for (const m of await api(`projects/${id}/merge_requests?${iids}&per_page=100`)) {
        const open = m.state === 'opened';
        const done = m.state === 'merged' || m.state === 'closed';
        const asked = open && !m.draft && !m.has_conflicts;
        const reviewers = asked
          ? await api(`projects/${id}/merge_requests/${m.iid}/reviewers`).catch((e) => { if (e.paused) throw e; return []; })
          : [];
        const was = todo.find((t) => sameMr(t, { project, iid: m.iid })) || {};
        // Closed, merged or reopened since it was last asked about (the first answer aside).
        const moved = Boolean(was.status) && done !== Boolean(was.finishedAt);
        // Its newest notes: comments, approvals, commits, by anyone (20 are plenty between two checks); of one
        // just closed too, since the reason is often written just before.
        const notes = open || (moved && m.state === 'closed')
          ? await api(`projects/${id}/merge_requests/${m.iid}/notes?sort=desc&order_by=created_at&per_page=20`)
            .catch((e) => { if (e.paused) throw e; return null; })
          : null;
        // Without an answer about its notes, an approval seen before still stands.
        const approved = notes ? approvedIn(notes) : was.status === 'approved';
        // Who closed, merged or reopened it: GitLab keeps this apart from the notes, as state events.
        const state = moved
          ? await api(`projects/${id}/merge_requests/${m.iid}/resource_state_events?per_page=100`)
            .then((events) => events.sort((a, b) => b.id - a.id)[0]).catch((e) => { if (e.paused) throw e; return null; })
          : null;
        found.push({ project, iid: m.iid, title: m.title, target: m.target_branch, status: mrStatus(m, reviewers, approved),
          finishedAt: done ? Date.parse(m.merged_at || m.closed_at || m.updated_at) : 0, notes, moved: state });
      }
    } catch (e) {
      if (e.paused) return false; // one project GitLab won't answer for does not stop the others
    }
  }
  // The answer belongs to the account only if it is still the one signed in.
  if ((await identify()) !== account) return false;
  const { mergeRequests: mrs, accounts } = await getState();
  const me = (accounts[account] || {}).username || account;
  const checkedAt = Date.now();
  let changed = false;
  const next = mrs.map((m) => {
    if (m.account !== account || !todo.some((t) => sameMr(t, m))) return m;
    const f = found.find((x) => sameMr(x, m));
    if (!f) return { ...m, checkedAt }; // asked, so not asked again at once; it keeps what it had
    const n = { ...m, title: f.title, target: f.target, status: f.status, finishedAt: f.finishedAt, checkedAt };
    if (!n.finishedAt) delete n.seenDoneAt; // reopened: it stays in the list again
    if (['title', 'target', 'status', 'finishedAt'].some((k) => n[k] !== m[k])) changed = true;
    // News: it moved on since GitLab was last asked (the first answer, for one just opened, is not news).
    let fresh = false;
    if (m.status && n.status !== m.status && [...GOOD_NEWS, ...NEEDS_YOU].includes(n.status)) n.news = fresh = true;
    // News too: anything someone else did on it. The first answer only marks the newest note.
    if (f.notes) {
      n.noteId = f.notes.reduce((top, x) => Math.max(top, x.id), m.noteId || 0);
      const did = m.noteId === undefined ? null : othersDid(f.notes, m.noteId, me);
      if (did) {
        n.did = addUp(n.did, did);
        n.news = changed = fresh = true;
      }
    }
    // Closed, merged or reopened: by someone else, news that says who; by the account itself, not news to it.
    if (f.moved && f.moved.user) {
      if (f.moved.user.username !== me) {
        n.did = addUp(n.did, { text: `${firstName(f.moved.user)} ${f.moved.state}`, count: 1, needs: f.moved.state === 'closed' });
        n.news = changed = fresh = true;
      } else if (!m.news && !n.did) delete n.news;
    }
    // When it last moved: with the last visit, it decides its place in the menu, the newest first.
    if (fresh) n.newsAt = checkedAt;
    return n;
  });
  await chrome.storage.local.set({ mergeRequests: next.filter((m) => !mrGone(m)) });
  await showBadge();
  await scheduleChecks();
  return changed;
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'mrs') return;
  const me = await identify(); // nobody, while GitLab has us paused and the session is unknown
  if (me) await refreshMrs(me);
  await scheduleChecks();
});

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

// The badge: on how many merge requests something happened since the menu was last opened (green: approved or merged;
// orange: one needs you, a comment too), else the letters of the account in use.
async function showBadge() {
  const { active, accounts, mergeRequests } = await getState();
  const news = mergeRequests.filter((m) => m.news && accounts[m.account]);
  const needsYou = news.some((m) => NEEDS_YOU.includes(m.status) || (m.did && m.did.needs));
  const who = active ? 'GitLab: ' + active : 'Auto Account & MR Alerts for GitLab';
  try {
    await chrome.action.setBadgeBackgroundColor({ color: !news.length ? '#2f2f35' : needsYou ? '#b45f06' : '#2e7d32' });
    await chrome.action.setBadgeText({ text: news.length ? String(news.length) : active ? badgeText(active, Object.keys(accounts)) : '' });
    await chrome.action.setTitle({ title: news.length ? `Something new on ${news.length} merge request${news.length > 1 ? 's' : ''}` : who });
  } catch {}
}

async function setActive(name) {
  await chrome.storage.local.set({ active: name });
  if (name) await endAdding(); // an account is in use again: no longer waiting for a new one
  await showBadge();
}

// --- Waiting for a new account's sign-in ----------------------------------------
// "+ Add another account" signs the browser out and opens GitLab's sign-in in a tab (`adding`: that tab, the
// account it came from). The wait ends when an account is in use again, the new one or a saved one; when
// the user cancels it; or when its tab closes, which puts back the account it came from.
async function endAdding() {
  if ((await chrome.storage.local.get('awaitingNew')).awaitingNew) await chrome.storage.local.set({ awaitingNew: false });
  await chrome.storage.session.remove('adding');
}

// Ends a wait with no new account: back to the account it came from. With tabId, only the wait of that tab.
async function cancelAdding(tabId) {
  const { adding } = await chrome.storage.session.get('adding');
  if (tabId !== undefined && (!adding || adding.tabId !== tabId)) return null;
  await chrome.storage.session.remove('adding');
  if (!(await chrome.storage.local.get('awaitingNew')).awaitingNew) return null;
  await chrome.storage.local.set({ awaitingNew: false });
  if (adding && adding.back) await chrome.storage.session.remove('returnTo');
  if (adding && adding.from) await switchTo(adding.from);
  return adding || {};
}

// A wait whose tab is gone (closed while the extension slept, or the browser restarted) is over.
async function dropStaleAdding() {
  if (!(await chrome.storage.local.get('awaitingNew')).awaitingNew) return;
  const { adding } = await chrome.storage.session.get('adding');
  if (adding && (await chrome.tabs.get(adding.tabId).catch(() => null))) return;
  await cancelAdding();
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
  // The page is being retried with another account because the rule's own failed: let it.
  const p = pending.get(d.tabId);
  if (p && p.switched && p.ns === ns && Date.now() - p.t < 30000) return;
  if ((await pausedUntil()) || !mayReload(d.tabId)) return;
  if (await switchTo(target)) chrome.tabs.update(d.tabId, { url: d.url });
}

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId < 0 || d.method !== 'GET') return;
    clearStuck(d.tabId);
    switchForRule(d);
  },
  { urls: [ORIGIN + '/*'], types: ['main_frame'] }
);

// --- A page none of the saved accounts can open: the icon says so on that tab, and the menu offers to add
// the account that can. Once it is added, the page opens again and its group is remembered for it.
async function markStuck(tabId, url) {
  const { stuckTabs = {} } = await chrome.storage.session.get('stuckTabs');
  await chrome.storage.session.set({ stuckTabs: { ...stuckTabs, [tabId]: url } });
  await showStuck(tabId);
}

// The tab's own "?" and what the icon says over it. The browser drops both once the tab's next page loads.
const STUCK_TITLE = 'No saved account can open this page';
async function showStuck(tabId) {
  try {
    await chrome.action.setBadgeText({ tabId, text: '?' });
    await chrome.action.setTitle({ tabId, title: STUCK_TITLE });
  } catch {}
}

async function clearStuck(tabId) {
  const { stuckTabs = {} } = await chrome.storage.session.get('stuckTabs');
  if (!(tabId in stuckTabs)) return;
  delete stuckTabs[tabId];
  await chrome.storage.session.set({ stuckTabs });
  try {
    await chrome.action.setBadgeText({ tabId, text: null });
    await chrome.action.setTitle({ tabId, title: await chrome.action.getTitle({}) });
  } catch {}
}

// The browser wipes a tab's own badge once its page has loaded, which can be after the 404 was seen: so the
// "?" is put back when the page is complete.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== 'complete') return;
  const { stuckTabs = {} } = await chrome.storage.session.get('stuckTabs');
  if (tabId in stuckTabs) await showStuck(tabId);
});

// Back from adding an account for a page none could open: open that page with it. True when it did.
async function returnAfterAdding(tabId, me) {
  const { returnTo } = await chrome.storage.session.get('returnTo');
  if (!returnTo || returnTo.tabId !== tabId || me === returnTo.from) return false;
  await chrome.storage.session.remove('returnTo');
  // As if a 404 had switched to it: the page's success then remembers its group for this account.
  pending.set(tabId, { ns: namespaceOf(returnTo.url), origin: returnTo.from, tried: new Set([returnTo.from, me]), switched: true, t: Date.now() });
  await chrome.tabs.update(tabId, { url: returnTo.url });
  return true;
}

// --- A page that answers 404: try the other accounts, remember what works ----
// Also when the group's remembered account fails: access changes, and whichever account opens it now
// becomes the group's account.
async function handle404(d) {
  const ns = namespaceOf(d.url);
  if (!ns) return;
  const st = await getState();
  const names = Object.keys(st.accounts);
  if (await pausedUntil()) { pending.delete(d.tabId); return; }
  if (names.length === 1) { await markStuck(d.tabId, d.url); return; } // no other account to try
  if (names.length < 2) return;

  const me = await identify();
  if (me && me !== st.active) await setActive(me);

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
    await markStuck(d.tabId, d.url);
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
    const as = await locked(async () => {
      const me = await rememberSignedIn();
      // undefined: GitLab cannot be asked now (it asked us to slow down), so the page is the account in use's.
      const who = me === undefined && (await chrome.cookies.get({ url: ORIGIN, name: SESSION_COOKIE }))
        ? (await getState()).active : me;
      if (who) { await addRecent(d.url, who); await addMr(d.url, who); await markSeen(d.tabId, d.url); }
      return who;
    });
    if (as && (await returnAfterAdding(d.tabId, as))) return;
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
    // A 404 is not listed later from its open tab either: nobody opened that page.
    if (d.statusCode === 404) { markSeen(d.tabId, d.url); handle404(d); }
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

chrome.tabs.onRemoved.addListener((id) => { pending.delete(id); reloads.delete(id); clearStuck(id); cancelAdding(id); });

// Opens a gitlab.com address with the account it needs: its group's rule, else `account`.
async function openAs(url, account) {
  const st = await getState();
  const target = st.rules[namespaceOf(url)] || account;
  if (st.accounts[target]) await switchTo(target); // checks who is signed in now; no-op if it is them
  await chrome.tabs.create({ url });
}

// GitLab's home, where the account in use shows itself: a home tab already open in the window comes
// forward and loads again; else a new one opens.
async function showHome(windowId) {
  const isHome = (t) => { const path = new URL(t.url).pathname; return path === '/' || path.startsWith('/dashboard'); };
  const home = (await chrome.tabs.query({ url: ORIGIN + '/*', ...(windowId !== undefined && { windowId }) })).find(isHome);
  if (home) await chrome.tabs.update(home.id, { active: true, url: ORIGIN + '/' });
  else await chrome.tabs.create({ url: ORIGIN + '/', ...(windowId !== undefined && { windowId }) });
}

// --- Popup commands ---------------------------------------------------------
const commands = {
  // quick: answer from what is saved, so the popup fills at once. The full answer
  // asks GitLab who is signed in, which takes a network round trip.
  async state({ tabId, quick }) {
    await dropStaleAdding();
    const before = await getState();
    // The full answer first remembers a signed-in account the extension has not seen yet.
    const me = quick ? null : (await locked(rememberSignedIn)) || null;
    // While paused GitLab cannot be asked, so an unknown session keeps the saved active account.
    const active = me === null && (await pausedUntil()) ? before.active : me;
    if (!quick && active) await locked(() => addOpenTabs(active));
    const st = quick ? before : await getState();
    const saved = {
      adding: st.awaitingNew, // waiting for a new account's sign-in
      accounts: Object.entries(st.accounts).map(([name, a]) => ({ name, savedAt: a.savedAt })),
      recent: st.recent.filter((r) => st.accounts[r.account]),
      mrs: shownMrs(st),
      stuck: tabId >= 0 && tabId in (((await chrome.storage.session.get('stuckTabs')).stuckTabs) || {}),
      checkedAt: ((await chrome.storage.session.get('mrsAsked')).mrsAsked || {})[st.active] || 0,
      folded: st.folded, // projects whose merge requests are folded away in the menu
      tipsClosed: (await chrome.storage.local.get('tipsClosed')).tipsClosed || [],
      paused: await pausedUntil(), // when GitLab asked to slow down: time it ends
    };
    if (quick) return { ...saved, quick: true, active: st.active };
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
  // With returnTo (from a page none of the accounts could open), that tab signs in, then opens the page again.
  async addAnother({ returnTo, tabId } = {}) {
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
      return { ok: true, from: cur };
    });
    if (!r.ok) return r;
    if (returnTo && tabId >= 0) {
      await chrome.storage.session.set({ returnTo: { url: returnTo, tabId, from: r.from }, adding: { tabId, from: r.from, back: returnTo } });
      await chrome.tabs.update(tabId, { url: ORIGIN + '/users/sign_in' });
    } else {
      const tab = await chrome.tabs.create({ url: ORIGIN + '/users/sign_in' });
      await chrome.storage.session.set({ adding: { tabId: tab.id, from: r.from, made: true } });
    }
    return r;
  },
  // Cancel in the menu: back to the account it came from; the sign-in tab closes, or goes back to its page.
  async cancelAdding() {
    const adding = await cancelAdding();
    if (adding && adding.made) await chrome.tabs.remove(adding.tabId).catch(() => {});
    else if (adding && adding.back) await chrome.tabs.update(adding.tabId, { url: adding.back }).catch(() => {});
    return { ok: true };
  },
  // A tip's ✕: closed for good.
  async closeTip({ tip }) {
    const { tipsClosed = [] } = await chrome.storage.local.get('tipsClosed');
    if (!tipsClosed.includes(tip)) await chrome.storage.local.set({ tipsClosed: [...tipsClosed, tip] });
    return { ok: true };
  },
  // A click on the waiting slot: to the sign-in tab.
  async showAdding() {
    const { adding } = await chrome.storage.session.get('adding');
    const tab = adding && (await chrome.tabs.update(adding.tabId, { active: true }).catch(() => null));
    if (tab) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return { ok: Boolean(tab) };
  },
  // A recent project opens with the account it needs: its group's rule, else the one that opened it.
  async open({ path }) {
    const st = await getState();
    const item = st.recent.find((r) => r.path === path) || st.mergeRequests.find((m) => m.project === path);
    if (!item) return { ok: false };
    await openAs(ORIGIN + '/' + path, item.account);
    return { ok: true };
  },
  // ✕ on a project: it leaves the list with its merge requests.
  async forget({ path }) {
    const { recent, mergeRequests: mrs, folded } = await getState();
    const other = (p) => p.toLowerCase() !== path.toLowerCase();
    await chrome.storage.local.set({ recent: recent.filter((r) => other(r.path)),
      mergeRequests: mrs.filter((m) => other(m.project)), folded: folded.filter(other) });
    await showBadge();
    await scheduleChecks();
    return { ok: true };
  },
  // The arrow before a project folds its merge requests away, or opens them again.
  async fold({ path }) {
    const { recent, mergeRequests: mrs, folded } = await getState();
    const key = path.toLowerCase();
    const listed = (p) => recent.some((r) => r.path.toLowerCase() === p) || mrs.some((m) => m.project.toLowerCase() === p);
    const rest = folded.filter((p) => p !== key && listed(p)); // a project gone from the list is not kept
    await chrome.storage.local.set({ folded: folded.includes(key) ? rest : [...rest, key] });
    return { ok: true };
  },
  // Asks GitLab again where the merge requests stand (the menu calls this on opening).
  async mergeRequests() {
    const me = await identify();
    const changed = me ? await refreshMrs(me) : false;
    const checkedAt = ((await chrome.storage.session.get('mrsAsked')).mrsAsked || {})[me] || 0;
    return { changed, mrs: shownMrs(await getState()), checkedAt };
  },
  async openMr({ project, iid }) {
    const item = (await getState()).mergeRequests.find((m) => sameMr(m, { project, iid }));
    if (!item) return { ok: false };
    await openAs(`${ORIGIN}/${item.project}/-/merge_requests/${item.iid}`, item.account);
    return { ok: true };
  },
  async forgetMr({ project, iid }) {
    const { mergeRequests: mrs } = await getState();
    await chrome.storage.local.set({ mergeRequests: mrs.filter((m) => !sameMr(m, { project, iid })) });
    await showBadge();
    await scheduleChecks();
    return { ok: true };
  },
  // The menu showed these merge requests: their news is seen, and a finished one starts its last day.
  async seen({ shown = [] }) {
    const { mergeRequests: mrs } = await getState();
    const now = Date.now();
    const next = mrs.map((m) => {
      if (!shown.some((x) => sameMr(x, m))) return m;
      const { news, did, ...rest } = m;
      return m.finishedAt && !m.seenDoneAt ? { ...rest, seenDoneAt: now } : rest;
    });
    await chrome.storage.local.set({ mergeRequests: next });
    await showBadge();
    return { ok: true };
  },
  // An account picked in the menu shows itself: on a GitLab page, that page opens again with it; elsewhere,
  // GitLab's home does. Picked on a group's page, it is remembered for that group, so the reload keeps it
  // (if it cannot open the page, the other accounts are tried, as for any 404).
  async switch({ name }) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const onGitlab = Boolean(tab && tab.url && tab.url.startsWith(ORIGIN + '/'));
    const ok = await switchTo(name);
    if (!ok) return { ok };
    const ns = onGitlab ? namespaceOf(tab.url) : null;
    if (ns) {
      const st = await getState();
      await chrome.storage.local.set({ rules: { ...st.rules, [ns]: name } });
    }
    if (onGitlab) await chrome.tabs.reload(tab.id);
    else await showHome(tab ? tab.windowId : undefined);
    return { ok, home: !onGitlab };
  },
  async remove({ name }) {
    const st = await getState();
    const user = (st.accounts[name] || {}).username || name;
    delete st.accounts[name];
    for (const [ns, acc] of Object.entries(st.rules)) if (acc === name) delete st.rules[ns];
    // Removed means removed: it is not saved again just because it is still signed in.
    const removed = st.removed.includes(user) ? st.removed : [...st.removed, user];
    const recent = st.recent.filter((r) => r.account !== name);
    const mrs = st.mergeRequests.filter((m) => m.account !== name);
    await chrome.storage.local.set({ accounts: st.accounts, rules: st.rules, removed, recent, mergeRequests: mrs });
    if (st.active === name) await setActive(null);
    await showBadge();
    await scheduleChecks();
    return { ok: true };
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const fn = commands[msg && msg.type];
  if (!fn) return false;
  fn(msg).then(reply, (e) => reply({ error: String(e) }));
  return true;
});

// Restore the badge, and the background check if one is to be followed, when the browser starts
// (a browser may drop alarms on restart; listening here wakes the worker at start-up to set it again).
chrome.runtime.onStartup.addListener(() => {});
showBadge();
scheduleChecks();
