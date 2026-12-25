'use strict';
/* Admin panel: plain JavaScript, no build step. All content is rendered as text
   (never as HTML) because AI-generated and feed content is untrusted. */

const API = '/api/v1';
const app = document.getElementById('app');
let me = null;

// ---------- helpers ----------
// Exams an article can be tagged for (same keys as src/modules/taxonomy/taxonomy.js).
const EXAMS = { upsc: 'UPSC', 'state-psc': 'State PSC', ssc: 'SSC', railways: 'Railways', banking: 'Banking', insurance: 'Insurance', defence: 'Defence' };
const examLabels = (keys) => (keys && keys.length ? keys.map((k) => EXAMS[k] || k).join(', ') : 'all exams (untagged)');

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function toast(msg) {
  const t = h('div', {}, msg);
  document.getElementById('toast').append(t);
  setTimeout(() => t.remove(), 4000);
}

function token() {
  try { return sessionStorage.getItem('token'); } catch { return null; }
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { logout(); throw new Error('Please sign in again'); }
  if (!res.ok) {
    const fields = data.error?.details?.fieldErrors;
    const extra = fields && Object.keys(fields).length
      ? ` (${Object.entries(fields).map(([k, v]) => `${k}: ${v.join(', ')}`).join('; ')})`
      : '';
    throw new Error((data.error?.message || `Request failed (${res.status})`) + extra);
  }
  return data;
}

const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN') : '—');
const badge = (s) => h('span', { class: `badge ${s}` }, s.replace('_', ' '));

async function guarded(fn) {
  try { await fn(); } catch (err) { toast(err.message); }
}

function logout() {
  try { sessionStorage.removeItem('token'); } catch { /* ignore */ }
  me = null;
  location.hash = '#/login';
  render();
}

// ---------- views ----------
function loginView() {
  const email = h('input', { type: 'email', autocomplete: 'username', required: true });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const form = h('form', { class: 'panel login', onsubmit: (e) => {
    e.preventDefault();
    guarded(async () => {
      const r = await api('/auth/login', { method: 'POST', body: { email: email.value, password: password.value } });
      if (!['editor', 'admin'].includes(r.user.role)) throw new Error('This account is not an editor or admin');
      try { sessionStorage.setItem('token', r.token); } catch { /* ignore */ }
      location.hash = '#/review';
      render();
    });
  } },
  h('h1', {}, 'Sign in'), h('label', {}, 'Email'), email, h('label', {}, 'Password'), password,
  h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { class: 'primary', type: 'submit' }, 'Sign in')));
  return form;
}

/** Auto-publish switch. Shown on the review queue and the Pipeline page; only admins can change it. */
async function autoPublishPanel() {
  const { settings } = await api('/admin/settings');
  const on = !!settings.autoPublish;
  const isAdmin = me.role === 'admin';
  return h('div', { class: on ? 'panel notice' : 'panel' },
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' },
      h('div', {},
        h('strong', {}, `Auto-publish is ${on ? 'ON' : 'OFF'}`),
        h('div', { class: 'muted' }, on
          ? 'New AI articles rated important (4–5 of 5) go live straight away, with their questions and Hindi, up to the daily limit and a limit per subject. Others wait here, most important first, marked “held”. Stories rated 1–2 are skipped. Spot-check published ones; correct or retract anything wrong.'
          : 'New AI articles wait here until an editor approves them. Hindi waits in the Hindi tab.')),
      isAdmin ? h('button', { class: on ? 'danger' : 'primary', onclick: () => guarded(async () => {
        if (on && !confirm('Turn auto-publish OFF? New articles will wait for an editor to approve them.')) return;
        if (!on && !confirm('Turn auto-publish ON? New AI articles will go live without an editor checking them.')) return;
        await api('/admin/settings', { method: 'PATCH', body: { autoPublish: !on } });
        toast(`Auto-publish ${on ? 'off' : 'on'}`); reload();
      }) }, on ? 'Turn off' : 'Turn on') : h('span', { class: 'muted' }, 'Only admins can change this')));
}

/** "★★★★☆ 4" for an article's exam importance (1–5); "—" when not rated yet. */
function importanceLabel(n) {
  if (!n) return h('span', { class: 'muted' }, '—');
  return h('span', { class: n >= 4 ? 'importance high' : 'importance', title: `Importance ${n} of 5` }, `${'★'.repeat(n)}${'☆'.repeat(5 - n)}`);
}

/** "★★☆☆☆" for a reader rating, or "4.2 ★" for an average. */
const stars = (n) => `${'★'.repeat(n)}${'☆'.repeat(5 - n)}`;
function avgLabel(avg) {
  if (avg === null || avg === undefined) return h('span', { class: 'muted' }, '—');
  return h('span', { class: avg <= 2.5 ? 'rating low' : 'rating', title: `Average ${avg} of 5` }, `${avg.toFixed(1)} ★`);
}

/** Reader's name, and for admins their email (opens their entry in Users). */
function readerLabel(r) {
  return h('span', {}, h('strong', {}, r.name),
    r.email ? h('div', {}, h('a', { href: `#/users?q=${encodeURIComponent(r.email)}` }, r.email)) : null);
}

function feedbackRow(f, withArticle) {
  return h('tr', {},
    h('td', { class: 'importance high', style: 'white-space:nowrap' }, stars(f.rating)),
    h('td', {},
      withArticle && f.article ? h('div', {}, h('a', { href: `#/article/${f.article._id}` }, f.article.title)) : null,
      f.comment ? h('div', { lang: f.lang === 'hi' ? 'hi' : undefined, style: 'white-space:pre-wrap' }, f.comment) : h('span', { class: 'muted' }, 'No comment')),
    h('td', { style: 'white-space:nowrap' }, readerLabel(f.reader),
      h('div', { class: 'muted' }, `${f.lang === 'hi' ? 'Hindi' : 'English'}${f.articleVersion ? ` · v${f.articleVersion}` : ''} · ${fmt(f.updatedAt)}`)));
}

/** Ratings and comments on one article, shown on its page. */
function articleFeedbackPanel(fb) {
  if (!fb) return null;
  return h('div', { class: 'panel' },
    h('div', { class: 'row', style: 'justify-content:space-between' },
      h('h1', {}, `Reader feedback (${fb.count})`), fb.count ? h('strong', {}, 'Average ', avgLabel(fb.avg)) : null),
    fb.items.length
      ? h('table', {}, h('tbody', {}, fb.items.map((f) => feedbackRow(f, false))))
      : h('p', { class: 'muted' }, 'No ratings yet.'));
}

