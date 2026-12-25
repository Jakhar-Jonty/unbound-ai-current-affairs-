'use strict';
const express = require('express');
const mongoose = require('mongoose');
const { validate, pagination, z } = require('../../lib/validate');
const { notFound } = require('../../lib/errors');
const { Article } = require('./article.model');
const { toListItem, toPublicDetail } = require('./content.service');
const { langOf, articleText } = require('./i18n');
const { optionalAuth } = require('../users/auth.middleware');
const { isArchive, isPremium, premiumRequired } = require('../billing/entitlements');
const { vectorize, cosine } = require('../pipeline/similarity');
const { EXAMS, EXAM_KEYS, GS_PAPERS, GS_PAPERS_HI, SUBJECTS, GS_PAPER_KEYS, SUBJECT_KEYS } = require('../taxonomy/taxonomy');

const router = express.Router();

// Published content is identical for every user, so let clients and CDNs cache it briefly.
function publicCache(seconds) {
  return (_req, res, next) => {
    res.set('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=${seconds * 5}`);
    next();
  };
}

router.get('/taxonomy', publicCache(3600), (_req, res) => {
  res.json({ exams: EXAMS, gsPapers: GS_PAPERS, gsPapersHi: GS_PAPERS_HI, subjects: SUBJECTS });
});

const listQuery = pagination.extend({
  subject: z.enum(SUBJECT_KEYS).optional(),
  // Several subjects, comma-separated (the user's "my subjects" feed).
  subjects: z.string().transform((s) => s.split(',').filter(Boolean)).pipe(z.array(z.enum(SUBJECT_KEYS)).max(16)).optional(),
  gsPaper: z.enum(GS_PAPER_KEYS).optional(),
  // The user's exams, comma-separated. Untagged (older) articles match every exam.
  exams: z.string().transform((s) => s.split(',').filter(Boolean)).pipe(z.array(z.enum(EXAM_KEYS)).max(EXAM_KEYS.length)).optional(),
  q: z.string().trim().min(2).max(100).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  // "top": most important first (then newest). Used for Top stories with `since`.
  sort: z.enum(['latest', 'top']).default('latest'),
  // Only articles published in the last N hours.
  since: z.coerce.number().int().min(1).max(24 * 30).optional(),
  minImportance: z.coerce.number().int().min(1).max(5).optional(),
});

router.get('/articles', publicCache(60), validate(listQuery, 'query'), async (req, res) => {
  const { page, limit, subject, subjects, gsPaper, exams, q, from, to, sort, since, minImportance } = req.valid.query;
  // Articles rated 1–2 (marginal) are kept but not listed. Older unrated articles still show.
  const filter = { status: 'published', importance: minImportance ? { $gte: minImportance } : { $not: { $lte: 2 } } };
  if (subject) filter['tags.subjects'] = subject;
  else if (subjects?.length) filter['tags.subjects'] = { $in: subjects };
  if (gsPaper) filter['tags.gsPaper'] = gsPaper;
  if (exams?.length) filter.$or = [{ 'tags.exams': { $in: exams } }, { 'tags.exams': { $size: 0 } }, { 'tags.exams': { $exists: false } }];
  if (q) filter.$text = { $search: q };
  if (from || to) {
    filter.publishedAt = {};
    if (from) filter.publishedAt.$gte = from;
    if (to) filter.publishedAt.$lte = to;
  }
  if (since) filter.publishedAt = { ...(filter.publishedAt || {}), $gte: new Date(Date.now() - since * 3600 * 1000) };
  const [items, total] = await Promise.all([
    Article.find(filter).sort(sort === 'top' ? { importance: -1, publishedAt: -1 } : { publishedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Article.countDocuments(filter),
  ]);
  // `premium` marks archive items (same for every user, so the list stays cacheable).
  const lang = langOf(req);
  res.json({ items: items.map((a) => ({ ...toListItem(a, lang), premium: isArchive(a.publishedAt) })), page, limit, total });
});

const factsQuery = z.object({ exams: listQuery.shape.exams });

/**
 * "Today in 5 facts": Prelims facts from the most important stories of the last
 * 36 hours (the last 7 days if there are too few), one per story before taking a
 * second from any. In Hindi, only stories with a published Hindi version, unless
 * that leaves fewer than three facts.
 */
router.get('/facts/today', publicCache(300), validate(factsQuery, 'query'), async (req, res) => {
  const { exams } = req.valid.query;
  const lang = langOf(req);
  const base = { status: 'published', importance: { $gte: 3 }, 'keyPoints.0': { $exists: true } };
  if (exams?.length) base.$or = [{ 'tags.exams': { $in: exams } }, { 'tags.exams': { $size: 0 } }, { 'tags.exams': { $exists: false } }];
  const find = (hours) => Article.find({ ...base, publishedAt: { $gte: new Date(Date.now() - hours * 3600 * 1000) } })
    .sort({ importance: -1, publishedAt: -1 }).limit(10).lean();
  let articles = await find(36);
  if (articles.length < 3) articles = await find(7 * 24);

  const pick = (texts) => {
    const out = [];
    for (let round = 0; out.length < 5 && round < 3; round += 1) {
      for (const { a, t } of texts) {
        const fact = t.keyPoints?.[round];
        if (fact && out.length < 5) out.push({ text: fact, articleId: a._id, title: t.title, subject: a.tags?.subjects?.[0] || null, importance: a.importance });
      }
    }
    return out;
  };
  const all = articles.map((a) => ({ a, t: articleText(a, lang) }));
  let facts = pick(all.filter(({ t }) => t.lang === lang));
  let factsLang = lang;
  if (lang === 'hi' && facts.length < 3) { facts = pick(articles.map((a) => ({ a, t: articleText(a, 'en') }))); factsLang = 'en'; }
  res.json({ lang: factsLang, facts });
});

/**
 * Up to 4 other published articles on the same subjects from the last 60 days,
 * most similar first (same scoring as story grouping), then newest.
 */
router.get('/articles/:id/related', publicCache(300), async (req, res) => {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) throw notFound('Article not found');
  const article = await Article.findOne({ _id: req.params.id, status: { $in: ['published', 'retracted'] } }).lean();
  if (!article) throw notFound('Article not found');
  const since = new Date((article.publishedAt || new Date()).getTime() - 60 * 86400000);
  const candidates = await Article.find({
    _id: { $ne: article._id },
    status: 'published',
    'tags.subjects': { $in: article.tags?.subjects || [] },
    publishedAt: { $gte: since },
  }).sort({ publishedAt: -1 }).limit(60).lean();
  const asItem = (a) => ({ title: a.title, description: `${a.summary} ${(a.tags?.keywords || []).join(' ')}` });
  const vecs = vectorize([asItem(article), ...candidates.map(asItem)]);
  const ranked = candidates
    .map((a, i) => ({ a, score: cosine(vecs[0], vecs[i + 1]) }))
    .sort((x, y) => y.score - x.score || y.a.publishedAt - x.a.publishedAt)
    .slice(0, 4);
  res.json({ items: ranked.map(({ a }) => ({ ...toListItem(a, langOf(req)), premium: isArchive(a.publishedAt) })) });
});

router.get('/articles/:idOrSlug', optionalAuth, async (req, res) => {
  const { idOrSlug } = req.params;
  const byId = mongoose.isValidObjectId(idOrSlug) && /^[a-f0-9]{24}$/i.test(idOrSlug);
  const article = await Article.findOne({
    ...(byId ? { _id: idOrSlug } : { slug: idOrSlug }),
    status: { $in: ['published', 'retracted'] },
  }).lean();
  if (!article) throw notFound('Article not found');
  if (isArchive(article.publishedAt)) {
    // Archive: the answer depends on who's asking, so it must not be cached publicly.
    res.set('Cache-Control', 'private, no-store');
    if (!isPremium(req.user)) {
      const err = premiumRequired('archive');
      err.details.teaser = { id: article._id, title: article.title, summary: article.summary, publishedAt: article.publishedAt };
      throw err;
    }
  } else {
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  }
  res.json({ article: toPublicDetail(article, langOf(req)) });
});

module.exports = router;
