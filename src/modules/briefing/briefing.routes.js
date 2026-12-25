'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const config = require('../../config');
const { optionalAuth } = require('../users/auth.middleware');
const { Article } = require('../content/article.model');
const { langOf } = require('../content/i18n');
const { isPremium, premiumRequired } = require('../billing/entitlements');
const { localDateString } = require('../../lib/dates');
const { Briefing } = require('./briefing.model');
const { pickStories, fallbackScript } = require('./script');

const router = express.Router();
const URL_TTL_SEC = 6 * 3600;

// ---------- signed audio links (the player can't send the sign-in header) ----------

const sign = (file, exp) => crypto.createHmac('sha256', config.jwt.secret).update(`briefing:${file}:${exp}`).digest('base64url');

function audioUrl(file, now = Date.now()) {
  // Expiry rounded up to the hour, so the same link (and the phone's cache) is reused for a while.
  const exp = Math.ceil(now / 1000 / 3600) * 3600 + URL_TTL_SEC;
  return `/api/v1/briefing/audio/${file}?exp=${exp}&sig=${sign(file, exp)}`;
}

function validSignature(file, exp, sig) {
  if (!/^\d+$/.test(String(exp)) || Number(exp) * 1000 < Date.now() || typeof sig !== 'string') return false;
  const want = Buffer.from(sign(file, exp));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** The most recent stored briefing (today, else yesterday) whose stories are all still published. */
async function storedBriefing(lang, now = new Date()) {
  const dates = [localDateString(now), localDateString(new Date(now.getTime() - 86400000))];
  const docs = await Briefing.find({ lang, date: { $in: dates } }).lean();
  docs.sort((a, b) => b.date.localeCompare(a.date));
  for (const doc of docs) {
    if (!doc.segments?.length) continue;
    const ids = doc.segments.map((s) => s.article);
    const live = await Article.find({ _id: { $in: ids }, status: 'published' }).select('_id publishedAt').lean();
    if (live.length !== ids.length) continue; // a story was retracted or unpublished: don't play it
    const at = new Map(live.map((a) => [String(a._id), a.publishedAt]));
    return { doc, publishedAt: at };
  }
  return null;
}

/**
 * Today's audio briefing (Premium). Returns the script (intro, one item per story,
 * outro) and, when it has been voiced, `audio` with a signed MP3 link and the start
 * time of each story. Without audio, the app reads the script with the phone's voice.
 */
router.get('/briefing/today', optionalAuth, async (req, res) => {
  if (!isPremium(req.user)) throw premiumRequired('audio');
  const lang = langOf(req);
  const stored = await storedBriefing(lang);
  let body;
  if (stored) {
    const { doc, publishedAt } = stored;
    const items = doc.segments.map((s) => ({ articleId: s.article, title: s.title, text: s.text, publishedAt: publishedAt.get(String(s.article)), start: s.start }));
    body = {
      lang, date: doc.date, intro: doc.intro, outro: doc.outro, items,
      audio: doc.audio?.file ? { url: audioUrl(doc.audio.file), durationSec: doc.audio.durationSec, outroStart: doc.outroStart } : null,
    };
  } else {
    const stories = await pickStories(lang);
    const script = fallbackScript(stories, lang);
    body = {
      lang, date: localDateString(), intro: script.intro, outro: script.outro, audio: null,
      items: script.segments.map((s, i) => ({ articleId: s.article, title: s.title, text: s.text, publishedAt: stories[i].a.publishedAt })),
    };
  }
  const words = [body.intro, ...body.items.map((i) => i.text), body.outro].join(' ').split(/\s+/).length;
  body.minutes = body.audio ? Math.max(1, Math.round(body.audio.durationSec / 60)) : Math.max(1, Math.round(words / 150));
  res.set('Cache-Control', 'private, max-age=300');
  res.json(body);
});

/** The MP3 itself, by signed link (supports range requests for seeking). */
router.get('/briefing/audio/:file', (req, res, next) => {
  const { file } = req.params;
  if (!/^[\w-]+\.mp3$/.test(file) || !validSignature(file, req.query.exp, req.query.sig)) {
    return res.status(403).json({ error: { code: 'forbidden', message: 'This audio link has expired. Reopen the briefing.' } });
  }
  return res.sendFile(file, {
    root: path.resolve(config.briefing.dir),
    cacheControl: false,
    // The signed link is the access check, so the file may be played from the web app's origin too.
    headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': `private, max-age=${URL_TTL_SEC}`, 'Cross-Origin-Resource-Policy': 'cross-origin' },
  }, (err) => {
    // Players often cancel a download midway (seeking, leaving the screen): not an error.
    if (!err || res.headersSent || err.code === 'ECONNABORTED') return;
    if (err.status === 404 || err.code === 'ENOENT') { res.status(404).json({ error: { code: 'not_found', message: 'Audio not found' } }); return; }
    next(err);
  });
});

module.exports = router;
module.exports.audioUrl = audioUrl;