/** All reader ratings: overall numbers, articles by average, and the latest comments. */
async function feedbackView() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const sort = params.get('sort') || 'lowest';
  const days = params.get('days') || '30';
  const minRatings = params.get('min') || '1';
  const show = params.get('show') || 'all';
  const go = (changes) => {
    const p = new URLSearchParams({ sort, days, min: minRatings, show, ...changes });
    location.hash = `#/feedback?${p}`;
  };
  const [{ overall, items, total }, comments] = await Promise.all([
    api(`/admin/feedback?sort=${sort}&days=${days}&minRatings=${minRatings}&limit=50`),
    api(`/admin/feedback/comments?days=${days}&limit=50&withComment=${show === 'comments'}`),
  ]);
  const select = (value, options, onchange, label) => h('select', { 'aria-label': label, style: 'width:auto', onchange: (e) => onchange(e.target.value) },
    options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
  const maxBar = Math.max(1, ...Object.values(overall.distribution));
  return h('div', {},
    h('div', { class: 'panel' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h1', {}, 'Reader feedback'),
        h('div', { class: 'row' },
          select(days, [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['0', 'All time']], (v) => go({ days: v }), 'Period'))),
      overall.count ? h('div', { class: 'row', style: 'align-items:flex-start;gap:32px' },
        h('div', {}, h('div', { style: 'font-size:32px;font-weight:700' }, avgLabel(overall.avg)),
          h('div', { class: 'muted' }, `${overall.count} ratings · ${overall.comments} with a comment`)),
        h('table', { style: 'width:auto' }, h('tbody', {}, [5, 4, 3, 2, 1].map((r) => h('tr', {},
          h('td', { class: 'importance high', style: 'padding:2px 8px' }, stars(r)),
          h('td', { style: 'padding:2px 8px;width:200px' }, h('div', { class: 'bar', style: `width:${Math.round((overall.distribution[r] / maxBar) * 100)}%` })),
          h('td', { class: 'muted', style: 'padding:2px 8px' }, String(overall.distribution[r])))))))
        : h('p', { class: 'muted' }, 'No ratings in this period yet. Signed-in readers can rate articles at the end of each article in the app (from version 1.1.0).')),
    h('div', { class: 'panel' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h1', {}, `Articles (${total})`),
        h('div', { class: 'row' },
          select(sort, [['lowest', 'Lowest rated first'], ['highest', 'Highest rated first'], ['most', 'Most ratings'], ['recent', 'Recently rated']], (v) => go({ sort: v }), 'Sort'),
          select(minRatings, [['1', 'Any number of ratings'], ['3', 'At least 3 ratings'], ['5', 'At least 5 ratings'], ['10', 'At least 10 ratings']], (v) => go({ min: v }), 'Minimum ratings'))),
      items.length ? h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Article'), h('th', {}, 'Average'), h('th', {}, 'Ratings'), h('th', {}, '1–2 ★'), h('th', {}, 'Comments'), h('th', {}, 'Importance'), h('th', {}, 'Last rated'))),
        h('tbody', {}, items.map((r) => h('tr', {},
          h('td', {}, r.article.title ? h('a', { href: `#/article/${r.article._id}` }, r.article.title) : h('span', { class: 'muted' }, 'Deleted article'),
            r.article.status && r.article.status !== 'published' ? h('span', { style: 'margin-left:6px' }, badge(r.article.status)) : null,
            r.article.auto ? h('span', { class: 'muted', title: 'Published automatically, not reviewed by an editor' }, ' auto') : null),
          h('td', {}, avgLabel(r.avg)),
          h('td', { class: 'muted' }, String(r.count)),
          h('td', { class: r.low ? 'error-text' : 'muted' }, String(r.low)),
          h('td', { class: 'muted' }, String(r.comments)),
          h('td', {}, importanceLabel(r.article.importance)),
          h('td', { class: 'muted' }, fmt(r.lastAt))))))
        : h('p', { class: 'muted' }, 'Nothing here.')),
    h('div', { class: 'panel' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h1', {}, `Latest ratings (${comments.total})`),
        select(show, [['all', 'All ratings'], ['comments', 'Only with a comment']], (v) => go({ show: v }), 'Show')),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Rating'), h('th', {}, 'Article and comment'), h('th', {}, 'Reader'))),
        h('tbody', {}, comments.items.map((f) => feedbackRow(f, true)))),
      comments.items.length ? null : h('p', { class: 'muted' }, show === 'comments' ? 'No comments in this period.' : 'No ratings in this period.'),
      comments.total > comments.items.length ? h('p', { class: 'muted' }, `Showing the latest ${comments.items.length}.`) : null));
}

const KINDS = { idea: 'Idea', problem: 'Problem', content: 'Content', other: 'Other', app: 'App rating' };

/** Switch for the app's occasional "How useful is Unbound Daily?" popup (admins change it). */
async function feedbackPromptPanel() {
  const { settings } = await api('/admin/settings');
  const fp = settings.feedbackPrompt || { enabled: false, intervalDays: 3, until: null };
  const isAdmin = me.role === 'admin';
  const ended = fp.until && new Date() >= new Date(fp.until);
  const live = fp.enabled && !ended;
  const interval = h('select', { 'aria-label': 'How often', style: 'width:auto', disabled: !isAdmin },
    [1, 2, 3, 5, 7, 14].map((d) => h('option', { value: d, selected: d === fp.intervalDays }, d === 1 ? 'at most once a day' : `at most once every ${d} days`)));
  const until = h('input', { type: 'date', value: fp.until || '', style: 'width:auto', disabled: !isAdmin, 'aria-label': 'Stop on' });
  const save = (enabled) => guarded(async () => {
    await api('/admin/settings', { method: 'PATCH', body: { feedbackPrompt: { enabled, intervalDays: Number(interval.value), until: until.value || null } } });
    toast(enabled ? 'Feedback popup is on' : 'Feedback popup is off'); render();
  });
  return h('div', { class: live ? 'panel notice' : 'panel' },
    h('strong', {}, `Feedback popup is ${live ? 'ON' : 'OFF'}${fp.enabled && ended ? ' (its end date has passed)' : ''}`),
    h('div', { class: 'muted' }, 'Asks signed-in users “How useful is Unbound Daily for your preparation?” (stars and an optional comment) after they finish reading an article. Never on their first day, and never again on a phone where they tapped “Don’t ask again”. Answers appear below as “App rating”. Needs app version 1.1.0 or later.'),
    h('div', { class: 'row', style: 'margin-top:8px' },
      interval, h('span', { class: 'muted' }, 'until'), until, h('span', { class: 'muted' }, '(empty = no end date)'),
      isAdmin ? [
        h('button', { class: 'primary', onclick: () => save(true) }, live ? 'Save' : 'Turn on'),
        fp.enabled ? h('button', { class: 'danger', onclick: () => save(false) }, 'Turn off') : null,
      ] : h('span', { class: 'muted' }, 'Only admins can change this')));
}

