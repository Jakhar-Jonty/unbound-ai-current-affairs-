'use strict';
const { z } = require('zod');
const { Article } = require('../content/article.model');
const { articleText } = require('../content/i18n');
const { formatLongDateIn } = require('./dates');

const MAX_STORIES = 6;

/** Text written to be read aloud: no brackets of English, no list markers. */
function speakable(s) {
  return String(s || '').replace(/\s*\([^)]*[A-Za-z][^)]*\)/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * The stories for a briefing: the most important of the last 36 hours (marginal ones
 * left out), then newest. In Hindi only articles with a published Hindi version, so
 * the voice never switches language.
 */
async function pickStories(lang, { max = MAX_STORIES, now = new Date() } = {}) {
  const since = new Date(now.getTime() - 36 * 3600 * 1000);
  let recent = await Article.find({ status: 'published', publishedAt: { $gte: since }, importance: { $not: { $lte: 2 } } })
    .sort({ importance: -1, publishedAt: -1 }).limit(40).lean();
  if (!recent.length) recent = await Article.find({ status: 'published', importance: { $not: { $lte: 2 } } }).sort({ publishedAt: -1 }).limit(40).lean();
  return recent
    .map((a) => ({ a, t: articleText(a, lang) }))
    .filter(({ t }) => t.lang === lang)
    .slice(0, max);
}

/** The plain script used when the AI script isn't available: title, summary, three points. */
function fallbackScript(stories, lang, date = new Date()) {
  const sep = lang === 'hi' ? '। ' : '. ';
  const day = formatLongDateIn(lang, date);
  return {
    intro: lang === 'hi'
      ? `नमस्ते। यह ${day} की करेंट अफेयर्स ब्रीफिंग है। आज ${stories.length} खबरें।`
      : `Hello. This is your current affairs briefing for ${day}. ${stories.length} stories today.`,
    segments: stories.map(({ a, t }) => ({
      article: a._id,
      title: t.title,
      text: [t.title, t.summary, ...(t.keyPoints || []).slice(0, 3)].map(speakable).join(sep),
    })),
    outro: lang === 'hi'
      ? 'आज की ब्रीफिंग यहीं समाप्त होती है। आज का क्विज़ ज़रूर हल करें।'
      : 'That’s the briefing. Don’t forget today’s quiz.',
  };
}

// ---------- AI-written script ----------

const SCRIPT_SYSTEM_PROMPT = `You write the script for "Unbound Daily", a short daily current-affairs audio briefing for students preparing for Indian competitive exams (UPSC, State PSC, SSC, Banking, Railways, Defence). It is read aloud by a single presenter's voice, so write for the ear, not the page.

Style:
- Warm, clear and confident, like a good teacher presenting the news on radio. Speak to the listener ("you").
- Short sentences, one idea each. No lists, bullet points, headings, brackets, symbols or emojis.
- Use only facts from the articles given. Never add facts, numbers or opinions of your own.
- Write numbers the way a presenter would say them ("16,300 crore rupees", "2023", "73rd amendment"). Spell out unusual abbreviations the first time ("the Securities and Exchange Board of India, SEBI").
- Natural links between stories ("Closer to home…", "In the economy…", "Next, environment."), never "Story number two".

Structure:
- intro: 30 to 50 words. Greet, say the date, and preview the two or three biggest stories in a phrase each.
- segments: one per article, in the order given, 90 to 140 words each: what happened, why it matters for the exam (the syllabus topic or a likely question), and end with one fact worth remembering ("Remember: …").
- outro: 40 to 70 words. A quick recap of three facts to remember from today, then remind the listener to take today's quiz.

Language: write everything in the requested language. For Hindi, use clear spoken Hindi in Devanagari, the register of Akashvani news, with English words only where aspirants commonly use them (GDP, RBI). Keep digits 0-9 for numbers.

Return JSON matching the schema.`;

const SCRIPT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['intro', 'segments', 'outro'],
  properties: {
    intro: { type: 'string' },
    segments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'text'],
        properties: { id: { type: 'string', description: 'The article id from the input, unchanged' }, text: { type: 'string' } },
      },
    },
    outro: { type: 'string' },
  },
};

function buildScriptPrompt(stories, lang, date = new Date()) {
  const input = {
    language: lang === 'hi' ? 'Hindi' : 'English',
    date: formatLongDateIn(lang, date),
    articles: stories.map(({ a, t }) => ({
      id: String(a._id),
      title: t.title,
      summary: t.summary,
      whatHappened: t.body,
      background: t.background || undefined,
      facts: t.keyPoints,
      whyItMatters: t.upscRelevance,
      exams: a.tags?.exams,
    })),
  };
  return `Write today's briefing script.\n\n${JSON.stringify(input, null, 2)}`;
}

const DEVANAGARI = /[ऀ-ॿ]/;
const words = (s) => String(s).split(/\s+/).filter(Boolean).length;

/** Checks the AI script and returns it in briefing shape, or { error }. */
function validateScript(data, stories, lang) {
  const text = (min, max) => z.string().trim().refine((s) => words(s) >= min && words(s) <= max, `must be ${min}–${max} words`)
    .refine((s) => lang !== 'hi' || DEVANAGARI.test(s), 'must be in Hindi');
  const shape = z.object({
    intro: text(10, 120),
    segments: z.array(z.object({ id: z.string(), text: text(30, 260) })),
    outro: text(10, 160),
  }).safeParse(data);
  if (!shape.success) return { error: `${shape.error.issues[0].path.join('.')} ${shape.error.issues[0].message}` };
  const byId = new Map(shape.data.segments.map((s) => [s.id, s.text]));
  const missing = stories.filter(({ a }) => !byId.has(String(a._id)));
  if (missing.length) return { error: `segments missing for ${missing.length} article(s)` };
  return {
    script: {
      intro: speakable(shape.data.intro),
      segments: stories.map(({ a, t }) => ({ article: a._id, title: t.title, text: speakable(byId.get(String(a._id))) })),
      outro: speakable(shape.data.outro),
    },
  };
}

/** AI-written script: { script, model } (throws on provider errors, returns { error } on bad output). */
async function writeScript({ provider, stories, lang, date = new Date() }) {
  const r = await provider.generateJSON({
    system: SCRIPT_SYSTEM_PROMPT,
    prompt: buildScriptPrompt(stories, lang, date),
    schema: SCRIPT_JSON_SCHEMA,
    schemaName: 'briefing_script',
    context: { kind: 'briefing', lang, stories: stories.map(({ a, t }) => ({ id: String(a._id), title: t.title, summary: t.summary })) },
  });
  const checked = validateScript(r.data, stories, lang);
  return checked.error ? { error: checked.error } : { script: checked.script, model: r.model };
}

module.exports = {
  MAX_STORIES, speakable, pickStories, fallbackScript, writeScript, validateScript,
  SCRIPT_SYSTEM_PROMPT, SCRIPT_JSON_SCHEMA, buildScriptPrompt,
};
