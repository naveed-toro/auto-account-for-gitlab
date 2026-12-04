const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids);
  return n;
}

// Saved data first, so the popup fills at once; then GitLab's answer updates it.
let renderId = 0;

async function render() {
  const id = ++renderId;
  try {
    // The URL is readable only on gitlab.com tabs (host permission); elsewhere it is undefined.
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tab && tab.url;
    const tabId = tab ? tab.id : -1;
    const quick = answer(await send({ type: 'state', url, tabId, quick: true }));
    if (id === renderId) draw(quick);
    const full = answer(await send({ type: 'state', url, tabId }));
    if (id === renderId) draw(full);
    // Where the merge requests stand, asked of GitLab only now, so the menu never waits for it.
    const fresh = answer(await send({ type: 'mergeRequests' }));
    if (id === renderId && (fresh.changed || fresh.checkedAt !== full.checkedAt)) draw({ ...full, mrs: fresh.mrs, checkedAt: fresh.checkedAt });
    // What was on screen has been seen: its news, and the result of a finished one.
    if (id === renderId) await send({ type: 'seen', shown: [...document.querySelectorAll('.mrrow')].map((r) => ({ project: r.dataset.project, iid: Number(r.dataset.iid) })) });
  } catch (e) {
    // Said, not hidden: a menu that silently shows old data is worse than one that says what broke.
    $('note').replaceChildren(el('div', { className: 'note' }, el('b', {}, 'Something went wrong: '), String(e.message || e)));
  }
}

// The background's reply, or an error it reported.
function answer(r) {
  if (!r || r.error) throw new Error(r ? r.error : 'no answer from the extension');
  return r;
}

const MR_STATUS = {
  merged: 'Merged', approved: 'Approved', changes: 'Changes requested', conflict: 'Conflict',
  reviewed: 'Reviewed', waiting: 'Waiting for review', draft: 'Draft', closed: 'Closed',
};