/** Suggestion box: new messages first; editors mark them seen or done and can keep a note. */
async function suggestionsView() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const status = params.get('status') ?? 'new';
  const kind = params.get('kind') || '';
  const go = (changes) => { location.hash = `#/suggestions?${new URLSearchParams({ status, kind, ...changes })}`; };
  const qs = new URLSearchParams({ limit: '50', ...(status ? { status } : {}), ...(kind ? { kind } : {}) });
  const [{ items, total, counts, appRating }, promptPanel] = await Promise.all([api(`/admin/suggestions?${qs}`), feedbackPromptPanel()]);
  const tab = (s, label) => h('a', { href: '#', style: s === status ? 'font-weight:700;text-decoration:underline' : '', onclick: (e) => { e.preventDefault(); go({ status: s }); } }, label);
  const setStatus = (s, next, note) => guarded(async () => {
    await api(`/admin/suggestions/${s.id}`, { method: 'PATCH', body: { status: next, ...(note !== undefined ? { note } : {}) } });
    toast(`Marked ${next}`); render();
  });
  return h('div', {}, promptPanel, appRating.count ? h('div', { class: 'panel row', style: 'gap:24px' },
    h('div', {}, h('div', { style: 'font-size:24px;font-weight:700' }, avgLabel(appRating.avg)), h('div', { class: 'muted' }, `App rating from ${appRating.count} ${appRating.count === 1 ? 'user' : 'users'}`)),
    h('div', { class: 'muted' }, [5, 4, 3, 2, 1].map((r) => `${r}★ ${appRating.distribution[r]}`).join(' · '))) : null,
  h('div', { class: 'panel' },
    h('div', { class: 'row', style: 'justify-content:space-between' },
      h('h1', {}, `Suggestions (${total})`),
      h('select', { 'aria-label': 'Type', style: 'width:auto', onchange: (e) => go({ kind: e.target.value }) },
        [['', 'All types'], ...Object.entries(KINDS)].map(([v, text]) => h('option', { value: v, selected: v === kind }, text)))),
    h('p', { class: 'row' }, tab('new', `New (${counts.new})`), ' · ', tab('seen', `Seen (${counts.seen})`), ' · ', tab('done', `Done (${counts.done})`), ' · ', tab('', 'All')),
    items.length ? h('table', {}, h('tbody', {}, items.map((s) => {
      const note = h('input', { value: s.note, placeholder: 'Team note (optional, not shown to the user)', maxlength: 1000 });
      return h('tr', {},
        h('td', { style: 'white-space:nowrap' }, h('span', { class: `badge ${s.kind === 'problem' ? 'rejected' : ''}` }, KINDS[s.kind] || s.kind),
          h('div', { class: 'muted', style: 'margin-top:4px' }, s.status)),
        h('td', {},
          s.rating ? h('div', { class: 'importance high' }, stars(s.rating)) : null,
          s.message ? h('div', { lang: s.lang === 'hi' ? 'hi' : undefined, style: 'white-space:pre-wrap' }, s.message) : h('span', { class: 'muted' }, 'No comment'),
          h('div', {}, readerLabel(s.user)),
          h('div', { class: 'muted' }, `${fmt(s.createdAt)}${s.appVersion ? ` · app ${s.appVersion}` : ''}${s.platform ? ` · ${s.platform}` : ''}${s.lang === 'hi' ? ' · Hindi' : ''}`),
          s.handledBy ? h('div', { class: 'muted' }, `${s.status} by ${s.handledBy.name} · ${fmt(s.handledAt)}`) : null,
          h('div', { class: 'row', style: 'margin-top:6px' }, note,
            s.status !== 'seen' ? h('button', { onclick: () => setStatus(s, 'seen', note.value) }, 'Mark seen') : null,
            s.status !== 'done' ? h('button', { class: 'primary', onclick: () => setStatus(s, 'done', note.value) }, 'Mark done') : null,
            s.status !== 'new' ? h('button', { onclick: () => setStatus(s, 'new', note.value) }, 'Reopen') : null)));
    }))) : h('p', { class: 'muted' }, status === 'new' ? 'No new suggestions. Signed-in users send them from Profile → Send a suggestion (from app version 1.1.0).' : 'Nothing here.')));
}

async function articleListView(status, title) {
  const qs = status ? `?status=${status}&limit=50` : '?limit=50';
  const [{ items, total }, autoPanel] = await Promise.all([api(`/admin/articles${qs}`), status === 'in_review' ? autoPublishPanel() : null]);
  const publishAll = status === 'in_review' && total > 0 && me.role === 'admin'
    ? h('button', { class: 'primary', onclick: () => guarded(async () => {
      if (!confirm(`Publish all ${total} waiting articles now, with their questions? They go live without an editor review. Hindi follows on the next translation run.`)) return;
      const r = await api('/admin/articles/publish-waiting', { method: 'POST' });
      toast(`Published ${r.published} articles and ${r.questions} questions${r.skipped ? `; ${r.skipped} need a source or question first` : ''}`);
      reload();
    }) }, `Publish all waiting (${total})`)
    : null;
  return h('div', {}, autoPanel, h('div', { class: 'panel' },
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' }, h('h1', {}, `${title} (${total})`), publishAll),
    items.length ? h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Title'), h('th', {}, 'Importance'), h('th', {}, 'Status'), h('th', {}, 'Subjects'), h('th', {}, 'Facts'), h('th', {}, 'Sources'), h('th', {}, 'Written by'), h('th', {}, 'Created'))),
      h('tbody', {}, items.map((a) => h('tr', {},
        h('td', {}, h('a', { href: `#/article/${a._id}` }, a.title)),
        h('td', {}, importanceLabel(a.importance), a.review?.held ? h('span', { class: 'muted', title: 'Auto-publish was on, but this needs an editor (importance or daily limit)' }, ' held') : null),
        h('td', {}, badge(a.status), a.review?.auto ? h('span', { class: 'muted', title: 'Published automatically, not reviewed by an editor' }, ' auto') : null, a.version > 1 ? h('span', { class: 'muted' }, ` v${a.version}`) : null),
        h('td', { class: 'muted' }, (a.tags?.subjects || []).join(', ')),
        h('td', { class: 'muted' }, String(a.factsToVerify?.length || 0)),
        h('td', { class: 'muted' }, String(a.sources?.length || 0)),
        h('td', { class: 'muted' }, a.generation?.provider || '—'),
        h('td', { class: 'muted' }, fmt(a.createdAt)))))) : h('p', { class: 'muted' }, 'Nothing here.')));
}

