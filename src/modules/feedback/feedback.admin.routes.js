'use strict';
const express = require('express');
const mongoose = require('mongoose');
const { validate, pagination, objectId, z } = require('../../lib/validate');
const { ArticleFeedback } = require('./feedback.model');
const { Article } = require('../content/article.model');

// Reader feedback in the admin panel. Mounted inside the admin router, which already
// requires an editor or admin.
const router = express.Router();

const SORTS = {
  lowest: { avg: 1, count: -1, lastAt: -1 },
  highest: { avg: -1, count: -1, lastAt: -1 },
  most: { count: -1, lastAt: -1 },
  recent: { lastAt: -1 },
};

const listQuery = pagination.extend({
  sort: z.enum(Object.keys(SORTS)).default('lowest'),
  days: z.coerce.number().int().refine((d) => [0, 7, 30, 90].includes(d)).default(30),
  // Ignore articles with too few ratings when looking for the worst or best.
  minRatings: z.coerce.number().int().min(1).max(50).default(1),
});

const since = (days) => (days ? { updatedAt: { $gte: new Date(Date.now() - days * 86400000) } } : {});

// Overall numbers plus one row per rated article.
router.get('/feedback', validate(listQuery, 'query'), async (req, res) => {
  const { page, limit, sort, days, minRatings } = req.valid.query;
  const match = since(days);
  const [overall, rows] = await Promise.all([
    ArticleFeedback.aggregate([
      { $match: match },
      { $group: { _id: '$rating', n: { $sum: 1 }, comments: { $sum: { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$comment', ''] } }, 0] }, 1, 0] } } } },
    ]),
    ArticleFeedback.aggregate([
      { $match: match },
      { $group: {
        _id: '$article',
        avg: { $avg: '$rating' },
        count: { $sum: 1 },
        low: { $sum: { $cond: [{ $lte: ['$rating', 2] }, 1, 0] } },
        comments: { $sum: { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$comment', ''] } }, 0] }, 1, 0] } },
        lastAt: { $max: '$updatedAt' },
      } },
      { $match: { count: { $gte: minRatings } } },
      { $sort: SORTS[sort] },
      { $facet: {
        total: [{ $count: 'n' }],
        items: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
        ],
      } },
    ]),
  ]);
  const distribution = Object.fromEntries([1, 2, 3, 4, 5].map((r) => [r, overall.find((o) => o._id === r)?.n || 0]));
  const count = Object.values(distribution).reduce((s, n) => s + n, 0);
  const sum = Object.entries(distribution).reduce((s, [r, n]) => s + Number(r) * n, 0);
  const { total, items } = rows[0];
  const articles = await Article.find({ _id: { $in: items.map((r) => r._id) } })
    .select('title status importance publishedAt generation.provider review.auto').lean();
  const byId = new Map(articles.map((a) => [String(a._id), a]));
  for (const r of items) r.a = byId.get(String(r._id));
  res.json({
    overall: { count, avg: count ? Math.round((sum / count) * 100) / 100 : null, comments: overall.reduce((s, o) => s + o.comments, 0), distribution },
    items: items.map((r) => ({
      article: r.a ? { _id: r._id, title: r.a.title, status: r.a.status, importance: r.a.importance, publishedAt: r.a.publishedAt, provider: r.a.generation?.provider, auto: !!r.a.review?.auto } : { _id: r._id, title: null },
      avg: Math.round(r.avg * 100) / 100, count: r.count, low: r.low, comments: r.comments, lastAt: r.lastAt,
    })),
    page, limit, total: total[0]?.n || 0,
  });
});

// Latest comments across all articles, lowest ratings first when asked.
router.get('/feedback/comments', validate(pagination.extend({
  maxRating: z.coerce.number().int().min(1).max(5).default(5),
  days: z.coerce.number().int().refine((d) => [0, 7, 30, 90].includes(d)).default(30),
}), 'query'), async (req, res) => {
  const { page, limit, maxRating, days } = req.valid.query;
  const filter = { ...since(days), rating: { $lte: maxRating }, comment: { $exists: true, $ne: '' } };
  const [items, total] = await Promise.all([
    ArticleFeedback.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit)
      .populate('user', 'name').populate('article', 'title').lean(),
    ArticleFeedback.countDocuments(filter),
  ]);
  res.json({ items: items.map(presentForAdmin), page, limit, total });
});

// Every rating and comment on one article, for its page in the admin panel.
router.get('/articles/:id/feedback', async (req, res) => {
  const id = objectId.parse(req.params.id);
  const [items, agg] = await Promise.all([
    ArticleFeedback.find({ article: id }).sort({ updatedAt: -1 }).limit(200).populate('user', 'name').lean(),
    ArticleFeedback.aggregate([
      { $match: { article: new mongoose.Types.ObjectId(id) } },
      { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]),
  ]);
  res.json({ count: agg[0]?.count || 0, avg: agg[0] ? Math.round(agg[0].avg * 100) / 100 : null, items: items.map(presentForAdmin) });
});

// Readers are shown by first name only: enough to spot one person rating everything low,
// without putting emails in front of every editor.
function presentForAdmin(f) {
  return {
    id: f._id,
    rating: f.rating,
    comment: f.comment || '',
    lang: f.lang,
    articleVersion: f.articleVersion,
    updatedAt: f.updatedAt,
    reader: f.user ? { id: f.user._id, name: String(f.user.name || '').split(' ')[0] || 'Reader' } : { name: 'Deleted account' },
    article: f.article && f.article.title !== undefined ? { _id: f.article._id, title: f.article.title } : undefined,
  };
}

module.exports = router;
