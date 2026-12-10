const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props || {});
  n.append(...kids);
  return n;
}

// Saved data first, so the popup fills at once; then GitLab's answer updates it.
let renderId = 0;
let onGitlab = false; // the tab in front is a GitLab page (its address is readable only there)

async function render() {
  const id = ++renderId;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tab ? tab.id : -1;
    onGitlab = Boolean(tab && tab.url && tab.url.startsWith('https://gitlab.com/'));
    const quick = answer(await send({ type: 'state', tabId, quick: true }));
    if (id === renderId) draw(quick);
    const full = answer(await send({ type: 'state', tabId }));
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
        }, '+ Add that account')));
    }
  }

  // A slot after the accounts adds the next one, the first too; while a sign-in is awaited it says so.
  // (Not while the note above offers the same for this page.)
  $('addAnother').hidden = Boolean(s.adding) || s.stuck;
  // Short beside the chips, its tooltip saying the rest; with none yet, the words say it all.
  $('addAnother').textContent = s.accounts.length ? '+ Add' : '+ Add your GitLab account';
  $('addAnother').title = s.accounts.length ? 'Add another account' : '';
  $('addAnother').classList.toggle('first', !s.accounts.length);
  $('waiting').hidden = !s.adding;

  // Accounts
  const list = $('accounts');
  list.replaceChildren();
  for (const a of s.accounts) {
    const isActive = a.name === s.active;
    const out = isActive && s.signedOut;
    // A click on an account's chip picks it; ✕ stays its own. The account in use, too, where that shows
    // something: off GitLab, its click opens GitLab's home with it.
    const pick = !isActive || !onGitlab;
    list.append(
      el('div', {
        className: 'chip' + (isActive ? ' active' : '') + (out ? ' out' : '') + (pick ? ' pick' : ''),
        title: out ? 'In use, signed out of GitLab' : isActive ? 'In use' : 'Use ' + a.name,
        tabIndex: pick ? 0 : -1, role: pick ? 'button' : '',
        onclick: pick ? () => use(a.name) : null,
        onkeydown: pick ? (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); use(a.name); } } : null,
      },
        el('span', { className: 'name' }, a.name),
        el('button', {
          className: 'x', title: 'Remove',
          onclick: (e) => { e.stopPropagation(); act({ type: 'remove', name: a.name }); },
        }, '✕'))
    );
  }

  // Recent projects: a shortcut to one's own work, each with the merge requests opened in it and where
  // they stand. Like folders and files: a project with merge requests opens and closes its list with a
  // click on its row, and ↗ opens the project; one without opens with a click. All with the account it needs.
  const several = s.accounts.length > 1;
  const groups = new Map(); // project, lower case -> { path, account, at, mrs }
  for (const r of s.recent || []) groups.set(r.path.toLowerCase(), { ...r, mrs: [] });
  // As in a chat list, the one something last happened on comes first: one's own visit, or someone else's
  // comment, approval or merge. Seen, it keeps its place, so nothing jumps between two looks.
  const last = (m) => Math.max(m.at, m.newsAt || 0);
  for (const m of [...(s.mrs || [])].sort((a, b) => last(b) - last(a))) {
    const key = m.project.toLowerCase();
    if (!groups.has(key)) groups.set(key, { path: m.project, account: m.account, at: last(m), mrs: [] });
    const g = groups.get(key);
    g.mrs.push(m);
    g.at = Math.max(g.at, last(m));
  }
  // The five newest projects, and any older one that still has a merge request to follow.
  const projects = [...groups.values()].sort((a, b) => b.at - a.at).filter((g, i) => i < 5 || g.mrs.length);
  const anyMrs = projects.some((g) => g.mrs.length);
  const name = (g) => g.path.slice(g.path.lastIndexOf('/') + 1).toLowerCase();
  const twice = new Set(projects.map(name).filter((n, i, all) => all.indexOf(n) !== i));
  // While one is still open, it says when GitLab was last asked: what it follows, and how fresh.
  const following = (s.mrs || []).some((m) => m.account === s.active && !m.finishedAt);
  $('checked').textContent = following && s.checkedAt ? 'checked ' + ago(s.checkedAt) : '';
  $('recentBox').hidden = !s.accounts.length;
  // Tips stay until closed with their ✕; the first one only once there is an account to open links with.
  const closed = s.tipsClosed || [];
  $('tipLinks').hidden = !s.accounts.length || closed.includes('links');
  $('tipMrs').hidden = closed.includes('mrs');
  $('recent').replaceChildren(...projects.map((g) => {
    const cut = g.path.lastIndexOf('/') + 1;
    const n = g.mrs.length;
    const open = !(s.folded || []).includes(g.path.toLowerCase());
    const address = 'https://gitlab.com/' + g.path;
    const inner = [
      anyMrs ? el('span', { className: 'chev' + (n ? '' : ' none') }) : '',
      // A project reads as its name, the way one knows a repo; its group only tells two of a name apart.
      el('span', { className: 'path' }, twice.has(name(g)) ? el('span', { className: 'muted' }, g.path.slice(0, cut)) : '', el('b', {}, g.path.slice(cut))),
      n && !open ? el('span', { className: 'count muted' + newsClass(g.mrs) }, n + (n === 1 ? ' merge request' : ' merge requests')) : '',
      several ? el('span', { className: 'acc muted' }, g.account) : '',
    ];
    const row = n
      ? el('button', {
        className: 'proj', ariaExpanded: String(open), title: (open ? 'Hide' : 'Show') + ' merge requests',
        onclick: () => act({ type: 'fold', path: g.path }),
      }, ...inner)
      : el('a', { className: 'proj', href: address, title: 'Open project', onclick: (e) => { e.preventDefault(); openProject(g.path); } }, ...inner);
    return el('div', { className: 'group' },
      el('div', { className: 'projrow' },
        row,
        n ? el('a', { className: 'go', href: address, title: 'Open project', onclick: (e) => { e.preventDefault(); openProject(g.path); } }, '↗') : '',
        el('button', { className: 'x', title: 'Remove', onclick: () => act({ type: 'forget', path: g.path }) }, '✕')),
      ...(open ? g.mrs.map(mrRow) : []));
  }));
}