function questionCard(q, article, reload) {
  const editing = h('div', { hidden: true });
  const stem = h('textarea', {}, q.stem);
  const options = q.options.map((o) => h('input', { value: o }));
  const correct = h('select', {}, q.options.map((_, i) => h('option', { value: i, selected: i === q.correctIndex }, `Option ${String.fromCharCode(65 + i)}`)));
  const explanation = h('textarea', {}, q.explanation);
  const note = h('input', { placeholder: 'Correction note (required for published questions)' });
  editing.append(
    h('label', {}, 'Question'), stem,
    h('label', {}, 'Options'), ...options,
    h('label', {}, 'Correct option'), correct,
    h('label', {}, 'Explanation'), explanation,
    q.status === 'published' ? note : null,
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'primary', onclick: () => guarded(async () => {
        await api(`/admin/questions/${q._id}`, { method: 'PATCH', body: {
          stem: stem.value, options: options.map((o) => o.value), correctIndex: Number(correct.value), explanation: explanation.value,
          ...(q.status === 'published' ? { correctionNote: note.value } : {}),
        } });
        toast('Question saved'); reload();
      }) }, 'Save'),
      h('button', { onclick: () => { editing.hidden = true; } }, 'Cancel')));

  const canEdit = !['rejected', 'retired'].includes(q.status) && !['rejected', 'retracted'].includes(article.status);
  return h('div', { class: 'q' },
    h('div', { class: 'row' }, badge(q.status), h('span', { class: 'muted' }, `${q.difficulty} · v${q.version}`)),
    h('p', {}, q.stem),
    h('ol', { type: 'A' }, q.options.map((o, i) => h('li', { class: i === q.correctIndex ? 'correct' : '' }, o))),
    h('p', { class: 'muted' }, 'Explanation: ', q.explanation),
    h('div', { class: 'row' },
      canEdit ? h('button', { onclick: () => { editing.hidden = false; } }, 'Edit') : null,
      canEdit ? h('button', { class: 'danger', onclick: () => guarded(async () => { await api(`/admin/questions/${q._id}/reject`, { method: 'POST' }); reload(); }) }, 'Reject question') : null,
      q.status === 'rejected' && article.status !== 'retracted' ? h('button', { onclick: () => guarded(async () => { await api(`/admin/questions/${q._id}/restore`, { method: 'POST' }); reload(); }) }, 'Restore') : null),
    editing);
}

