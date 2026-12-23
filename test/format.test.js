'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupDb, teardownDb, clearDb, http } = require('./helpers');
const { parseGeneratedOutput, OUTPUT_JSON_SCHEMA } = require('../src/modules/pipeline/prompts');
const { validateTranslation } = require('../src/modules/pipeline/translatePrompts');
const { generateContent } = require('../src/modules/pipeline/generate');
const { translateContent } = require('../src/modules/pipeline/translate');
const { createMockProvider } = require('../src/modules/pipeline/ai/mock');
const { updateSettings } = require('../src/modules/settings/settings');
const { RawItem } = require('../src/modules/pipeline/rawItem.model');
const { Article } = require('../src/modules/content/article.model');

before(() => setupDb(__filename));
after(teardownDb);
beforeEach(async () => { await clearDb(); await updateSettings({ autoPublish: true }); });

const base = { relevant: true, relevanceReason: 'x', importance: 4, importanceReason: 'r', title: 'A policy headline here', summary: 'A summary long enough for validation.', body: 'b'.repeat(60), keyPoints: ['k'], upscRelevance: 'Relevant to GS2 topics', exams: ['upsc'], gsPaper: 'GS2', subjects: ['polity'], keywords: [], factsToVerify: [], questions: [{ stem: 'A question stem here?', options: ['a', 'b', 'c', 'd'], correctIndex: 0, explanation: 'Because a is right.', difficulty: 'easy' }] };

test('the schema asks for every revision section', () => {
  for (const f of ['summary', 'body', 'background', 'keyPoints', 'mainsAngle', 'upscRelevance']) assert.ok(OUTPUT_JSON_SCHEMA.required.includes(f), f);
  assert.deepEqual(OUTPUT_JSON_SCHEMA.properties.mainsAngle.required, ['points', 'question']);
});

test('missing or malformed optional sections are tidied, not fatal', () => {
  const r = parseGeneratedOutput({ ...base });
  assert.equal(r.success, true);
  assert.equal(r.data.background, '');
  assert.deepEqual(r.data.mainsAngle, { points: [], question: '' });
  const r2 = parseGeneratedOutput({ ...base, mainsAngle: { points: ['One', '', 7, 'Two'], question: 'Discuss.' } });
  assert.deepEqual(r2.data.mainsAngle, { points: ['One', 'Two'], question: 'Discuss.' });
});

test('new articles carry the sections through to the API, in English and Hindi', async () => {
  await RawItem.create({ url: 'https://news.test/format-1', feedId: 't', publisher: 'PIB', title: 'Cabinet approves national scheme 2026', description: 'The scheme covers 500 districts.', publishedAt: new Date() });
  await generateContent({ provider: createMockProvider(), limit: 1 });
  const a = await Article.findOne();
  assert.equal(a.status, 'published');
  assert.match(a.background, /constitutional and legal context/);
  assert.equal(a.mainsAngle.points.length, 3);

  const en = await http().get(`/api/v1/articles/${a._id}`);
  assert.match(en.body.article.background, /Background/);
  assert.equal(en.body.article.mainsAngle.points.length, 3);
  assert.match(en.body.article.mainsAngle.question, /15 marks/);
  assert.ok(en.body.article.readingMinutes >= 1);

  await translateContent({ provider: createMockProvider(), limit: 5 });
  const hi = await http().get(`/api/v1/articles/${a._id}?lang=hi`);
  assert.equal(hi.body.article.lang, 'hi');
  assert.match(hi.body.article.background, /हिंदी/);
  assert.equal(hi.body.article.mainsAngle.points.length, 3);
  assert.match(hi.body.article.mainsAngle.points[0], /हिंदी/);
});

test('older articles without the sections still read as before', async () => {
  const a = await Article.create({
    slug: 'legacy', title: 'Legacy article', summary: 'A summary long enough.', body: 'Body text '.repeat(20), keyPoints: ['One'],
    tags: { gsPaper: 'GS2', subjects: ['polity'] }, sources: [{ url: 'https://x.test/l' }], status: 'published', publishedAt: new Date(),
  });
  const r = await http().get(`/api/v1/articles/${a._id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.article.background, undefined);
  assert.equal(r.body.article.mainsAngle, undefined);
});

test('Hindi checks cover the new sections', () => {
  const article = { title: 'T', summary: 'S', body: 'Para one.', background: 'Set up in 1950.\n\nAmended in 1976.', keyPoints: [], mainsAngle: { points: ['Point on 73rd amendment', 'Second point'], question: 'Discuss.' }, upscRelevance: 'U' };
  const good = { title: 'शीर्षक', summary: 'सारांश सारांश', body: 'पहला अनुच्छेद यहाँ लिखा है और लंबा है।', background: '1950 में स्थापित किया गया।\n\n1976 में संशोधित किया गया।', keyPoints: [], mainsAngle: { points: ['73वें संशोधन पर बिंदु', 'दूसरा बिंदु'], question: 'विवेचना कीजिए।' }, upscRelevance: 'महत्व महत्व' };
  const opts = { article, includeArticle: true, questions: [] };
  assert.equal(validateTranslation({ article: good, questions: [] }, opts).success, true);

  const merged = validateTranslation({ article: { ...good, background: '1950 में स्थापित और 1976 में संशोधित।' }, questions: [] }, opts);
  assert.match(merged.error, /background: expected 2 paragraphs/);
  const fewer = validateTranslation({ article: { ...good, mainsAngle: { points: ['केवल एक'], question: 'विवेचना कीजिए।' } }, questions: [] }, opts);
  assert.match(fewer.error, /mainsAngle.points: expected 2, got 1/);
  const lostNumber = validateTranslation({ article: { ...good, mainsAngle: { points: ['संशोधन पर बिंदु', 'दूसरा बिंदु'], question: 'विवेचना कीजिए।' } }, questions: [] }, opts);
  assert.match(lostNumber.error, /mainsAngle: numbers missing in Hindi: point 1 73/);

  // English without the sections: empty Hindi is fine.
  const plain = { ...article, background: '', mainsAngle: undefined };
  assert.equal(validateTranslation({ article: { ...good, background: '', mainsAngle: { points: [], question: '' } }, questions: [] }, { ...opts, article: plain }).success, true);
});
