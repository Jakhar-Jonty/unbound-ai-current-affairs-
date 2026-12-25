'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setupDb, teardownDb, clearDb } = require('./helpers');
const { generateContent } = require('../src/modules/pipeline/generate');
const { createMockProvider } = require('../src/modules/pipeline/ai/mock');
const { buildUserPrompt, parseGeneratedOutput } = require('../src/modules/pipeline/prompts');
const { updateSettings } = require('../src/modules/settings/settings');
const { RawItem } = require('../src/modules/pipeline/rawItem.model');
const { Article } = require('../src/modules/content/article.model');

before(() => setupDb(__filename));
after(teardownDb);
beforeEach(async () => { await clearDb(); await updateSettings({ autoPublish: true }); });

let n = 0;
async function story(title, description = 'Details of the event.') {
  n += 1;
  await RawItem.create({ url: `https://news.test/dup-${n}`, feedId: 't', publisher: 'Test Times', title, description, publishedAt: new Date() });
  return generateContent({ provider: createMockProvider(), limit: 1, concurrency: 1 });
}

/** Records every prompt and returns the mock's answer. */
function recording() {
  const mock = createMockProvider();
  const calls = [];
  return { ...mock, calls, async generateJSON(args) { calls.push(args); return mock.generateJSON(args); } };
}

test('a repeat of a published story is skipped and linked to the original', async () => {
  await story('Explosion at Chinakuri coal mine in West Bengal kills nine workers', 'A blast at the Chinakuri mine in Kulti killed nine.');
  const original = await Article.findOne();
  assert.equal(original.status, 'published');

  const s = await story('[dup] Chinakuri mine blast: rescue teams search for trapped miners', 'Rescue work continued at the Chinakuri mine in Kulti.');
  assert.equal(s.duplicates, 1);
  assert.equal(s.created, 0);
  assert.equal(await Article.countDocuments(), 1);
  const item = await RawItem.findOne({ title: /^\[dup\]/ });
  assert.equal(item.status, 'skipped');
  assert.match(item.skipReason, /^duplicate_story: Same event as: Explosion at Chinakuri/);
  assert.equal(String(item.article), String(original._id));
});

test('a repeat of a story still in review adds its source there', async () => {
  await updateSettings({ autoPublish: false });
  await story('Lok Sabha passes the Banking Laws Amendment Bill 2026', 'The bill raises the FDI cap in public sector banks.');
  const s = await story('[dup] Banking bill cleared by Lok Sabha after debate', 'Members debated the FDI cap in public sector banks.');
  assert.equal(s.attached, 1);
  const [a] = await Article.find();
  assert.equal(a.sources.length, 2);
  assert.equal(a.sources[1].addedLater, true);
});

test('the AI sees the most similar recent articles; an unknown duplicate id is ignored', async () => {
  await story('Cabinet approves National Critical Minerals Mission with Rs 16,300 crore outlay', 'Mission covers exploration and processing parks.');
  await story('Supreme Court upholds the validity of the Places of Worship Act', 'A constitution bench ruled on the 1991 law.');
  const p = recording();
  await RawItem.create({ url: 'https://news.test/minerals-2', feedId: 't', publisher: 'Test Times', title: 'Critical minerals mission: what the Cabinet approved', description: 'Processing parks and exploration funding.', publishedAt: new Date() });
  await generateContent({ provider: p, limit: 1, concurrency: 1 });
  const { prompt, context } = p.calls[0];
  assert.match(prompt, /Already covered in the last few days/);
  assert.match(prompt, /Critical Minerals Mission/);
  assert.equal(context.recent[0].title, 'Cabinet approves National Critical Minerals Mission with Rs 16,300 crore outlay', 'most similar first');

  // A duplicate id that wasn't offered (made up by the model) changes nothing.
  const bogus = parseGeneratedOutput({ relevant: false, relevanceReason: 'x', duplicateOf: '64b000000000000000000000' });
  assert.equal(bogus.success, true);
  assert.equal(buildUserPrompt([{ title: 'T', description: 'D', publisher: 'P', url: 'https://x' }]).includes('Already covered'), false, 'no list when nothing is recent');
});

test('safety net: a near-identical new article waits for an editor instead of auto-publishing', async () => {
  await story('India and US sign interim bilateral trade agreement', 'The deal cuts tariffs on several goods.');
  const s = await story('India US interim bilateral trade agreement signed', 'Tariffs on several goods will be cut under the deal.');
  assert.equal(s.held, 1);
  const second = await Article.findOne({ title: 'India US interim bilateral trade agreement signed' });
  assert.equal(second.status, 'in_review');
  assert.equal(second.review.held, true);
  assert.match(second.review.notes, /^Possible duplicate of “India and US sign interim bilateral trade agreement” \(published\)/);

  // A different story on the same day is published as usual.
  const other = await story('RBI keeps repo rate unchanged at 5.5 percent', 'The Monetary Policy Committee voted to hold rates.');
  assert.equal(other.published, 1);
});