async function articleView(id) {
  const { article: a, questions, revisions, history, hindi } = await api(`/admin/articles/${id}`);
  const feedback = ['published', 'retracted'].includes(a.status) ? await api(`/admin/articles/${id}/feedback`) : null;
  const reload = () => render();
  const inReview = ['in_review', 'draft'].includes(a.status);
  const similar = inReview ? (await api(`/admin/articles/${id}/similar`)).items : [];
  const lateSources = a.sources.filter((s) => s.addedLater);

  const factBoxes = a.factsToVerify.map((f, i) => h('input', { type: 'checkbox', 'data-i': i, checked: f.confirmed, disabled: !inReview }));
  const notes = h('textarea', { placeholder: 'Review notes (optional for approval, required to reject or retract)' });

  // Inline edit of the article text.
  const fields = {
    title: h('input', { value: a.title }),
    summary: h('textarea', {}, a.summary),
    body: h('textarea', { style: 'min-height:180px' }, a.body),
    background: h('textarea', { style: 'min-height:120px' }, a.background || ''),
    keyPoints: h('textarea', {}, (a.keyPoints || []).join('\n')),
    mainsPoints: h('textarea', {}, (a.mainsAngle?.points || []).join('\n')),
    mainsQuestion: h('input', { value: a.mainsAngle?.question || '' }),
    upscRelevance: h('textarea', {}, a.upscRelevance || ''),
  };
  const FIELD_LABELS = {
    title: 'Title', summary: 'In short (summary)', body: 'What happened', background: 'Background (optional)',
    keyPoints: 'Prelims facts (one per line)', mainsPoints: 'Mains angle: points (one per line, optional)',
    mainsQuestion: 'Mains angle: practice question (optional)', upscRelevance: 'Why it matters for exams',
  };
  const examsEdit = examPicker(a.tags.exams || []);
  const correctionNote = h('input', { placeholder: 'What was corrected and why (shown to readers)' });
  const editForm = h('div', { hidden: true },
    ...Object.entries(fields).flatMap(([k, el]) => [h('label', {}, FIELD_LABELS[k] || k), el]),
    h('label', {}, 'Exams'), examsEdit,
    a.status === 'published' ? [h('label', {}, 'Correction note (only if you change the text; not needed for exams)'), correctionNote] : null,
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'primary', onclick: () => guarded(async () => {
        // Send only what changed. Changing only the exams isn't a correction: no note,
        // no new version, and the Hindi translation stays published.
        const lines = (el) => el.value.split('\n').map((s) => s.trim()).filter(Boolean);
        const edited = {
          title: fields.title.value, summary: fields.summary.value, body: fields.body.value, upscRelevance: fields.upscRelevance.value,
          background: fields.background.value.trim(),
          keyPoints: lines(fields.keyPoints),
          mainsAngle: { points: lines(fields.mainsPoints), question: fields.mainsQuestion.value.trim() },
        };
        const original = {
          title: a.title, summary: a.summary, body: a.body, upscRelevance: a.upscRelevance || '', keyPoints: a.keyPoints || [],
          background: a.background || '', mainsAngle: { points: a.mainsAngle?.points || [], question: a.mainsAngle?.question || '' },
        };
        const body = {};
        for (const [k, v] of Object.entries(edited)) if (JSON.stringify(v) !== JSON.stringify(original[k])) body[k] = v;
        const textChanged = Object.keys(body).length > 0;
        const exams = examsEdit.value();
        if (!exams.length) throw new Error('Tick at least one exam');
        if (exams.join() !== (a.tags.exams || []).join()) body.tags = { exams };
        if (!Object.keys(body).length) { toast('Nothing changed'); return; }
        if (a.status === 'published' && textChanged) {
          if (!correctionNote.value.trim()) throw new Error('Text changed: add a correction note (shown to readers)');
          body.correctionNote = correctionNote.value;
        }
        await api(`/admin/articles/${a._id}`, { method: 'PATCH', body });
        toast(textChanged ? 'Saved' : 'Exams updated'); reload();
      }) }, 'Save changes'),
      h('button', { onclick: () => { editForm.hidden = true; } }, 'Cancel')));

  const actions = h('div', { class: 'row' },
    inReview ? h('button', { class: 'primary', onclick: () => guarded(async () => {
      const confirmedFacts = factBoxes.filter((b) => b.checked).map((b) => Number(b.dataset.i));
      const r = await api(`/admin/articles/${a._id}/approve`, { method: 'POST', body: { confirmedFacts, notes: notes.value || undefined } });
      toast(`Published with ${r.questionsPublished} questions`); reload();
    }) }, 'Approve & publish') : null,
    inReview ? h('button', { class: 'danger', onclick: () => guarded(async () => {
      await api(`/admin/articles/${a._id}/reject`, { method: 'POST', body: { reason: notes.value } }); toast('Rejected'); reload();
    }) }, 'Reject') : null,
    a.status === 'published' ? h('button', { class: 'danger', onclick: () => guarded(async () => {
      if (!confirm('Retract this article? Readers will see a retraction notice and its questions leave quizzes.')) return;
      await api(`/admin/articles/${a._id}/retract`, { method: 'POST', body: { reason: notes.value } }); toast('Retracted'); reload();
    }) }, 'Retract') : null,
    ['in_review', 'draft', 'published'].includes(a.status) ? h('button', { onclick: () => { editForm.hidden = false; } }, a.status === 'published' ? 'Correct' : 'Edit') : null);

  return h('div', {},
    h('p', {}, h('a', { href: '#/review' }, '← Review queue')),
    h('div', { class: 'panel' },
      h('div', { class: 'row' }, badge(a.status), h('span', { class: 'muted' }, `v${a.version} · ${examLabels(a.tags.exams)} · ${a.tags.gsPaper} · ${(a.tags.subjects || []).join(', ')}`)),
      h('div', { class: 'row', style: 'margin:8px 0' },
        h('strong', {}, 'Importance '), importanceLabel(a.importance),
        h('select', { 'aria-label': 'Change importance', style: 'width:auto', onchange: (e) => guarded(async () => {
          await api(`/admin/articles/${a._id}`, { method: 'PATCH', body: { importance: Number(e.target.value) } });
          toast('Importance updated'); reload();
        }) }, [h('option', { value: '' }, 'Change…'), ...[5, 4, 3, 2, 1].map((n) => h('option', { value: n }, `${n} – ${['', 'trivial (hidden)', 'marginal (hidden)', 'useful', 'important', 'must-know'][n]}`))]),
        a.importanceReason ? h('span', { class: 'muted' }, a.importanceReason) : null),
      h('h1', {}, a.title),
      h('p', {}, h('strong', {}, 'In short: '), a.summary),
      h('h2', {}, a.background || a.mainsAngle?.points?.length ? 'What happened' : 'Explainer'), ...a.body.split('\n').filter(Boolean).map((p) => h('p', {}, p)),
      a.background ? [h('h2', {}, 'Background'), ...a.background.split('\n').filter(Boolean).map((p) => h('p', {}, p))] : null,
      h('h2', {}, a.background || a.mainsAngle?.points?.length ? 'Prelims facts' : 'Key points'), h('ul', {}, (a.keyPoints || []).map((k) => h('li', {}, k))),
      a.mainsAngle?.points?.length || a.mainsAngle?.question ? [
        h('h2', {}, 'Mains angle'), h('ul', {}, (a.mainsAngle.points || []).map((k) => h('li', {}, k))),
        a.mainsAngle.question ? h('p', {}, h('strong', {}, 'Practice question: '), a.mainsAngle.question) : null,
      ] : null,
      h('h2', {}, 'Why it matters for exams'), h('p', {}, a.upscRelevance || '—'),
      editForm),
    a.mergedInto ? h('div', { class: 'panel notice' }, 'This was a duplicate and was merged into ', h('a', { href: `#/article/${a.mergedInto}` }, 'another article'), '.') : null,
    inReview && lateSources.length ? h('div', { class: 'panel notice' },
      h('strong', {}, `${lateSources.length} more ${lateSources.length === 1 ? 'outlet' : 'outlets'} covered this story after it was written. `),
      'Check their reports (marked “added later” below) and update the explainer if they add or contradict anything.') : null,
    similar.length ? h('div', { class: 'panel' },
      h('h1', {}, 'Possible duplicates'),
      h('p', { class: 'muted' }, 'Other recent articles that look like the same event. Merging moves this article’s sources, flagged facts and questions into the other one and rejects this one.'),
      h('table', {}, h('tbody', {}, similar.map((d) => h('tr', {},
        h('td', {}, h('a', { href: `#/article/${d._id}` }, d.title), h('div', { class: 'muted' }, `${d.publishers.join(', ') || '—'} · ${fmt(d.createdAt)}`)),
        h('td', {}, badge(d.status)),
        h('td', { class: 'muted' }, `${Math.round(d.score * 100)}% similar`),
        h('td', {}, ['in_review', 'draft'].includes(d.status)
          ? h('button', { onclick: () => guarded(async () => {
            if (!confirm(`Merge this article into “${d.title}”?`)) return;
            const r = await api(`/admin/articles/${a._id}/merge`, { method: 'POST', body: { intoId: d._id } });
            toast(`Merged. ${r.questionsMoved} questions moved.`);
            location.hash = `#/article/${d._id}`;
          }) }, 'Merge into this')
          : h('span', { class: 'muted' }, d.status === 'published' ? 'Already published: reject this one instead' : ''))))))) : null,
    h('div', { class: 'panel' },
      h('h1', {}, `Verify against sources (${a.sources.length})`),
      h('ul', {}, a.sources.map((s) => h('li', {},
        h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title || s.url),
        h('span', { class: 'muted' }, ` — ${s.publisher || ''} ${s.publishedAt ? `(${fmt(s.publishedAt)})` : ''}`),
        s.addedLater ? h('span', { class: 'badge in_review', style: 'margin-left:6px' }, 'added later') : null,
        s.excerpt ? h('pre', {}, s.excerpt) : null))),
      h('h2', {}, `Flagged facts (${a.factsToVerify.length}) — tick each one after checking it`),
      a.factsToVerify.length ? h('ul', { class: 'facts' }, a.factsToVerify.map((f, i) => h('li', {}, h('label', { style: 'font-weight:400' }, factBoxes[i], f.text)))) : h('p', { class: 'muted' }, 'No facts flagged.'),
      h('label', {}, 'Notes'), notes,
      h('div', { style: 'margin-top:12px' }, actions),
      a.retraction?.reason ? h('p', { class: 'muted' }, `Retracted: ${a.retraction.reason}`) : null,
      a.review?.notes ? h('p', { class: 'muted' }, `Review notes: ${a.review.notes}`) : null),
    articleFeedbackPanel(feedback),
    a.status === 'published' ? hindiPanel(a, questions.filter((q) => q.status === 'published'), hindi, reload) : null,
    h('div', { class: 'panel' }, h('h1', {}, `Questions (${questions.length})`), questions.map((q) => questionCard(q, a, reload))),
    h('div', { class: 'panel' },
      h('h1', {}, 'Provenance & history'),
      h('p', { class: 'muted' }, `Generated by ${a.generation?.provider || '—'} ${a.generation?.model || ''} · prompt ${a.generation?.promptVersion || '—'} · ${fmt(a.generation?.generatedAt)}`),
      revisions.length ? h('p', { class: 'muted' }, 'Published versions: ', revisions.map((r) => `v${r.version} (${r.reason || ''})`).join(', ')) : null,
      h('ul', {}, history.map((e) => h('li', { class: 'muted' }, `${fmt(e.createdAt)} — ${e.actor?.name || 'unknown'}: ${e.action}`))),
      a.generation?.rawOutput ? h('details', {}, h('summary', {}, 'Raw AI output'), h('pre', {}, a.generation.rawOutput)) : null));
}

