'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../../config');
const { localDateString } = require('../../lib/dates');
const { createProvider } = require('../pipeline/ai');
const { isRateLimit } = require('../pipeline/generate');
const { Briefing } = require('./briefing.model');
const { pickStories, fallbackScript, writeScript } = require('./script');
const { createTts, joinParts, resample, encodeMp3 } = require('./tts');

const MIN_STORIES = 3; // before noon, wait for at least this many (Hindi needs translations)
const MAX_AUDIO_ATTEMPTS = 3;

/** Hour of day in the app timezone. */
function localHour(date = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, hour: '2-digit', hourCycle: 'h23' }).format(date));
}

/** Voices the script and writes the MP3. Returns { audio, starts } with start seconds per part. */
async function voice(script, lang, tts) {
  const texts = [script.intro, ...script.segments.map((s) => s.text), script.outro];
  const parts = [];
  let rate = null;
  for (const text of texts) {
    const { pcm, sampleRate } = await tts.speak({ text, lang });
    rate ||= sampleRate;
    parts.push(resample(pcm, sampleRate, rate));
  }
  const { pcm, starts } = joinParts(parts, rate);
  const mp3 = await encodeMp3(pcm, rate);
  await fs.mkdir(config.briefing.dir, { recursive: true });
  const file = `${localDateString()}-${lang}-${crypto.randomBytes(6).toString('hex')}.mp3`;
  const tmp = path.join(config.briefing.dir, `.${file}.tmp`);
  await fs.writeFile(tmp, mp3);
  await fs.rename(tmp, path.join(config.briefing.dir, file));
  return {
    audio: { file, durationSec: Math.round(pcm.length / rate), bytes: mp3.length, model: tts.model, voice: tts.voiceFor(lang) },
    starts,
  };
}

/**
 * Builds today's briefing in one language: the AI script (plain script if that fails),
 * then the audio when a TTS is configured. Safe to run repeatedly: a finished briefing
 * is left alone, and missing audio is retried up to MAX_AUDIO_ATTEMPTS times.
 */
async function buildBriefing({ lang, provider = createProvider(), tts = createTts(), now = new Date(), force = false, log = () => {} }) {
  const date = localDateString(now);
  let doc = await Briefing.findOne({ date, lang });
  const audioWanted = !!tts && (!doc?.audio?.file) && (doc?.audioAttempts || 0) < MAX_AUDIO_ATTEMPTS;
  if (doc && !force && !audioWanted) return { lang, result: 'exists' };

  if (!doc || force) {
    const stories = await pickStories(lang, { now });
    if (!stories.length) return { lang, result: 'no-stories' };
    if (stories.length < MIN_STORIES && localHour(now) < 12) return { lang, result: 'waiting', stories: stories.length };

    let script; let scriptModel = '';
    try {
      const r = await writeScript({ provider, stories, lang, date: now });
      if (r.error) log(`briefing ${lang}: AI script rejected (${r.error}); using the plain script`);
      else { script = r.script; scriptModel = r.model || ''; }
    } catch (err) {
      if (isRateLimit(err)) return { lang, result: 'rate-limited' };
      log(`briefing ${lang}: AI script failed (${err.message}); using the plain script`);
    }
    script ||= fallbackScript(stories, lang, now);
    const old = doc?.audio?.file;
    doc = await Briefing.findOneAndUpdate(
      { date, lang },
      { $set: { ...script, scriptModel, audioAttempts: 0, audioError: null }, $unset: { audio: '', outroStart: '' } },
      { upsert: true, returnDocument: 'after' },
    );
    if (old) await fs.rm(path.join(config.briefing.dir, old), { force: true });
  }

  if (!tts) return { lang, result: 'script', segments: doc.segments.length };
  try {
    const { audio, starts } = await voice(doc, lang, tts);
    doc.audio = audio;
    doc.segments.forEach((s, i) => { s.start = starts[i + 1]; });
    doc.outroStart = starts[starts.length - 1];
    doc.audioError = null;
    await doc.save();
    return { lang, result: 'audio', segments: doc.segments.length, durationSec: audio.durationSec, bytes: audio.bytes };
  } catch (err) {
    // A used-up quota isn't a fault with this briefing: keep trying each hour until it resets.
    if (!isRateLimit(err)) doc.audioAttempts = (doc.audioAttempts || 0) + 1;
    doc.audioError = String(err.message || err).slice(0, 500);
    await doc.save();
    if (isRateLimit(err)) return { lang, result: 'rate-limited' };
    log(`briefing ${lang}: audio failed (${doc.audioError})`);
    return { lang, result: 'audio-failed', error: doc.audioError };
  }
}

/** Deletes briefings (and their files) older than config.briefing.keepDays. */
async function cleanupOld({ now = new Date() } = {}) {
  const cutoff = localDateString(new Date(now.getTime() - config.briefing.keepDays * 86400000));
  const old = await Briefing.find({ date: { $lt: cutoff } }).select('audio.file');
  for (const b of old) if (b.audio?.file) await fs.rm(path.join(config.briefing.dir, b.audio.file), { force: true });
  if (old.length) await Briefing.deleteMany({ _id: { $in: old.map((b) => b._id) } });
  return old.length;
}

/** The worker job: both languages, from config.briefing.fromHour (IST) on. */
async function buildTodayBriefings({ now = new Date(), force = false, log = () => {}, provider, tts } = {}) {
  if (!force && localHour(now) < config.briefing.fromHour) return { skipped: 'too early' };
  const results = [];
  for (const lang of ['en', 'hi']) {
    const r = await buildBriefing({ lang, now, force, log, ...(provider ? { provider } : {}), ...(tts !== undefined ? { tts } : {}) });
    results.push(r);
    if (r.result === 'rate-limited') break;
  }
  return { results, removed: await cleanupOld({ now }) };
}

module.exports = { buildBriefing, buildTodayBriefings, cleanupOld, localHour };
