'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupDb, teardownDb, clearDb, http, makeUser } = require('./helpers');
const { Article } = require('../src/modules/content/article.model');
const { localDateString } = require('../src/lib/dates');

before(() => setupDb(__filename));
after(teardownDb);
beforeEach(clearDb);

let n = 0;
function article({ importance = 4, hoursAgo = 1, keyPoints = ['Fact one', 'Fact two'], exams = ['upsc'], hindi = false, status = 'published' } = {}) {
  n += 1;
  return Article.create({
    slug: `a-${n}`, title: `Story ${n}`, summary: 'A summary long enough.', body: 'Body text '.repeat(20), keyPoints: keyPoints.map((k) => `${k} ${n}`),
    tags: { gsPaper: 'GS2', subjects: ['polity'], exams }, sources: [{ url: `https://x.test/${n}` }], status, importance, publishedAt: new Date(Date.now() - hoursAgo * 3600000), version: 1,
    ...(hindi ? { translations: { hi: { title: `खबर ${n}`, summary: 'सारांश', body: 'मुख्य भाग', keyPoints: keyPoints.map((k, i) => `तथ्य ${i + 1} ${n}`), upscRelevance: 'महत्व', status: 'published', sourceVersion: 1 } } } : {}),
  });
}

test('Today in 5 facts: one per story first, most important first, then second facts', async () => {
  const a = await article({ importance: 5 });
  const b = await article({ importance: 4 });
  const c = await article({ importance: 3 });
  await article({ importance: 2 }); // marginal: left out
  await article({ importance: 5, status: 'retracted' });
  await article({ importance: 5, hoursAgo: 60 }); // older than 36 h, enough recent ones
  const r = await http().get('/api/v1/facts/today');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.facts.map((f) => f.text), [`Fact one ${a.slug.slice(2)}`, `Fact one ${b.slug.slice(2)}`, `Fact one ${c.slug.slice(2)}`, `Fact two ${a.slug.slice(2)}`, `Fact two ${b.slug.slice(2)}`]);
  assert.equal(String(r.body.facts[0].articleId), String(a._id));
  assert.equal(r.body.facts[0].title, a.title);
  assert.equal(r.body.facts[0].subject, 'polity');
});

test('facts: exam filter, older stories when there are too few, Hindi with English fallback', async () => {
  await article({ exams: ['banking'] });
  const up = await article({ exams: ['upsc'], hoursAgo: 100 });
  const r = await http().get('/api/v1/facts/today?exams=upsc');
  assert.ok(r.body.facts.length >= 1);
  assert.ok(r.body.facts.every((f) => String(f.articleId) === String(up._id)), 'banking story left out; 4-day-old story used');

  await clearDb();
  await article({ hindi: true });
  await article({ hindi: true });
  const hi = await http().get('/api/v1/facts/today?lang=hi');
  assert.equal(hi.body.lang, 'hi');
  assert.match(hi.body.facts[0].text, /तथ्य/);
  assert.match(hi.body.facts[0].title, /खबर/);

  await clearDb();
  await article({});
  await article({});
  const fallback = await http().get('/api/v1/facts/today?lang=hi');
  assert.equal(fallback.body.lang, 'en', 'no Hindi yet: English facts, marked as English');
  assert.equal(fallback.body.facts.length, 4);
});

test('exam dates: admins set them, the app gets only upcoming ones, soonest first', async () => {
  const admin = await makeUser('admin');
  const editor = await makeUser('editor');
  const today = localDateString();
  const examDates = [
    { exam: 'ssc', name: 'SSC CGL', date: '2099-07-01' },
    { exam: 'upsc', name: 'UPSC Prelims', nameHi: 'यूपीएससी प्रारंभिक', date: '2099-05-24' },
    { exam: 'banking', name: 'Old exam', date: '2020-01-01' },
    { exam: 'railways', name: 'Today exam', date: today },
  ];
  assert.equal((await http().patch('/api/v1/admin/settings').set(editor.auth).send({ examDates })).status, 403);
  assert.equal((await http().patch('/api/v1/admin/settings').set(admin.auth).send({ examDates: [{ exam: 'upsc', name: 'X', date: '24-05-2099' }] })).status, 400);
  assert.equal((await http().patch('/api/v1/admin/settings').set(admin.auth).send({ examDates: [{ exam: 'nope', name: 'Xyz', date: '2099-05-24' }] })).status, 400);
  const ok = await http().patch('/api/v1/admin/settings').set(admin.auth).send({ examDates });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.settings.examDates.length, 4);

  const meta = await http().get('/api/v1/meta');
  assert.deepEqual(meta.body.examDates.map((e) => e.name), ['Today exam', 'UPSC Prelims', 'SSC CGL']);
  assert.equal(meta.body.examDates[1].nameHi, 'यूपीएससी प्रारंभिक');
  assert.equal(meta.body.examDates[0].nameHi, '');
});

test('the app meta has an empty exam list by default', async () => {
  const meta = await http().get('/api/v1/meta');
  assert.deepEqual(meta.body.examDates, []);
});