/** Row of exam checkboxes; `.value()` returns the ticked keys. */
function examPicker(selected = []) {
  const boxes = Object.entries(EXAMS).map(([k, label]) => {
    const box = h('input', { type: 'checkbox', checked: selected.includes(k), 'data-k': k });
    return h('label', { style: 'display:inline-flex;gap:4px;margin-right:12px;font-weight:normal' }, box, label);
  });
  const el = h('div', {}, ...boxes);
  el.value = () => boxes.map((l) => l.querySelector('input')).filter((b) => b.checked).map((b) => b.dataset.k);
  return el;
}

function newArticleView() {
  const f = {
    title: h('input'), summary: h('textarea'), body: h('textarea', { style: 'min-height:200px' }),
    upscRelevance: h('textarea'), keyPoints: h('textarea', { placeholder: 'One per line' }),
    gsPaper: h('select', {}, ['GS1', 'GS2', 'GS3', 'GS4', 'PRELIMS'].map((p) => h('option', {}, p))),
    subjects: h('input', { placeholder: 'e.g. polity, governance' }),
    exams: examPicker(['upsc', 'state-psc']),
    sourceUrl: h('input', { type: 'url', placeholder: 'https://…' }), sourcePublisher: h('input'),
    facts: h('textarea', { placeholder: 'One checkable claim per line' }),
  };
  return h('div', { class: 'panel' },
    h('h1', {}, 'Write an article'),
    h('p', { class: 'muted' }, 'Hand-written articles go to the review queue like generated ones. Add questions from the article page after saving.'),
    ...Object.entries(f).flatMap(([k, el]) => [h('label', {}, k), el]),
    h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { class: 'primary', onclick: () => guarded(async () => {
      const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
      const r = await api('/admin/articles', { method: 'POST', body: {
        title: f.title.value, summary: f.summary.value, body: f.body.value, upscRelevance: f.upscRelevance.value,
        keyPoints: lines(f.keyPoints.value),
        tags: { exams: f.exams.value(), gsPaper: f.gsPaper.value, subjects: f.subjects.value.split(',').map((s) => s.trim()).filter(Boolean) },
        sources: [{ url: f.sourceUrl.value, publisher: f.sourcePublisher.value || undefined }],
        factsToVerify: lines(f.facts.value),
      } });
      location.hash = `#/article/${r.article._id}`;
    }) }, 'Save to review queue')));
}

async function quizzesView() {
  const { items } = await api('/admin/quizzes?limit=30');
  return h('div', { class: 'panel' },
    h('h1', {}, 'Quizzes'),
    h('p', { class: 'muted' }, 'The daily quiz is built automatically from newly published questions by the daily-quiz job.'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Title'), h('th', {}, 'Type'), h('th', {}, 'Questions'), h('th', {}, 'Status'), h('th', {}, 'Published'), h('th', {}))),
      h('tbody', {}, items.map((q) => h('tr', {},
        h('td', {}, q.title), h('td', {}, q.type), h('td', {}, String(q.questions.length)), h('td', {}, badge(q.status)), h('td', { class: 'muted' }, fmt(q.publishedAt)),
        h('td', {}, q.status === 'draft' ? h('button', { onclick: () => guarded(async () => { await api(`/admin/quizzes/${q._id}/publish`, { method: 'POST' }); render(); }) }, 'Publish') : null))))));
}

const HINDI_STATE = { missing: 'not translated', outdated: 'outdated (English changed)', in_review: 'waiting for review', published: 'published' };

/** Hindi review: English and Hindi side by side, editable, then publish. */
function hindiPanel(a, questions, hindi, reload) {
  const t = a.translations?.hi;
  const current = hindi.article === 'in_review' || hindi.article === 'published';
  const field = (label, en, el) => h('div', { class: 'pair' },
    h('div', {}, h('label', {}, `${label} (English)`), h('div', { class: 'en' }, en || '—')),
    h('div', {}, h('label', {}, `${label} (हिंदी)`), el));
  const f = current ? {
    title: h('input', { value: t.title, lang: 'hi' }),
    summary: h('textarea', { lang: 'hi' }, t.summary),
    body: h('textarea', { lang: 'hi', style: 'min-height:220px' }, t.body),
    keyPoints: h('textarea', { lang: 'hi' }, (t.keyPoints || []).join('\n')),
    upscRelevance: h('textarea', { lang: 'hi' }, t.upscRelevance || ''),
  } : null;
  const waiting = hindi.article === 'in_review' || hindi.questions.some((q) => q.state === 'in_review');

  const qBlocks = questions.map((q) => {
    const state = hindi.questions.find((x) => x.id === q._id)?.state || 'missing';
    const qt = q.translations?.hi;
    if (!(state === 'in_review' || state === 'published')) {
      return h('div', { class: 'q' }, h('p', { class: 'muted' }, `Question: Hindi ${HINDI_STATE[state]}`), h('p', {}, q.stem));
    }
    const stem = h('textarea', { lang: 'hi' }, qt.stem);
    const opts = qt.options.map((o) => h('input', { value: o, lang: 'hi' }));
    const expl = h('textarea', { lang: 'hi' }, qt.explanation);
    return h('div', { class: 'q' },
      h('div', { class: 'row' }, badge(state), h('span', { class: 'muted' }, `Correct answer: ${String.fromCharCode(65 + q.correctIndex)}`)),
      field('Question', q.stem, stem),
      ...q.options.map((o, i) => field(`Option ${String.fromCharCode(65 + i)}`, o, opts[i])),
      field('Explanation', q.explanation, expl),
      h('button', { onclick: () => guarded(async () => {
        await api(`/admin/questions/${q._id}/translations/hi`, { method: 'PATCH', body: { stem: stem.value, options: opts.map((x) => x.value), explanation: expl.value } });
        toast('Hindi question saved');
      }) }, 'Save question'));
  });

  return h('div', { class: 'panel' },
    h('div', { class: 'row' }, h('h1', { style: 'margin:0' }, 'Hindi'), badge(hindi.article.replace(' ', '_')), h('span', { class: 'muted' }, `Article: ${HINDI_STATE[hindi.article]}`)),
    h('p', { class: 'muted' }, 'The Hindi is translated from the approved English. Check it side by side: names, numbers, legal terms and that each option means the same as in English. Readers see Hindi only after you publish it.'),
    hindi.error ? h('p', { class: 'error-text' }, `Last translation failed (${hindi.error.attempts}×): ${hindi.error.message}`) : null,
    hindi.warnings.length ? h('div', { class: 'panel notice' }, h('strong', {}, 'Automatic checks: '), h('ul', {}, hindi.warnings.map((w) => h('li', {}, w)))) : null,
    current ? [
      field('Title', a.title, f.title),
      field('Summary', a.summary, f.summary),
      field('Explainer', a.body, f.body),
      field('Key points (one per line)', (a.keyPoints || []).join('\n'), f.keyPoints),
      field('Why it matters for exams', a.upscRelevance, f.upscRelevance),
      h('button', { onclick: () => guarded(async () => {
        await api(`/admin/articles/${a._id}/translations/hi`, { method: 'PATCH', body: {
          title: f.title.value, summary: f.summary.value, body: f.body.value, upscRelevance: f.upscRelevance.value,
          keyPoints: f.keyPoints.value.split('\n').map((x) => x.trim()).filter(Boolean),
        } });
        toast('Hindi article saved');
      }) }, 'Save article text'),
      h('h2', {}, 'Questions'),
      qBlocks,
    ] : h('p', {}, hindi.article === 'outdated' ? 'The English was corrected, so the old Hindi is hidden from readers. A new translation is made on the next translate-content run.' : 'Not translated yet. It is translated on the next translate-content run.'),
    h('div', { class: 'row', style: 'margin-top:12px' },
      waiting ? h('button', { class: 'primary', onclick: () => guarded(async () => {
        const r = await api(`/admin/articles/${a._id}/translations/hi/publish`, { method: 'POST' });
        toast(`Hindi published (${r.published} ${r.published === 1 ? 'part' : 'parts'})${r.pendingQuestions ? `; ${r.pendingQuestions} question(s) still need translating` : ''}`);
        reload();
      }) }, 'Publish Hindi') : null,
      hindi.article !== 'published' || waiting ? h('button', { onclick: () => guarded(async () => {
        if (waiting && !confirm('Discard the Hindi waiting for review (including your edits) and translate again?')) return;
        toast('Translating…');
        const r = await api(`/admin/articles/${a._id}/translations/hi/retranslate`, { method: 'POST' });
        toast(r.outcome === 'translated' ? 'New Hindi translation ready for review' : r.outcome === 'failed' ? 'Translation failed checks; see the message above' : 'Already up to date');
        reload();
      }) }, current ? 'Translate again' : 'Translate now') : null));
}

