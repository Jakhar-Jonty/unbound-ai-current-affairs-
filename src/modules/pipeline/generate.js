'use strict';
const { getSetting } = require('../settings/settings');
const config = require('../../config');
const { RawItem } = require('./rawItem.model');
const { Article } = require('../content/article.model');
const { Question } = require('../quiz/question.model');
const { uniqueSlug } = require('../content/content.service');
const { createProvider } = require('./ai');
const { PROMPT_VERSION, SYSTEM_PROMPT, buildUserPrompt, OUTPUT_JSON_SCHEMA, withArrayBounds, parseGeneratedOutput } = require('./prompts');
const { fetchText } = require('./ingest');
const { extractArticleText } = require('../../lib/text');
const { mapWithConcurrency } = require('../../lib/pool');
const { similarTo } = require('./similarity');

const STALE_PROCESSING_MS = 30 * 60 * 1000;
const MAX_SOURCES_PER_PROMPT = 4;
const RECENT_HOURS = 72;
const MAX_RECENT_IN_PROMPT = 5;

const stamp = () => ({ status: 'processing', processingStartedAt: new Date() });

/**
 * Atomically claims up to `limit` stories, higher-priority feeds first, then newest. For each, the lead item and every other
 * queued item in the same story are claimed together, so a story is written once.
 */
async function claimBatch(limit) {
  const stories = [];
  for (let i = 0; i < limit; i += 1) {
    const set = stamp();
    const lead = await RawItem.findOneAndUpdate(
      { status: 'new' },
      { $set: set, $inc: { attempts: 1 } },
      { sort: { priority: -1, publishedAt: -1 }, returnDocument: 'after' },
    );
    if (!lead) break;
    let items = [lead];
    if (lead.storyKey) {
      await RawItem.updateMany(
        { storyKey: lead.storyKey, status: 'new' },
        { $set: { status: 'processing', processingStartedAt: set.processingStartedAt }, $inc: { attempts: 1 } },
      );
      items = await RawItem.find({ storyKey: lead.storyKey, status: 'processing', processingStartedAt: set.processingStartedAt })
        .sort({ publishedAt: 1 });
    }
    stories.push(items);
  }
  return stories;
}

/** Items stuck in "processing" (e.g. the worker crashed) go back to the queue. */
async function recoverStale() {
  const r = await RawItem.updateMany(
    { status: 'processing', processingStartedAt: { $lt: new Date(Date.now() - STALE_PROCESSING_MS) } },
    { $set: { status: 'new' } },
  );
  return r.modifiedCount;
}

async function loadFullText(item, fetchImpl) {
  if (!config.pipeline.fetchFullText) return '';
  try {
    return extractArticleText(await fetchText(item.url, { fetchImpl, timeoutMs: 15000 }));
  } catch {
    return ''; // Fall back to the feed summary.
  }
}

const OFFICIAL = /press information bureau|\bpib\b|ministry|reserve bank|\brbi\b|sebi|supreme court|high court|lok sabha|rajya sabha|election commission|niti aayog/i;

/** Official sources first, then the ones with the most text. */
function rankSources(items) {
  return [...items].sort((a, b) => (OFFICIAL.test(b.publisher || '') - OFFICIAL.test(a.publisher || ''))
    || ((b.fullText || b.description || '').length - (a.fullText || a.description || '').length));
}

const toSource = (item, extra = {}) => ({
  url: item.url,
  publisher: item.publisher,
  title: item.title,
  publishedAt: item.publishedAt,
  excerpt: (item.fullText || item.description || '').slice(0, 1500),
  ...extra,
});

async function markItems(items, set) {
  await RawItem.updateMany({ _id: { $in: items.map((i) => i._id) } }, { $set: set });
}

/**
 * Adds new coverage to an existing article while it is still in review. Published,
 * rejected and retracted articles are never changed: the items are skipped with a
 * link to the article that covers them.
 */
async function attachToArticle(existing, items, fetchImpl, { skipReason } = {}) {
  const storyKey = items[0].storyKey;
  const known = new Set(existing.sources.map((src) => src.url));
  const fresh = items.filter((i) => !known.has(i.url));
  if (!fresh.length) {
    await markItems(items, { status: 'skipped', skipReason: 'duplicate_source', article: existing._id });
    return 'skipped';
  }
  if (!['in_review', 'draft'].includes(existing.status)) {
    // Published, retracted or rejected by an editor: don't change it or bring the story back.
    await markItems(items, { status: 'skipped', skipReason: skipReason || `already_covered_${existing.status}`, article: existing._id });
    return 'skipped';
  }
  const now = new Date();
  for (const item of fresh) {
    const fullText = await loadFullText(item, fetchImpl);
    existing.sources.push(toSource({ ...item.toObject(), fullText }, { addedLater: true, addedAt: now }));
    existing.generation.rawItemIds.push(item._id);
  }
  if (!existing.storyKey && storyKey) existing.storyKey = storyKey;
  await existing.save();
  await markItems(fresh, { status: 'processed', article: existing._id, attachedLater: true, lastError: null });
  await markItems(items.filter((i) => known.has(i.url)), { status: 'skipped', skipReason: 'duplicate_source', article: existing._id });
  return 'attached';
}

