'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupDb, teardownDb, clearDb, http, makeUser } = require('./helpers');
const { publishedArticles, generateArticles } = require('./fixtures');
const { ArticleFeedback } = require('../src/modules/feedback/feedback.model');

before(() => setupDb(__filename));
after(teardownDb);
beforeEach(clearDb);

const url = (a) => `/api/v1/me/feedback/articles/${a._id}`;

test('a signed-in reader rates an article, edits it and removes it', async () => {
  const editor = await makeUser('editor');
  const reader = await makeUser('user');
  const [a] = await publishedArticles(1, editor.user._id);

  const none = await http().get(url(a)).set(reader.auth);
  assert.equal(none.status, 200);
  assert.equal(none.body.feedback, null);

  const r1 = await http().put(url(a)).set(reader.auth).send({ rating: 2, comment: '  Dates are wrong  ', lang: 'hi' });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.feedback.rating, 2);
  assert.equal(r1.body.feedback.comment, 'Dates are wrong');

  // Sending again replaces it; leaving the comment out clears it.
  const r2 = await http().put(url(a)).set(reader.auth).send({ rating: 4 });
  assert.equal(r2.body.feedback.rating, 4);
  assert.equal(r2.body.feedback.comment, '');
  assert.equal(await ArticleFeedback.countDocuments(), 1);
  const stored = await ArticleFeedback.findOne().lean();
  assert.equal(stored.articleVersion, a.version);
  assert.equal(stored.comment, undefined);

  const mine = await http().get(url(a)).set(reader.auth);
  assert.equal(mine.body.feedback.rating, 4);
  assert.match(mine.headers['cache-control'], /no-store/);

  // Another reader doesn't see it.
  const other = await makeUser('user');
  assert.equal((await http().get(url(a)).set(other.auth)).body.feedback, null);

  assert.equal((await http().delete(url(a)).set(reader.auth)).status, 204);
  assert.equal(await ArticleFeedback.countDocuments(), 0);
});

test('guests, bad input and unpublished articles are refused', async () => {
  const reader = await makeUser('user');
  const [a] = await publishedArticles(1);
  assert.equal((await http().get(url(a))).status, 401);
  assert.equal((await http().put(url(a)).send({ rating: 5 })).status, 401);

  for (const body of [{}, { rating: 0 }, { rating: 6 }, { rating: 3.5 }, { rating: '5' }, { rating: 5, comment: 'x'.repeat(1001) }]) {
    const r = await http().put(url(a)).set(reader.auth).send(body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal((await http().put('/api/v1/me/feedback/articles/nope').set(reader.auth).send({ rating: 5 })).status, 400);
  assert.equal((await http().put('/api/v1/me/feedback/articles/0123456789abcdef01234567').set(reader.auth).send({ rating: 5 })).status, 404);

  const [d] = await generateArticles(1);
  assert.notEqual(d.status, 'published');
  assert.equal((await http().put(url(d)).set(reader.auth).send({ rating: 5 })).status, 404);
  assert.equal(await ArticleFeedback.countDocuments(), 0);
});

test('editors see averages, lowest first, and comments; readers cannot', async () => {
  const editor = await makeUser('editor');
  const [good, bad] = await publishedArticles(2, editor.user._id);
  const readers = await Promise.all([1, 2, 3].map(() => makeUser('user')));
  for (const [i, r] of readers.entries()) {
    await http().put(url(good)).set(r.auth).send({ rating: 5 - (i === 2 ? 1 : 0) }); // 5, 5, 4
    await http().put(url(bad)).set(r.auth).send({ rating: 1 + i, comment: i === 0 ? 'Facts missing' : undefined }); // 1, 2, 3
  }

  assert.equal((await http().get('/api/v1/admin/feedback').set(readers[0].auth)).status, 403);
  assert.equal((await http().get('/api/v1/admin/feedback')).status, 401);

  const list = await http().get('/api/v1/admin/feedback').set(editor.auth);
  assert.equal(list.status, 200);
  assert.equal(list.body.overall.count, 6);
  assert.equal(list.body.overall.comments, 1);
  assert.deepEqual(list.body.overall.distribution, { 1: 1, 2: 1, 3: 1, 4: 1, 5: 2 });
  assert.equal(list.body.overall.avg, 3.33);
  assert.equal(list.body.total, 2);
  assert.equal(list.body.items[0].article.title, bad.title, 'lowest first');
  assert.equal(list.body.items[0].avg, 2);
  assert.equal(list.body.items[0].low, 2);
  assert.equal(list.body.items[1].avg, 4.67);

  const best = await http().get('/api/v1/admin/feedback?sort=highest').set(editor.auth);
  assert.equal(best.body.items[0].article.title, good.title);
  assert.equal((await http().get('/api/v1/admin/feedback?minRatings=4').set(editor.auth)).body.total, 0);
  assert.equal((await http().get('/api/v1/admin/feedback?days=5').set(editor.auth)).status, 400);

  const comments = await http().get('/api/v1/admin/feedback/comments?maxRating=2').set(editor.auth);
  assert.equal(comments.body.total, 1);
  assert.equal(comments.body.items[0].comment, 'Facts missing');
  assert.equal(comments.body.items[0].article.title, bad.title);
  assert.equal(comments.body.items[0].reader.email, undefined, 'no emails for editors');
  assert.equal(comments.body.items[0].reader.name, readers[0].user.name, 'full name');

  // All ratings (star-only too), and emails for admins.
  const admin = await makeUser('admin');
  const all = await http().get('/api/v1/admin/feedback/comments?withComment=false').set(admin.auth);
  assert.equal(all.body.total, 6);
  assert.ok(all.body.items.every((f) => f.reader.email && f.reader.name));

  const one = await http().get(`/api/v1/admin/articles/${bad._id}/feedback`).set(editor.auth);
  assert.equal(one.status, 200);
  assert.equal(one.body.count, 3);
  assert.equal(one.body.avg, 2);
  assert.equal(one.body.items.length, 3);
  const empty = await http().get('/api/v1/admin/articles/0123456789abcdef01234567/feedback').set(editor.auth);
  assert.deepEqual(empty.body, { count: 0, avg: null, items: [] });
});

test('deleting an account deletes its ratings', async () => {
  const reader = await makeUser('user');
  const [a] = await publishedArticles(1);
  await http().put(url(a)).set(reader.auth).send({ rating: 3, comment: 'ok' });
  const { deleteAccount } = require('../src/modules/users/accountDeletion');
  const { User } = require('../src/modules/users/user.model');
  await deleteAccount(await User.findById(reader.user.id || reader.user._id));
  assert.equal(await ArticleFeedback.countDocuments(), 0);
});