async function hindiView() {
  const status = new URLSearchParams(location.hash.split('?')[1] || '').get('s') || 'in_review';
  const { items } = await api(`/admin/translations?status=${status}`);
  const tab = (s, label) => h('a', { href: `#/hindi?s=${s}`, style: s === status ? 'font-weight:700;text-decoration:underline' : '' }, label);
  return h('div', { class: 'panel' },
    h('h1', {}, 'Hindi'),
    h('div', { class: 'row', style: 'margin-bottom:12px' }, tab('in_review', 'Waiting for review'), tab('failed', 'Translation failed'), tab('pending', 'Not yet translated')),
    items.length ? h('table', {}, h('tbody', {}, items.map((a) => h('tr', {},
      h('td', {}, h('a', { href: `#/article/${a._id}` }, a.title), a.titleHi ? h('div', { class: 'muted', lang: 'hi' }, a.titleHi) : null, a.error ? h('div', { class: 'error-text' }, a.error) : null),
      h('td', { class: 'muted' }, fmt(a.publishedAt))))))
      : h('p', { class: 'muted' }, status === 'in_review' ? 'Nothing waiting for Hindi review.' : status === 'failed' ? 'No failed translations.' : 'Every published article has a Hindi translation.'));
}

/** Exam dates for the app's countdown ("UPSC Prelims in 142 days"). Admins edit them. */
async function examDatesPanel() {
  const { settings } = await api('/admin/settings');
  const isAdmin = me.role === 'admin';
  const today = new Date().toISOString().slice(0, 10);
  const tbody = h('tbody');
  const addRow = (e = {}) => {
    const row = h('tr', {},
      h('td', {}, h('select', { 'data-f': 'exam', disabled: !isAdmin, 'aria-label': 'Exam' }, Object.entries(EXAMS).map(([k, label]) => h('option', { value: k, selected: k === (e.exam || 'upsc') }, label)))),
      h('td', {}, h('input', { 'data-f': 'name', value: e.name || '', placeholder: 'UPSC Prelims 2027', disabled: !isAdmin, 'aria-label': 'Name' })),
      h('td', {}, h('input', { 'data-f': 'nameHi', value: e.nameHi || '', placeholder: 'यूपीएससी प्रारंभिक परीक्षा 2027', lang: 'hi', disabled: !isAdmin, 'aria-label': 'Name in Hindi' })),
      h('td', {}, h('input', { 'data-f': 'date', type: 'date', value: e.date || '', disabled: !isAdmin, 'aria-label': 'Date', style: 'width:auto' }),
        e.date && e.date < today ? h('span', { class: 'muted' }, ' passed') : null),
      isAdmin ? h('td', {}, h('button', { onclick: () => row.remove() }, 'Remove')) : h('td'));
    tbody.append(row);
  };
  (settings.examDates || []).forEach(addRow);
  const save = () => guarded(async () => {
    const examDates = [...tbody.querySelectorAll('tr')].map((tr) => Object.fromEntries([...tr.querySelectorAll('[data-f]')].map((el) => [el.dataset.f, el.value.trim()])))
      .filter((e) => e.name || e.date);
    await api('/admin/settings', { method: 'PATCH', body: { examDates } });
    toast('Exam dates saved'); render();
  });
  return h('div', { class: 'panel' },
    h('h1', {}, 'Exam dates (app countdown)'),
    h('p', { class: 'muted' }, 'The app shows “UPSC Prelims 2027 in 142 days” on the home screen for the first upcoming exam the user has picked (UPSC if they picked none). Past dates are hidden automatically. Use official dates; leave empty to show no countdown. Needs app version 1.2.0 or later.'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Exam'), h('th', {}, 'Name'), h('th', {}, 'Name in Hindi'), h('th', {}, 'Date'), h('th', {}))), tbody),
    isAdmin ? h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { onclick: () => addRow() }, 'Add exam'),
      h('button', { class: 'primary', onclick: save }, 'Save')) : h('p', { class: 'muted' }, 'Only admins can change this'));
}