/** Follows merged duplicates to the article that now holds the story. */
async function resolveMerged(article) {
  let a = article;
  for (let hops = 0; a?.mergedInto && hops < 5; hops += 1) a = await Article.findById(a.mergedInto);
  return a;
}

/** If an article already exists for this story (same storyKey or a shared source URL), new coverage goes to it. */
async function handleExistingStory(items, fetchImpl) {
  const storyKey = items[0].storyKey;
  const urls = items.map((i) => i.url);
  const existing = await resolveMerged(await Article.findOne({
    $or: [{ 'sources.url': { $in: urls } }, ...(storyKey ? [{ storyKey }] : [])],
  }).sort({ createdAt: 1 }));
  if (!existing) return null;
  return attachToArticle(existing, items, fetchImpl);
}

/** Articles from the last 72 hours that a new story could repeat. */
function recentArticles() {
  return Article.find({
    status: { $in: ['published', 'in_review', 'draft'] },
    mergedInto: null,
    createdAt: { $gte: new Date(Date.now() - RECENT_HOURS * 3600 * 1000) },
  }).select('title summary status createdAt publishedAt').sort({ createdAt: -1 }).limit(300).lean();
}

const asDoc = (a) => ({ title: a.title, description: a.summary });

/**
 * The recent articles most like these reports (shown to the AI, which decides whether
 * it is the same event). Word overlap only picks candidates, so the bar is low.
 */
function duplicateCandidates(ranked, pool) {
  if (!pool.length) return [];
  const target = { title: ranked[0].title, description: ranked.map((i) => i.description || '').join(' ') };
  return similarTo(target, pool.map(asDoc), { threshold: 0.12, minSharedTitleWords: 1 })
    .slice(0, MAX_RECENT_IN_PROMPT)
    .map((m) => pool[m.index]);
}

/**
 * Safety net after writing: a recent article with a very similar headline and summary.
 * Such an article isn't published automatically; an editor merges or publishes it.
 */
function closeDuplicate(out, pool) {
  if (!pool.length) return null;
  const [best] = similarTo({ title: out.title, description: out.summary }, pool.map(asDoc), {
    threshold: config.pipeline.duplicateThreshold, minSharedTitleWords: 3,
  });
  return best ? { article: pool[best.index], score: best.score } : null;
}

/**
 * Rate limits and overload (HTTP 429 / 529, from any provider SDK, which all set
 * err.status) say nothing about the story itself, so they must not use up attempts.
 */
function isRateLimit(err) {
  const status = Number(err?.status ?? err?.statusCode);
  if (status === 429 || status === 529) return true;
  return /\b429\b|RESOURCE_EXHAUSTED|rate.?limit|overloaded/i.test(String(err?.message || ''));
}

/** Puts a story back in the queue and undoes the attempt counted when it was claimed. */
async function releaseItems(items, lastError) {
  await RawItem.updateMany(
    { _id: { $in: items.map((i) => i._id) } },
    { $set: { status: 'new', ...(lastError ? { lastError } : {}) }, $inc: { attempts: -1 } },
  );
}

