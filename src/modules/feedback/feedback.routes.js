'use strict';
const express = require('express');
const { validate, objectId, z } = require('../../lib/validate');
const { notFound } = require('../../lib/errors');
const { requireAuth } = require('../users/auth.middleware');
const { Article } = require('../content/article.model');
const { ArticleFeedback } = require('./feedback.model');

// Readers rate articles they've read. Signed-in only; guests are asked to sign in.
const router = express.Router();
router.use('/me/feedback', requireAuth);

const present = (f) => (f ? { rating: f.rating, comment: f.comment || '', updatedAt: f.updatedAt } : null);

router.get('/me/feedback/articles/:id', async (req, res) => {
  const id = objectId.parse(req.params.id);
  const f = await ArticleFeedback.findOne({ user: req.user._id, article: id }).lean();
  res.set('Cache-Control', 'private, no-store');
  res.json({ feedback: present(f) });
});

const feedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).optional(),
  lang: z.enum(['en', 'hi']).optional(),
});

router.put('/me/feedback/articles/:id', validate(feedbackSchema), async (req, res) => {
  const id = objectId.parse(req.params.id);
  const { rating, comment, lang } = req.valid.body;
  const article = await Article.findOne({ _id: id, status: 'published' }).select('version').lean();
  if (!article) throw notFound('Article not found');
  const set = { rating, lang: lang || 'en', articleVersion: article.version };
  const f = await ArticleFeedback.findOneAndUpdate(
    { user: req.user._id, article: id },
    comment ? { $set: { ...set, comment } } : { $set: set, $unset: { comment: 1 } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  ).lean();
  res.json({ feedback: present(f) });
});

router.delete('/me/feedback/articles/:id', async (req, res) => {
  const id = objectId.parse(req.params.id);
  await ArticleFeedback.deleteOne({ user: req.user._id, article: id });
  res.status(204).end();
});

module.exports = router;