// News is good (approved, merged) or needs you (a comment too): the dot says which, as the icon does.
const NEEDS_YOU = ['changes', 'reviewed', 'conflict', 'closed'];
function newsClass(mrs) {
  const news = mrs.filter((m) => m.news);
  return !news.length ? '' : news.some((m) => NEEDS_YOU.includes(m.status) || (m.did && m.did.needs)) ? ' news needs' : ' news good';
}

// A merge request under its project: its title, where it stands, and the branch it goes to. One that
// changed is lit up once, with what someone else did on it; a finished one is quiet and says when it
// leaves the list.
function mrRow(m) {
  const ref = '!' + m.iid;
  const base = m.target ? `${ref} → ${m.target}` : ref;
  const left = m.finishedAt ? 86400000 - (Date.now() - Math.max(m.seenDoneAt || Date.now(), m.at)) : 0;
  const row = el('div', { className: 'mrrow' + newsClass([m]) + (m.finishedAt ? ' done' : '') },
    el('a', {
      className: 'mr', href: `https://gitlab.com/${m.project}/-/merge_requests/${m.iid}`, title: 'Open merge request',
      onclick: (e) => { e.preventDefault(); openMr(m); },
    },
      el('div', { className: 'top' },
        el('span', { className: 'title' }, m.title || 'Merge request ' + ref),
        m.status ? el('span', { className: 'st st-' + m.status }, MR_STATUS[m.status] || m.status) : ''),
      el('div', { className: 'sub muted' }, el('span', {}, base),
        m.did ? el('span', { className: 'did' }, m.did.text + (m.did.count > 1 ? ` (+${m.did.count - 1})` : ''))
          : m.finishedAt ? el('span', { className: 'leaves' }, `goes away ${left > 12 * 3600000 ? 'tomorrow' : 'today'}`) : '')),
    el('button', { className: 'x', title: 'Remove', onclick: () => act({ type: 'forgetMr', project: m.project, iid: m.iid }) }, '✕'));
  Object.assign(row.dataset, { project: m.project, iid: m.iid });
  return row;
}

function ago(t) {
  const min = Math.floor((Date.now() - t) / 60000);
  return min < 1 ? 'just now' : min < 60 ? min + ' min ago' : Math.floor(min / 60) + ' h ago';
}

async function openProject(path) {
  await send({ type: 'open', path });
  window.close();
}

async function openMr(m) {
  await send({ type: 'openMr', project: m.project, iid: m.iid });
  window.close();
}

// An account picked: GitLab shows it, in this tab or in its home tab, where the menu then gets out of the way.
async function use(name) {
  const r = await send({ type: 'switch', name });
  if (r && r.home) window.close();
  else render();
}

async function act(msg) {
  await send(msg);
  render();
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
for (const [id, tip] of [['tipLinks', 'links'], ['tipMrs', 'mrs']]) {
  $(id).querySelector('.x').onclick = async () => { await send({ type: 'closeTip', tip }); render(); };
}
$('waiting').onclick = async () => { if ((await send({ type: 'showAdding' })).ok) window.close(); };
$('cancelAdd').onclick = async (e) => { e.stopPropagation(); await send({ type: 'cancelAdding' }); render(); };

render();