function draw(s) {
  // Notice area: only GitLab's answer, not the quick one, tells who is signed in.
  const note = $('note');
  if (!s.quick) {
    note.replaceChildren();
    if (s.paused) {
      const at = new Date(s.paused).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const mins = Math.max(1, Math.ceil((s.paused - Date.now()) / 60000));
      note.append(el('div', { className: 'note' },
        el('b', {}, 'GitLab asked us to slow down.'),
        ` Automatic switching is paused until ${at} (about ${mins} min). Links still open with the account in use.`));
    } else if (s.removedUser) {
      note.append(
        el('div', { className: 'note' },
          el('div', {}, 'Signed in as ', el('b', {}, s.removedUser), ', which you removed from this list.'),
          el('button', { className: 'primary', onclick: () => act({ type: 'remember' }) }, 'Remember it again'))
      );
    } else if (s.awaitingNew) {
      note.append(el('div', { className: 'note' }, 'Sign in to the other account in the GitLab tab. It is saved automatically.'));
    } else if (s.signedOut) {
      note.append(el('div', { className: 'note' },
        el('b', {}, s.active), ' is signed out of GitLab. Sign in to it again; it is picked up on its own.'));
    } else if (s.stuck) {
      // The page in this tab answered 404 for every saved account: offer to add the one that can.
      note.append(el('div', { className: 'note' },
        el('b', {}, 'None of your saved accounts can open this page.'),
        el('div', {}, 'If another of your GitLab accounts can, add it: the page then opens with it.'),
        el('button', {
          className: 'primary', onclick: addForThisPage,
          title: "Opens GitLab's sign-in in this tab and keeps your saved accounts. Don't use GitLab's own Sign out link: it would end the saved sign-in.",
        }, '+ Add that account')));
    } else if (!s.accounts.length) {
      note.append(
        el('div', { className: 'note' },
          el('div', {}, 'Sign in to GitLab in this browser. Each account you sign in with is remembered on its own.'),
          el('button', { className: 'primary', onclick: openSignIn }, 'Open GitLab'))
      );
    }
  }

  // A second account is added once there is a first: one quiet line at the bottom, its why in the tooltip.
  // (Not while the note above offers the same for this page.)
  $('addAnother').hidden = !s.accounts.length || s.stuck;

  // Accounts
  const list = $('accounts');
  list.replaceChildren();
  for (const a of s.accounts) {
    const isActive = a.name === s.active;
    list.append(
      el('div', { className: 'row' + (isActive ? ' active' : '') },
        el('span', { className: 'name', title: a.name }, a.name),
        isActive
          ? el('span', { className: 'tag' }, s.signedOut ? 'signed out' : 'in use')
          : el('button', { onclick: () => act({ type: 'switch', name: a.name }) }, 'Use'),
        el('button', {
          className: 'x', title: 'Remove',
          onclick: () => act({ type: 'remove', name: a.name }),
        }, '✕'))
    );
  }

  // Recent projects: a shortcut to one's own work, each with the merge requests opened in it and where
  // they stand. Like folders and files: a project with merge requests opens and closes its list with a
  // click on its row, and ↗ opens the project; one without opens with a click. All with the account it needs.
  const several = s.accounts.length > 1;
  const groups = new Map(); // project, lower case -> { path, account, at, mrs }
  for (const r of s.recent || []) groups.set(r.path.toLowerCase(), { ...r, mrs: [] });
  for (const m of s.mrs || []) {
    const key = m.project.toLowerCase();
    if (!groups.has(key)) groups.set(key, { path: m.project, account: m.account, at: m.at, mrs: [] });
    const g = groups.get(key);
    g.mrs.push(m);
    g.at = Math.max(g.at, m.at);
  }
  // The five newest projects, and any older one that still has a merge request to follow.
  const projects = [...groups.values()].sort((a, b) => b.at - a.at).filter((g, i) => i < 5 || g.mrs.length);
  const anyMrs = projects.some((g) => g.mrs.length);
  // While one is still open, it says when GitLab was last asked: what it follows, and how fresh.
  const following = (s.mrs || []).some((m) => m.account === s.active && !m.finishedAt);
  $('checked').textContent = following && s.checkedAt ? 'checked ' + ago(s.checkedAt) : '';
  $('recentBox').hidden = !s.accounts.length;
  $('recentEmpty').hidden = Boolean(projects.length);
  $('recent').replaceChildren(...projects.map((g) => {
    const cut = g.path.lastIndexOf('/') + 1;
    const n = g.mrs.length;
    const open = !(s.folded || []).includes(g.path.toLowerCase());
    const address = 'https://gitlab.com/' + g.path;
    const openTitle = 'Open gitlab.com/' + g.path + (several ? ' as ' + g.account : '');
    const inner = [
      anyMrs ? el('span', { className: 'chev' + (n ? '' : ' none') }) : '',
      el('span', { className: 'path' }, el('span', { className: 'muted' }, g.path.slice(0, cut)), el('b', {}, g.path.slice(cut))),
      n && !open ? el('span', { className: 'count muted' + newsClass(g.mrs) }, n + (n === 1 ? ' merge request' : ' merge requests')) : '',
      several ? el('span', { className: 'acc muted' }, g.account) : '',
    ];
    const row = n
      ? el('button', {
        className: 'proj', ariaExpanded: String(open), title: (open ? 'Hide' : 'Show') + ' its merge requests',
        onclick: () => act({ type: 'fold', path: g.path }),
      }, ...inner)
      : el('a', { className: 'proj', href: address, title: openTitle, onclick: (e) => { e.preventDefault(); openProject(g.path); } }, ...inner);
    return el('div', { className: 'group' },
      el('div', { className: 'projrow' },
        row,
        n ? el('a', { className: 'go', href: address, title: openTitle, onclick: (e) => { e.preventDefault(); openProject(g.path); } }, '↗') : '',
        el('button', { className: 'x', title: 'Remove from this list', onclick: () => act({ type: 'forget', path: g.path }) }, '✕')),
      ...(open ? g.mrs.map(mrRow) : []));
  }));

  // Rules: sorted, so a removed rule's Undo bar sits where the rule was.
  const rules = $('rules');
  rules.replaceChildren();
  const entries = Object.entries(s.rules);
  if (removed && !(removed.ns in s.rules)) entries.push([removed.ns, removed.name, true]);
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  // With one account every link opens with it: rules start to matter at two.
  const twoAccounts = s.accounts.length >= 2;
  $('rulesBox').hidden = !twoAccounts && !entries.length;
  $('addRow').hidden = !twoAccounts;
  if (!entries.length) {
    rules.append(el('div', { className: 'muted' }, 'Nothing yet — learned automatically the first time a link opens.'));
  }
  for (const [ns, name, isRemoved] of entries) {
    if (isRemoved) {
      rules.append(
        el('div', { className: 'undo' },
          el('span', {}, 'Removed ', address(ns)),
          el('button', { onclick: undoRemove }, 'Undo'))
      );
      continue;
    }
    const here = ns === s.here;
    rules.append(
      el('div', { className: 'rule' + (here ? ' here' : '') },
        el('a', {
          className: 'open', href: 'https://gitlab.com/' + encodeURIComponent(ns),
          target: '_blank', title: 'Open gitlab.com/' + ns + ' as ' + name,
        },
          address(ns),
          el('span', { className: 'go', ariaHidden: 'true' }, '↗')),
        here ? el('span', { className: 'tag', title: 'The tab you are on is in this group' }, 'this page') : '',
        el('span', { className: 'muted' }, '→'),
        accountPicker(ns, name, s.accounts),
        el('button', { className: 'x', title: 'Remove', onclick: () => removeRule(ns, name) }, '✕'))
    );
  }

  const addSel = $('acc');
  const picked = addSel.value; // keep the user's choice when GitLab's answer redraws
  addSel.replaceChildren(...s.accounts.map((a) => el('option', { value: a.name }, a.name)));
  if (s.accounts.some((a) => a.name === picked)) addSel.value = picked;

  // Opened on a group with no rule yet: fill the add row with it and the account in use.
  if (!prefilled) {
    prefilled = true;
    if (s.here && !(s.here in s.rules) && !$('ns').value) {
      $('ns').value = 'gitlab.com/' + s.here;
      if (s.active) addSel.value = s.active;
    }
  }
}

