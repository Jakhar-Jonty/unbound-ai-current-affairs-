'use strict';
const config = require('../../config');
const { Article } = require('../content/article.model');
const { createProvider } = require('./ai');
const { SCORE_SYSTEM_PROMPT, SCORE_JSON_SCHEMA, buildScorePrompt } = require('./prompts');
const { isRateLimit } = require('./generate');
const { mapWithConcurrency } = require('../../lib/pool');

/**
 * Rates published articles that have no importance yet (published before ratings
 * existed). Articles rated 1–2 then drop out of the app's lists; they stay
 * published, so bookmarks, quizzes and links keep working.
 * `days`: how far back to look. `limit`: articles per run. Stops at a rate limit.
 */
async function scoreRecent({ provider = createProvider(), days = 14, limit = 60, concurrency = config.pipeline.concurrency } = {}) {
  const since = new Date(Date.now() - days * 86400000);
  const articles = await Article.find({ status: 'published', importance: { $exists: false }, publishedAt: { $gte: since } })
    .sort({ publishedAt: -1 })
    .limit(limit)
    .select('title summary keyPoints tags');
  const stats = { checked: articles.length, scored: 0, hidden: 0, failed: 0, rateLimited: false };
  await mapWithConcurrency(articles, concurrency, async (a) => {
    if (stats.rateLimited) return;
    try {
      const r = await provider.generateJSON({
        system: SCORE_SYSTEM_PROMPT,
        prompt: buildScorePrompt(a),
        schema: SCORE_JSON_SCHEMA,
        schemaName: 'importance',
        context: { kind: 'importance', article: a },
      });
      const imp = Math.round(Number(r.data?.importance));
      if (!Number.isFinite(imp) || imp < 1 || imp > 5) throw new Error('Invalid importance');
      await Article.updateOne({ _id: a._id }, { $set: { importance: imp, importanceReason: String(r.data.importanceReason || '').slice(0, 500) } });
      stats.scored += 1;
      if (imp <= 2) stats.hidden += 1;
    } catch (err) {
      if (isRateLimit(err)) stats.rateLimited = true;
      else stats.failed += 1;
    }
  });
  stats.remaining = await Article.countDocuments({ status: 'published', importance: { $exists: false }, publishedAt: { $gte: since } });
  return stats;
}

module.exports = { scoreRecent };
