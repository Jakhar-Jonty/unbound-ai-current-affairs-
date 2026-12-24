'use strict';
const mongoose = require('mongoose');

/**
 * A signed-in reader's rating (1–5) and optional comment on one article. One per
 * user per article; sending again replaces it. Private: only editors and admins
 * see it, in the admin panel, to judge article quality.
 */
const articleFeedbackSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    article: { type: mongoose.Schema.Types.ObjectId, ref: 'Article', required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, maxlength: 1000 },
    // Language the reader was reading in, so Hindi quality can be judged separately.
    lang: { type: String, enum: ['en', 'hi'], default: 'en' },
    // Article version the reader rated, so feedback on text since corrected can be told apart.
    articleVersion: Number,
  },
  { timestamps: true },
);

articleFeedbackSchema.index({ user: 1, article: 1 }, { unique: true });
articleFeedbackSchema.index({ article: 1, updatedAt: -1 });
articleFeedbackSchema.index({ updatedAt: -1 });

module.exports = { ArticleFeedback: mongoose.model('ArticleFeedback', articleFeedbackSchema) };
