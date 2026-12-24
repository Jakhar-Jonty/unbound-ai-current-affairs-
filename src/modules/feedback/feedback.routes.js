'use strict';
const express = require('express');
const { validate, objectId, z } = require('../../lib/validate');
const { notFound, AppError } = require('../../lib/errors');
const { requireAuth } = require('../users/auth.middleware');
const { Article } = require('../content/article.model');
const { ArticleFeedback } = require('./feedback.model');
const { Suggestion, SUGGESTION_KINDS } = require('./suggestion.model');

// Readers rate articles they've read. Signed-in only; guests are asked to sign in.
const router = express.Router();
router.use('/me/feedback', requireAuth);
router.use('/me/suggestions', requireAuth);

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

// ---------- Suggestion box ----------
const DAILY_SUGGESTIONS = 5;
const suggestionSchema = z.object({
  kind: z.enum(SUGGESTION_KINDS),
  message: z.string().trim().min(5).max(2000),
  lang: z.enum(['en', 'hi']).optional(),
  appVersion: z.string().trim().max(20).optional(),
  platform: z.enum(['android', 'ios', 'web']).optional(),
});

router.post('/me/suggestions', validate(suggestionSchema), async (req, res) => {
  const recent = await Suggestion.countDocuments({ user: req.user._id, createdAt: { $gte: new Date(Date.now() - 86400000) } });
  if (recent >= DAILY_SUGGESTIONS) {
    throw new AppError(429, 'too_many', `You can send up to ${DAILY_SUGGESTIONS} suggestions a day. Please try again tomorrow.`);
  }
  const { kind, message, lang, appVersion, platform } = req.valid.body;
  const s = await Suggestion.create({ user: req.user._id, kind, message, lang: lang || 'en', appVersion, platform });
  res.status(201).json({ suggestion: { id: s._id, kind: s.kind, createdAt: s.createdAt } });
});

module.exports = router;
