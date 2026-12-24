'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupDb, teardownDb, clearDb, http, makeUser } = require('./helpers');
const { Suggestion } = require('../src/modules/feedback/suggestion.model');

before(() => setupDb(__filename));
after(teardownDb);
beforeEach(clearDb);

const send = (auth, body) => http().post('/api/v1/me/suggestions').set(auth || {}).send(body);

test('signed-in users send suggestions; guests and bad input are refused', async () => {
  const reader = await makeUser('user');
  assert.equal((await send(null, { kind: 'idea', message: 'Add a dark mode' })).status, 401);
  for (const body of [{}, { kind: 'idea' }, { kind: 'wish', message: 'Hello there' }, { kind: 'idea', message: 'hey' }, { kind: 'idea', message: 'x'.repeat(2001) }]) {
    assert.equal((await send(reader.auth, body)).status, 400, JSON.stringify(body).slice(0, 40));
  }
  const r = await send(reader.auth, { kind: 'problem', message: '  The quiz timer froze on question 4  ', lang: 'hi', appVersion: '1.1.0', platform: 'android' });
  assert.equal(r.status, 201);
  const s = await Suggestion.findById(r.body.suggestion.id).lean();
  assert.equal(s.message, 'The quiz timer froze on question 4');
  assert.equal(s.status, 'new');
  assert.equal(s.appVersion, '1.1.0');
  assert.equal(s.lang, 'hi');
});

test('at most 5 suggestions a day per user', async () => {
  const reader = await makeUser('user');
  for (let i = 0; i < 5; i += 1) assert.equal((await send(reader.auth, { kind: 'idea', message: `Idea number ${i}` })).status, 201);
  const sixth = await send(reader.auth, { kind: 'idea', message: 'One more idea' });
  assert.equal(sixth.status, 429);
  assert.equal(sixth.body.error.code, 'too_many');
  const other = await makeUser('user');
  assert.equal((await send(other.auth, { kind: 'idea', message: 'My own idea' })).status, 201, 'limit is per user');
});

test('editors list, filter and mark suggestions; readers cannot; deletion removes them', async () => {
  const editor = await makeUser('editor');
  const reader = await makeUser('user');
  await send(reader.auth, { kind: 'idea', message: 'Weekly current affairs PDF' });
  await send(reader.auth, { kind: 'problem', message: 'Hindi text cut off on my phone' });

  assert.equal((await http().get('/api/v1/admin/suggestions').set(reader.auth)).status, 403);
  const list = await http().get('/api/v1/admin/suggestions').set(editor.auth);
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 2);
  assert.deepEqual(list.body.counts, { new: 2, seen: 0, done: 0 });
  assert.equal(list.body.items[0].kind, 'problem', 'newest first');
  assert.equal(list.body.items[0].user.email, undefined, 'no emails');

  const id = list.body.items[0].id;
  const done = await http().patch(`/api/v1/admin/suggestions/${id}`).set(editor.auth).send({ status: 'done', note: 'Fixed in 1.1.0' });
  assert.equal(done.status, 200);
  assert.equal(done.body.suggestion.status, 'done');
  const stored = await Suggestion.findById(id).lean();
  assert.ok(stored.handledAt);
  assert.equal(String(stored.handledBy), String(editor.user.id || editor.user._id));
  assert.equal((await http().patch(`/api/v1/admin/suggestions/${id}`).set(editor.auth).send({})).status, 400);
  const reopened = await http().patch(`/api/v1/admin/suggestions/${id}`).set(editor.auth).send({ status: 'new' });
  assert.equal(reopened.body.suggestion.status, 'new');
  assert.equal((await Suggestion.findById(id).lean()).handledAt, undefined);

  assert.equal((await http().get('/api/v1/admin/suggestions?status=new&kind=idea').set(editor.auth)).body.total, 1);
  assert.equal((await http().patch('/api/v1/admin/suggestions/0123456789abcdef01234567').set(editor.auth).send({ status: 'seen' })).status, 404);

  const { deleteAccount } = require('../src/modules/users/accountDeletion');
  const { User } = require('../src/modules/users/user.model');
  await deleteAccount(await User.findById(reader.user.id || reader.user._id));
  assert.equal(await Suggestion.countDocuments(), 0);
});

test('app ratings from the popup: rating required, message optional, averaged for editors', async () => {
  const editor = await makeUser('editor');
  const a = await makeUser('user');
  const b = await makeUser('user');
  assert.equal((await send(a.auth, { kind: 'app' })).status, 400, 'needs a rating');
  assert.equal((await send(a.auth, { kind: 'app', rating: 6 })).status, 400);
  assert.equal((await send(a.auth, { kind: 'app', rating: 4 })).status, 201, 'no message needed');
  assert.equal((await send(b.auth, { kind: 'app', rating: 1, message: 'Too many notifications' })).status, 201);
  assert.equal((await send(b.auth, { kind: 'idea', message: 'Add PDFs please', rating: 5 })).status, 201);
  assert.equal((await Suggestion.findOne({ kind: 'idea' }).lean()).rating, undefined, 'rating only kept for app ratings');

  const list = await http().get('/api/v1/admin/suggestions?kind=app').set(editor.auth);
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 2);
  assert.deepEqual(list.body.appRating, { count: 2, avg: 2.5, distribution: { 1: 1, 2: 0, 3: 0, 4: 1, 5: 0 } });
  assert.equal(list.body.items.find((s) => s.rating === 1).message, 'Too many notifications');
});

test('admins switch the feedback popup on for a period; the app reads it from /meta', async () => {
  const admin = await makeUser('admin');
  const editor = await makeUser('editor');
  const meta = async () => (await http().get('/api/v1/meta')).body.feedbackPrompt;
  assert.deepEqual(await meta(), { active: false, intervalDays: 3 }, 'off by default');

  const body = { feedbackPrompt: { enabled: true, intervalDays: 2, until: '2999-01-01' } };
  assert.equal((await http().patch('/api/v1/admin/settings').set(editor.auth).send(body)).status, 403, 'admins only');
  for (const bad of [{ enabled: true, intervalDays: 0, until: null }, { enabled: true, intervalDays: 3, until: '1 Jan' }, { enabled: 'yes', intervalDays: 3, until: null }]) {
    assert.equal((await http().patch('/api/v1/admin/settings').set(admin.auth).send({ feedbackPrompt: bad })).status, 400);
  }
  const r = await http().patch('/api/v1/admin/settings').set(admin.auth).send(body);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.settings.feedbackPrompt, body.feedbackPrompt);
  assert.deepEqual(await meta(), { active: true, intervalDays: 2 });

  // Past its end date it switches itself off.
  await http().patch('/api/v1/admin/settings').set(admin.auth).send({ feedbackPrompt: { enabled: true, intervalDays: 2, until: '2020-01-01' } });
  assert.equal((await meta()).active, false);
  await http().patch('/api/v1/admin/settings').set(admin.auth).send({ feedbackPrompt: { enabled: true, intervalDays: 5, until: null } });
  assert.deepEqual(await meta(), { active: true, intervalDays: 5 }, 'no end date');
});
