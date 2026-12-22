'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupDb, teardownDb, clearDb, http, makeUser } = require('./helpers');
const config = require('../src/config');
const { parseGeneratedOutput } = require('../src/modules/pipeline/prompts');
const { generateContent } = require('../src/modules/pipeline/generate');
const { scoreRecent } = require('../src/modules/pipeline/score');
const { createMockProvider } = require('../src/modules/pipeline/ai/mock');
const { updateSettings } = require('../src/modules/settings/settings');
const { RawItem } = require('../src/modules/pipeline/rawItem.model');
const { Article } = require('../src/modules/content/article.model');

const saved = { ...config.pipeline };
before(() => setupDb(__filename));
after(async () => { Object.assign(config.pipeline, saved); await teardownDb(); });
beforeEach(async () => {
  await clearDb();
  Object.assign(config.pipeline, saved);
  await updateSettings({ autoPublish: true });
});

let n = 0;
async function queue(titles) {
  await RawItem.create(titles.map((title) => {
    n += 1;
    return { url: `https://news.test/imp-${n}-${Date.now()}`, feedId: 'test', publisher: 'Test Times', title, description: `Details ${n}.`, publishedAt: new Date() };
  }));
  return generateContent({ provider: createMockProvider(), limit: titles.length, concurrency: 1 });
}

const base = { relevant: true, relevanceReason: 'x', title: 'A policy headline here', summary: 'A summary long enough for validation.', body: 'b'.repeat(60), keyPoints: ['k'], upscRelevance: 'Relevant to GS2 topics', exams: ['upsc'], gsPaper: 'GS2', subjects: ['polity'], keywords: [], factsToVerify: [], questions: [{ stem: 'A question stem here?', options: ['a', 'b', 'c', 'd'], correctIndex: 0, explanation: 'Because a is right.', difficulty: 'easy' }] };

test('importance from the AI is cleaned up', () => {
  assert.equal(parseGeneratedOutput({ ...base, importance: '4' }).data.importance, 4);
  assert.equal(parseGeneratedOutput({ ...base, importance: 7.2 }).data.importance, 5);
  assert.equal(parseGeneratedOutput({ ...base, importance: 0 }).data.importance, 1);
  assert.equal(parseGeneratedOutput({ ...base }).data.importance, 3, 'missing rating waits for an editor');
});

test('low-importance stories are skipped; middling ones wait for an editor; important ones publish', async () => {
  const s = await queue(['Minor district seminar [low]', 'State follow-up story [mid]', 'Cabinet approves national scheme']);
  assert.equal(s.skipped, 1);
  assert.equal(s.held, 1);
  assert.equal(s.published, 1);

  const low = await RawItem.findOne({ title: /\[low\]/ });
  assert.match(low.skipReason, /Low importance \(2\/5\)/);
  const mid = await Article.findOne({ title: /\[mid\]/ });
  assert.equal(mid.status, 'in_review');
  assert.equal(mid.review.held, true);
  assert.match(mid.review.notes, /Importance 3 of 5 is below the auto-publish level/);
  const top = await Article.findOne({ title: /national scheme/ });
  assert.equal(top.status, 'published');
  assert.equal(top.importance, 4);
});

test('the daily cap and the per-subject cap keep the feed short and balanced', async () => {
  config.pipeline.dailyPublishCap = 3;
  config.pipeline.subjectDailyCap = 2;
  // The mock tags every story with the same main subject (governance).
  const s = await queue(['Story one', 'Story two', 'Story three']);
  assert.equal(s.published, 2);
  assert.equal(s.held, 1);
  const held = await Article.findOne({ 'review.held': true });
  assert.match(held.review.notes, /limit of 2 articles on governance/);

  config.pipeline.subjectDailyCap = 10;
  const s2 = await queue(['Story four', 'Story five']);
  assert.equal(s2.published, 1, 'daily cap of 3 reached');
  const capped = await Article.find({ title: { $in: ['Story four', 'Story five'] }, 'review.held': true });
  assert.equal(capped.length, 1);
  assert.match(capped[0].review.notes, /Today's limit of 3 published articles/);
});

test('lists hide marginal articles and can rank by importance', async () => {
  await updateSettings({ autoPublish: false });
  const mk = (title, importance, hoursAgo) => Article.create({
    slug: title.toLowerCase().replace(/\W+/g, '-'), title, summary: 'A summary long enough.', body: 'Body text '.repeat(20),
    tags: { gsPaper: 'GS2', subjects: ['polity'] }, sources: [{ url: `https://x.test/${title}` }],
    status: 'published', publishedAt: new Date(Date.now() - hoursAgo * 3600 * 1000), importance,
  });
  await mk('Marginal foreign story', 2, 1);
  await mk('Useful follow up', 3, 2);
  await mk('Must know judgment', 5, 3);
  await mk('Unrated older article', undefined, 4);
  await mk('Important but old', 4, 60);

  const latest = await http().get('/api/v1/articles');
  assert.deepEqual(latest.body.items.map((a) => a.title), ['Useful follow up', 'Must know judgment', 'Unrated older article', 'Important but old']);
  assert.equal(latest.body.items[1].importance, 5);

  const top = await http().get('/api/v1/articles?sort=top&since=36&minImportance=4');
  assert.deepEqual(top.body.items.map((a) => a.title), ['Must know judgment']);
});

test('backlog job rates unrated articles; low-rated ones drop out of lists', async () => {
  for (const title of ['Ceuta minors stranded [low]', 'Budget announcement', 'State report [mid]']) {
    await Article.create({
      slug: title.toLowerCase().replace(/\W+/g, '-'), title, summary: 'A summary long enough.', body: 'Body text '.repeat(20),
      tags: { gsPaper: 'GS2', subjects: ['polity'] }, sources: [{ url: `https://x.test/${title}` }], status: 'published', publishedAt: new Date(),
    });
  }
  const s = await scoreRecent({ provider: createMockProvider() });
  assert.deepEqual({ scored: s.scored, hidden: s.hidden, remaining: s.remaining }, { scored: 3, hidden: 1, remaining: 0 });
  const list = await http().get('/api/v1/articles');
  assert.ok(!list.body.items.some((a) => /Ceuta/.test(a.title)));
  assert.equal(list.body.total, 2);
  assert.equal((await scoreRecent({ provider: createMockProvider() })).checked, 0, 'nothing left to rate');
});

test('editors can change importance without it counting as a correction', async () => {
  const editor = await makeUser('editor');
  const a = await Article.create({
    slug: 'editable', title: 'Editable story', summary: 'A summary long enough.', body: 'Body text '.repeat(20),
    tags: { gsPaper: 'GS2', subjects: ['polity'] }, sources: [{ url: 'https://x.test/e' }], status: 'published', publishedAt: new Date(), importance: 3,
  });
  const r = await http().patch(`/api/v1/admin/articles/${a._id}`).set(editor.auth).send({ importance: 5 });
  assert.equal(r.status, 200);
  assert.equal(r.body.article.importance, 5);
  assert.equal(r.body.article.version, 1);
  const queue2 = await http().get('/api/v1/admin/articles?status=in_review').set(editor.auth);
  assert.equal(queue2.status, 200);
});