// A merge request under its project: its title, where it stands, and the branch it goes to.
// News is green when it is good (approved, merged), orange when it needs you.
const NEEDS_YOU = ['changes', 'reviewed', 'conflict', 'closed'];
function newsClass(mrs) {
  const news = mrs.filter((m) => m.news);
  return !news.length ? '' : news.some((m) => NEEDS_YOU.includes(m.status)) ? ' news needs' : ' news good';
}

// A merge request under its project: its title, where it stands, and the branch it goes to. One that
// changed is lit up once; a finished one is quiet and says when it leaves the list.
function mrRow(m) {
  const ref = '!' + m.iid;
  const base = m.target ? `${ref} → ${m.target}` : ref;
  const left = m.finishedAt ? 86400000 - (Date.now() - Math.max(m.seenDoneAt || Date.now(), m.at)) : 0;
  const row = el('div', { className: 'mrrow' + newsClass([m]) + (m.finishedAt ? ' done' : '') },
    el('a', {
      className: 'mr', href: `https://gitlab.com/${m.project}/-/merge_requests/${m.iid}`, title: 'Open merge request ' + ref,
      onclick: (e) => { e.preventDefault(); openMr(m); },
    },
      el('div', { className: 'top' },
        el('span', { className: 'title' }, m.title || 'Merge request ' + ref),
        m.status ? el('span', { className: 'st st-' + m.status }, MR_STATUS[m.status] || m.status) : ''),
      el('div', { className: 'sub muted' }, el('span', {}, base),
        m.finishedAt ? el('span', { className: 'leaves' }, `goes away ${left > 12 * 3600000 ? 'tomorrow' : 'today'}`) : '')),
    el('button', { className: 'x', title: 'Remove from this list', onclick: () => act({ type: 'forgetMr', project: m.project, iid: m.iid }) }, '✕'));
  Object.assign(row.dataset, { project: m.project, iid: m.iid });
  return row;
}

function ago(t) {
  const min = Math.floor((Date.now() - t) / 60000);
  return min < 1 ? 'just now' : min < 60 ? min + ' min ago' : Math.floor(min / 60) + ' h ago';
}

// A rule reads as the addresses it covers: gitlab.com/acme/…
function address(ns) {
  return el('code', {}, el('span', { className: 'muted' }, 'gitlab.com/'), ns, el('span', { className: 'muted' }, '/…'));
}

async function openProject(path) {
  await send({ type: 'open', path });
  window.close();
}

async function openMr(m) {
  await send({ type: 'openMr', project: m.project, iid: m.iid });
  window.close();
}

async function act(msg) {
  await send(msg);
  render();
}

let prefilled = false;

// The rule's account, changeable in place.
function accountPicker(ns, name, accounts) {
  const names = accounts.map((a) => a.name);
  if (!names.includes(name)) names.push(name);
  const sel = el('select', {
    className: 'who', title: 'Account for ' + ns,
    onchange: () => act({ type: 'setRule', ns, name: sel.value }),
  }, ...names.map((n) => el('option', { value: n, selected: n === name }, n)));
  return sel;
}

// A removed rule can be brought back for a few seconds.
let removed = null;
let removedTimer = 0;

async function removeRule(ns, name) {
  clearTimeout(removedTimer);
  removed = { ns, name };
  removedTimer = setTimeout(() => { removed = null; render(); }, 6000);
  await act({ type: 'deleteRule', ns });
}

async function undoRemove() {
  clearTimeout(removedTimer);
  const r = removed;
  removed = null;
  if (r) await act({ type: 'setRule', ns: r.ns, name: r.name });
}

function openSignIn() {
  chrome.tabs.create({ url: 'https://gitlab.com/users/sign_in' });
  window.close();
}

async function addForThisPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const r = await send({ type: 'addAnother', returnTo: tab.url, tabId: tab.id });
  if (r && r.ok) window.close();
  else render();
}

$('addAnother').onclick = async () => {
  const r = await send({ type: 'addAnother' });
  if (r && r.ok) window.close();
  else render();
};

$('addRule').onclick = () => {
  const ns = $('ns').value;
  const name = $('acc').value;
  if (!ns.trim() || !name) return;
  $('ns').value = '';
  act({ type: 'setRule', ns, name });
};

render();
