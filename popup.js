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
  // The URL is readable only on gitlab.com tabs (host permission); elsewhere it is undefined.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab && tab.url;
  const quick = await send({ type: 'state', url, quick: true });
  if (id === renderId) draw(quick);
  const full = await send({ type: 'state', url });
  if (id === renderId) draw(full);
}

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
    } else if (!s.accounts.length) {
      note.append(
        el('div', { className: 'note' },
          el('div', {}, 'Sign in to GitLab in this browser. Each account you sign in with is remembered on its own.'),
          el('button', { className: 'primary', onclick: openSignIn }, 'Open GitLab'))
      );
    }
  }

  // A second account is added once there is a first; with just one, that is the next step.
  $('addAnother').hidden = $('addHint').hidden = !s.accounts.length;
  $('next').hidden = s.accounts.length !== 1;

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

  // Recent projects: a shortcut to one's own work. One click opens one with the account it needs.
  const several = s.accounts.length > 1;
  const recent = (s.recent || []).slice(0, 5);
  $('recentBox').hidden = !s.accounts.length;
  $('recentEmpty').hidden = Boolean(recent.length);
  $('recent').replaceChildren(...recent.map((r) => {
    const cut = r.path.lastIndexOf('/') + 1;
    return el('div', { className: 'projrow' },
      el('a', {
        className: 'proj', href: 'https://gitlab.com/' + r.path,
        title: 'Open gitlab.com/' + r.path + (several ? ' as ' + r.account : ''),
        onclick: (e) => { e.preventDefault(); openProject(r.path); },
      },
        el('span', { className: 'path' }, el('span', { className: 'muted' }, r.path.slice(0, cut)), el('b', {}, r.path.slice(cut))),
        several ? el('span', { className: 'acc muted' }, r.account) : ''),
      el('button', { className: 'x', title: 'Remove from this list', onclick: () => act({ type: 'forget', path: r.path }) }, '✕'));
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

// A rule reads as the addresses it covers: gitlab.com/acme/…
function address(ns) {
  return el('code', {}, el('span', { className: 'muted' }, 'gitlab.com/'), ns, el('span', { className: 'muted' }, '/…'));
}

async function openProject(path) {
  await send({ type: 'open', path });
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