async function processStory(items, { provider, fetchImpl, maxAttempts, run }) {
  // Once the provider has rate-limited this run, leave the rest for the next run.
  if (run.rateLimited) {
    await releaseItems(items);
    return 'deferred';
  }
  try {
    const handled = await handleExistingStory(items, fetchImpl);
    if (handled) return handled;

    const withText = await Promise.all(items.map(async (i) => ({ ...i.toObject(), fullText: await loadFullText(i, fetchImpl) })));
    const ranked = rankSources(withText);
    const promptSources = ranked.slice(0, MAX_SOURCES_PER_PROMPT);
    const pool = await recentArticles();
    const candidates = duplicateCandidates(ranked, pool);
    const recent = candidates.map((a) => ({
      id: String(a._id), title: a.title, summary: a.summary, date: (a.publishedAt || a.createdAt).toISOString().slice(0, 10),
    }));
    const result = await provider.generateJSON({
      system: SYSTEM_PROMPT,
      prompt: buildUserPrompt(promptSources, recent),
      schema: provider.supportsArrayBounds ? withArrayBounds(OUTPUT_JSON_SCHEMA) : OUTPUT_JSON_SCHEMA,
      schemaName: 'current_affairs_item',
      context: { item: promptSources[0], items: promptSources, recent },
    });

    const parsed = parseGeneratedOutput(result.data);
    if (!parsed.success) throw new Error(`AI output failed validation: ${parsed.error}`);
    const out = parsed.data;

    // The AI found an article we already have about the same event, with nothing new.
    const dupId = String(out.duplicateOf || '').trim();
    if (dupId && recent.some((r) => r.id === dupId)) {
      const existing = await resolveMerged(await Article.findById(dupId));
      if (existing) {
        const r = await attachToArticle(existing, items, fetchImpl, { skipReason: `duplicate_story: ${String(out.relevanceReason || '').slice(0, 300)}` });
        return r === 'attached' ? 'attached' : 'duplicate';
      }
    }

    if (!out.relevant) {
      await markItems(items, { status: 'skipped', skipReason: out.relevanceReason || 'not_relevant' });
      return 'skipped';
    }
    // Low exam value: not worth an editor's time or a place in the feed.
    if (out.importance < config.pipeline.minImportance) {
      await markItems(items, { status: 'skipped', skipReason: `Low importance (${out.importance}/5): ${out.importanceReason || ''}`.slice(0, 500) });
      return 'skipped';
    }

    const generation = {
      provider: provider.name,
      model: result.model,
      promptVersion: PROMPT_VERSION,
      rawItemIds: items.map((i) => i._id),
      generatedAt: new Date(),
      rawOutput: result.raw,
    };
    const article = await Article.create({
      slug: await uniqueSlug(out.title),
      title: out.title,
      summary: out.summary,
      body: out.body,
      background: out.background || undefined,
      keyPoints: out.keyPoints,
      mainsAngle: out.mainsAngle?.points?.length || out.mainsAngle?.question ? out.mainsAngle : undefined,
      upscRelevance: out.upscRelevance,
      importance: out.importance,
      importanceReason: out.importanceReason,
      tags: { exams: out.exams, gsPaper: out.gsPaper, subjects: out.subjects, keywords: out.keywords },
      sources: ranked.map((src) => toSource(src)),
      factsToVerify: out.factsToVerify.map((text) => ({ text })),
      status: 'in_review',
      eventDate: items.map((i) => i.publishedAt).filter(Boolean).sort((a, b) => a - b)[0],
      storyKey: items[0].storyKey,
      generation,
    });
    await Question.insertMany(
      out.questions.map((q) => ({
        article: article._id,
        stem: q.stem,
        options: q.options,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        difficulty: q.difficulty,
        tags: { gsPaper: out.gsPaper, subjects: out.subjects },
        status: 'in_review',
        generation: { provider: provider.name, model: result.model, promptVersion: PROMPT_VERSION },
      })),
    );
    await markItems(items, { status: 'processed', article: article._id, lastError: null });
    const near = closeDuplicate(out, pool);
    if (near) {
      article.set('review', { notes: `Possible duplicate of “${near.article.title}” (${near.article.status}). Merge it, or publish it if it's a new development.`, held: true });
      await article.save();
      return (await getSetting('autoPublish')) ? 'held' : 'created';
    }
    if (await getSetting('autoPublish')) {
      const editorial = require('../admin/editorial.service');
      const gate = await editorial.checkAutoPublish(article);
      if (gate.ok) {
        await editorial.autoPublishArticle(article);
        return 'published';
      }
      // Kept for an editor, with the reason shown in the review queue.
      article.set('review', { notes: `Waiting for an editor: ${gate.reason}`, held: true });
      await article.save();
      return 'held';
    }
    return 'created';
  } catch (err) {
    const message = String(err.message || err).slice(0, 1000);
    if (isRateLimit(err)) {
      run.rateLimited = true;
      await releaseItems(items, `Rate limited (will retry next run): ${message}`.slice(0, 1000));
      return 'rate_limited';
    }
    let failed = false;
    for (const item of items) {
      const isFailed = item.attempts >= maxAttempts;
      failed = failed || isFailed;
      await RawItem.updateOne({ _id: item._id }, { $set: { status: isFailed ? 'failed' : 'new', lastError: message } });
    }
    return failed ? 'failed' : 'retry';
  }
}

/**
 * Turns queued stories into articles + questions. With auto-publish on (admin
 * setting) they go live straight away; otherwise they wait in the editor review
 * queue (status in_review) and nothing is visible to users until approved.
 * `limit` is the number of stories per run; each story may contain several items.
 */
async function generateContent({
  provider = createProvider(),
  limit = config.pipeline.batchSize,
  concurrency = config.pipeline.concurrency,
  maxAttempts = config.pipeline.maxAttempts,
  fetchImpl = fetch,
} = {}) {
  const recovered = await recoverStale();
  const stories = await claimBatch(limit);
  const run = { rateLimited: false };
  const outcomes = await mapWithConcurrency(stories, concurrency, (items) => processStory(items, { provider, fetchImpl, maxAttempts, run }));
  const count = (k) => outcomes.filter((o) => o === k).length;
  return {
    provider: provider.name,
    model: provider.model,
    stories: stories.length,
    claimed: stories.reduce((n, st) => n + st.length, 0),
    created: count('created') + count('published') + count('held'),
    published: count('published'),
    held: count('held'),
    attached: count('attached'),
    duplicates: count('duplicate'),
    skipped: count('skipped'),
    retry: count('retry'),
    failed: count('failed'),
    // Put back in the queue without using an attempt: hit the limit, or not tried after it.
    rateLimited: count('rate_limited'),
    deferred: count('deferred'),
    recovered,
  };
}

module.exports = { generateContent, claimBatch, recoverStale, rankSources, isRateLimit };
