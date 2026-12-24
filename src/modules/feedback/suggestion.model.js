'use strict';
const mongoose = require('mongoose');

// 'app': an answer to the app's occasional "How useful is Unbound Daily?" popup (with a rating).
const SUGGESTION_KINDS = ['idea', 'problem', 'content', 'other', 'app'];
const SUGGESTION_STATUSES = ['new', 'seen', 'done'];

/**
 * A message from a signed-in user through the app's suggestion box (Profile → Send a
 * suggestion). Private to the editorial team, who mark it seen or done in the admin panel.
 */
const suggestionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: SUGGESTION_KINDS, required: true },
    message: { type: String, maxlength: 2000 },
    rating: { type: Number, min: 1, max: 5 },
    lang: { type: String, enum: ['en', 'hi'], default: 'en' },
    // Sent by the app, to help with problem reports.
    appVersion: { type: String, maxlength: 20 },
    platform: { type: String, enum: ['android', 'ios', 'web'] },
    status: { type: String, enum: SUGGESTION_STATUSES, default: 'new' },
    // A note for the team (not shown to the user).
    note: { type: String, maxlength: 1000 },
    handledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    handledAt: Date,
  },
  { timestamps: true },
);

suggestionSchema.index({ status: 1, createdAt: -1 });
suggestionSchema.index({ user: 1, createdAt: -1 });

module.exports = { Suggestion: mongoose.model('Suggestion', suggestionSchema), SUGGESTION_KINDS, SUGGESTION_STATUSES };