async function pipelineView() {
  const [dash, runs, failed, autoPanel, examPanel] = await Promise.all([api('/admin/dashboard'), api('/admin/jobs/runs?limit=20'), api('/admin/raw-items?status=failed&limit=20'), autoPublishPanel(), examDatesPanel()]);
  const isAdmin = me.role === 'admin';
  const counts = (o) => Object.entries(o).map(([k, v]) => `${k.replace('_', ' ')}: ${v}`).join(' · ') || '—';
  return h('div', {},
    autoPanel,
    examPanel,
    h('div', { class: 'panel' },
      h('h1', {}, 'Content status'),
      h('p', {}, h('strong', {}, 'Feed items: '), counts(dash.rawItems)),
      h('p', {}, h('strong', {}, 'Articles: '), counts(dash.articles)),
      h('p', {}, h('strong', {}, 'Questions: '), counts(dash.questions)),
      h('p', {}, h('strong', {}, 'Hindi: '), `waiting for review: ${dash.hindi.inReview} · failed: ${dash.hindi.failed} · not yet translated: ${dash.hindi.pending} `, h('a', { href: '#/hindi' }, 'open'))),
    h('div', { class: 'panel' },
      h('h1', {}, 'Jobs'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Job'), h('th', {}, 'Schedule (IST)'), h('th', {}, 'Last run'), h('th', {}))),
        h('tbody', {}, dash.jobs.map((j) => h('tr', {},
          h('td', {}, j.name), h('td', { class: 'muted' }, j.schedule),
          h('td', {}, j.lastRun ? [badge(j.lastRun.status), h('span', { class: 'muted' }, ` ${fmt(j.lastRun.startedAt)}`)] : h('span', { class: 'muted' }, 'never')),
          h('td', {}, isAdmin ? h('button', { onclick: () => guarded(async () => { await api(`/admin/jobs/${j.name}/run`, { method: 'POST' }); toast(`${j.name} started`); }) }, 'Run now') : null))))),
      h('h2', {}, 'Recent runs'),
      h('table', {}, h('tbody', {}, runs.items.map((r) => h('tr', {},
        h('td', {}, r.name), h('td', {}, badge(r.status)), h('td', { class: 'muted' }, fmt(r.startedAt)),
        h('td', { class: 'muted' }, r.durationMs != null ? `${Math.round(r.durationMs / 1000)}s` : ''),
        h('td', {}, h('pre', {}, r.error ? r.error.split('\n')[0] : JSON.stringify(r.stats || {})))))))),
    h('div', { class: 'panel' },
      h('h1', {}, `Failed feed items (${failed.total})`),
      failed.items.length ? h('table', {}, h('tbody', {}, failed.items.map((i) => h('tr', {},
        h('td', {}, h('a', { href: i.url, target: '_blank', rel: 'noopener noreferrer' }, i.title)),
        h('td', { class: 'muted' }, i.lastError || ''),
        h('td', {}, isAdmin ? h('button', { onclick: () => guarded(async () => { await api(`/admin/raw-items/${i._id}/retry`, { method: 'POST' }); render(); }) }, 'Retry') : null))))) : h('p', { class: 'muted' }, 'None.')));
}

async function usersView() {
  const search = h('input', { placeholder: 'Search by email', value: new URLSearchParams(location.hash.split('?')[1] || '').get('q') || '' });
  const q = search.value.trim();
  const { items, total } = await api(`/admin/users?limit=50${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  const grant = (u, days) => guarded(async () => {
    const until = days ? new Date(Date.now() + days * 86400000).toISOString() : null;
    await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { premiumUntil: until } });
    toast(days ? `Gave ${u.email} ${days} days of Premium` : `Removed complimentary Premium from ${u.email}`);
    render();
  });
  return h('div', { class: 'panel' },
    h('h1', {}, `Users (${total})`),
    h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); location.hash = `#/users?q=${encodeURIComponent(search.value.trim())}`; } }, search, h('button', { type: 'submit' }, 'Search')),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'User'), h('th', {}, 'Role'), h('th', {}, 'Premium'), h('th', {}))),
      h('tbody', {}, items.map((u) => h('tr', {},
        h('td', {}, u.name, h('div', { class: 'muted' }, `${u.email}${u.emailVerified ? '' : ' · not verified'} · ${u.signInMethods.join(', ')}`)),
        h('td', {}, u.role, u.disabled ? h('span', { class: 'badge rejected', style: 'margin-left:6px' }, 'disabled') : null),
        h('td', { class: 'muted' }, u.premium?.until && new Date(u.premium.until) > new Date() ? `${u.premium.plan} · until ${fmt(u.premium.until)}${u.premium.status === 'cancelled' ? ' (cancelled)' : ''}` : '—'),
        h('td', {}, h('div', { class: 'row' },
          u.premium?.source === 'razorpay' && new Date(u.premium.until) > new Date() ? h('span', { class: 'muted' }, 'Paid subscriber') : [
            h('button', { onclick: () => grant(u, 30) }, '+30 days'),
            h('button', { onclick: () => grant(u, 365) }, '+1 year'),
            u.premium?.source === 'admin' ? h('button', { class: 'danger', onclick: () => grant(u, 0) }, 'Remove') : null,
          ])))))));
}

async function auditView() {
  const { items } = await api('/admin/audit?limit=50');
  return h('div', { class: 'panel' }, h('h1', {}, 'Audit log'),
    h('table', {}, h('tbody', {}, items.map((e) => h('tr', {},
      h('td', { class: 'muted' }, fmt(e.createdAt)), h('td', {}, e.actor?.name || '—'), h('td', {}, e.action),
      h('td', {}, e.entityType === 'Article' ? h('a', { href: `#/article/${e.entityId}` }, 'article') : e.entityType),
      h('td', { class: 'muted' }, e.details ? JSON.stringify(e.details) : ''))))));
}

// ---------- router ----------
async function render() {
  const hash = location.hash || '#/review';
  if (!token()) {
    document.getElementById('nav').hidden = true;
    document.getElementById('who').textContent = '';
    app.replaceChildren(loginView());
    return;
  }
  if (!me) {
    try { me = (await api('/auth/me')).user; } catch { return; }
  }
  document.getElementById('nav').hidden = false;
  document.getElementById('who').replaceChildren(`${me.name} (${me.role}) `, h('button', { onclick: logout }, 'Sign out'));

  app.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
  try {
    const [, route, id] = hash.split('/');
    let view;
    if (route === 'article' && id) view = await articleView(id);
    else if (route === 'articles') view = await articleListView('', 'All content');
    else if (route === 'new') view = newArticleView();
    else if (route === 'quizzes') view = await quizzesView();
    else if (route === 'pipeline') view = await pipelineView();
    else if (route === 'audit') view = await auditView();
    else if (route && route.startsWith('hindi')) view = await hindiView();
    else if (route && route.startsWith('users')) view = await usersView();
    else if (route && route.startsWith('feedback')) view = await feedbackView();
    else if (route && route.startsWith('suggestions')) view = await suggestionsView();
    else view = await articleListView('in_review', 'Review queue');
    app.replaceChildren(view);
  } catch (err) {
    app.replaceChildren(h('div', { class: 'panel' }, h('p', {}, err.message)));
  }
}

window.addEventListener('hashchange', render);
render();
