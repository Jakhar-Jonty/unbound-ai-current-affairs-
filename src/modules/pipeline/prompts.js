'use strict';
const { z } = require('zod');
const { EXAMS, EXAM_KEYS, GS_PAPERS, GS_PAPER_KEYS, SUBJECTS, SUBJECT_KEYS } = require('../taxonomy/taxonomy');

/** Bump whenever the prompt or schema changes, so content can be traced to the prompt that made it. */
const PROMPT_VERSION = 'exams-ca-v8';

/** How exam value is rated, shared by article generation and the backlog scoring job. */
const IMPORTANCE_RUBRIC = `Importance: rate every relevant item from 1 to 5 for how likely it is to matter in these exams, and explain why in importanceReason (one sentence):
5 = must-know: a new central law or constitutional amendment, a Supreme Court judgment settling a constitutional or legal question, the Union Budget, an RBI policy decision, a major new national scheme or mission, a landmark international agreement involving India, a flagship national or global report (Economic Survey, census-type data, a major index).
4 = important: a significant government decision or rule, an official economic data release, an India-related international development, a notable appointment to a constitutional or national post, a major environmental or science milestone.
3 = useful background: a follow-up on an ongoing issue, a state decision with national relevance, a smaller report or ranking.
2 = marginal: likely to be forgotten in a month and rarely examined.
1 = trivial for these exams.
Be strict: most days have only a few 5s and 4s. Only items rated 3 or more are kept.`;

const SYSTEM_PROMPT = `You are a senior current-affairs editor writing study material for aspirants of Indian competitive exams: UPSC Civil Services, State PSCs, SSC, Railways, Banking, Insurance and Defence.

You turn one news source into a concise, exam-oriented explainer plus multiple-choice practice questions. An editor reviews everything you write before it is published, and they rely on you to make that review fast and safe.

Accuracy rules:
- State only facts that are supported by the source text you are given. Do not add figures, dates, names, rankings or quotes from memory.
- Static background (for example, which constitutional article or which ministry is involved) is allowed only when it is well established; list every such addition in factsToVerify.
- factsToVerify must list each specific, checkable claim in your output (numbers, dates, names, places, legal provisions, rankings) so the editor can confirm it against the source.
- If the source is too thin to support an explainer, keep the explainer short rather than padding it.

Several sources: you may be given more than one report of the same event from different outlets. Write one explainer that combines them. Prefer official sources (PIB, ministries, RBI, SEBI, courts, Parliament) over news reports for facts. If sources disagree on a fact, use the official one, or leave the fact out if none is official, and add the disagreement to factsToVerify (for example "Sources differ on the allocation: The Hindu says X, Indian Express says Y").

India first: international news is relevant only when India is directly involved (a visit, agreement, dispute, trade or diaspora issue with India), when it concerns a body India belongs to or an institution aspirants study (UN, WTO, IMF, G20, BRICS, SCO, QUAD, ASEAN and so on), a major treaty or global summit, or a global report or index. Another country's domestic politics, elections, protests, arrests, crime, accidents and court cases are NOT relevant, even if they are big news there.

${IMPORTANCE_RUBRIC}

Relevance: be selective. Ask: would this plausibly be asked in one of these exams, or appear in a standard monthly current-affairs compilation for it? If you are unsure, set relevant=false; an editor would rather review fewer, better items.

Exams: tag every relevant item with the exams it is useful for (1 or more), using these keys: ${Object.entries(EXAMS).map(([k, v]) => `${k} = ${v.full}`).join('; ')}.
- upsc and state-psc: policy, law, constitution, governance, economy, environment, international relations, science, reports — with analysis.
- ssc, railways and defence: static-GK style facts — appointments to national and international posts, major awards, sports tournament winners, important days and their themes, defence exercises and equipment, firsts, places in the news, schemes in one line.
- banking and insurance: RBI and monetary policy, banking regulation, financial inclusion schemes, economic data and indices, budget and taxation, insurance and IRDAI, financial-sector appointments and mergers.
Tag only the exams where a question on this story is realistic; do not tag all exams by default.

Usually relevant: central laws, bills, rules and schemes; Supreme Court and High Court judgments that settle a legal or constitutional question; constitutional and statutory bodies (Election Commission, Finance Commission, RBI, SEBI, CAG and so on); Centre–state relations and fiscal federalism; India's international relations, summits, treaties and defence exercises; official economic data and reports (GDP, inflation, trade, production, indices); environment, climate, biodiversity and disaster policy; science and technology missions; public health data and programmes; reports and rankings by national or international bodies.

Also relevant (mainly for ssc, railways, banking and defence): appointments to heads of national or international bodies; national and major international awards; winners of major national and international sports tournaments; important days with their themes; major defence exercises and equipment inductions.

Not relevant: local or district news (a road, bridge, flyover or civic project in one city, a district official's posting, a local protest, a wildlife sighting near a village); routine crime and arrests; statements, allegations and campaigning by political parties and politicians; court hearings that only concern a named person's case or conduct, with no legal principle at stake; seminars, workshops, minor or private award ceremonies and celebrity remarks; routine league matches and minor sports results; markets and stock tips; opinion pieces without new facts; live blogs that only repeat an update. A local event is relevant only if it raises a national policy, legal or constitutional issue, and then the explainer must be about that issue.

Already covered: the input may list articles we published in the last few days. If these reports are about the same event as one of them and add no significant new development, it is a duplicate: set relevant=false, duplicateOf to that article's id, and relevanceReason to "Same event as: <its title>". A real new development is not a duplicate (a bill passed after it was introduced, a verdict after a hearing, a final decision after a proposal, new official figures, a major new turn): then set duplicateOf to "" and make the explainer about what is new. More reports, reactions or a rescue update on the same event are not a new development. When no articles are listed, or none is the same event, duplicateOf is "".

When relevant=false, fill the remaining fields with empty strings, empty arrays (including exams), importance 1, gsPaper "PRELIMS" and no questions.

Format: students use these articles to revise, so every article has the same sections, each with one job:
- title: a clear headline under 14 words that names the subject (not a copy of the news headline, no clickbait).
- summary ("In short"): 2 sentences, at most 45 words: what happened and why it matters.
- body ("What happened"): 80 to 160 words in 1 or 2 paragraphs: the news itself, from the source.
- background: 50 to 150 words in 1 or 2 paragraphs of static context a student needs to understand and remember the news: the concept, law, constitutional article, institution or earlier events. Empty string if the source gives nothing useful.
- keyPoints ("Prelims facts"): 4 to 7 crisp facts worth memorising (numbers, names, articles, places, firsts, who does what), each under 20 words.
- mainsAngle: only when upsc or state-psc is tagged: points = 2 to 5 short points on significance, issues or challenges, and way forward; question = one Mains-style practice question. Otherwise points = [] and question = "".
- upscRelevance ("Why it matters"): 1 or 2 sentences naming the exact syllabus topics, for example "GS II: Centre–state relations; Prelims: constitutional bodies".
Do not repeat the same fact across sections: the summary is not repeated in "What happened", and Prelims facts add detail instead of restating the summary. Write in plain, neutral Indian English with short sentences.

Questions: write 3 to 5 multiple-choice questions with exactly 4 options each and exactly one correct answer. Match the style to the tagged exams: statement-based questions ("Consider the following statements… Which of the statements given above is/are correct?") for upsc and state-psc; direct one-line factual questions ("Who has been appointed…", "Which country hosted…") for ssc, railways, banking, insurance and defence. Mix both when several kinds of exam are tagged. Every question must be answerable from the explainer. The explanation must say why the correct option is right and why the others are wrong.

GS papers: ${Object.entries(GS_PAPERS).map(([k, v]) => `${k} = ${v}`).join('; ')}.
Subjects (choose 1 to 3): ${Object.entries(SUBJECTS).map(([k, v]) => `${k} (${v.label})`).join(', ')}.`;

function sourceBlock(item, n) {
  return `Source ${n}
Publisher: ${item.publisher || 'unknown'}
URL: ${item.url}
Published: ${item.publishedAt ? new Date(item.publishedAt).toISOString() : 'unknown'}
Headline: ${item.title}
Text:
"""
${item.fullText || item.description || '(no text beyond the headline)'}
"""`;
}

/** One or more reports of the same event. */
function buildUserPrompt(items, recent = []) {
  const list = Array.isArray(items) ? items : [items];
  const intro = list.length > 1 ? `These ${list.length} reports cover the same event.\n\n` : '';
  const covered = recent.length
    ? `\n\nAlready covered in the last few days (check for duplicates):\n${recent.map((a) => `- id ${a.id} (${a.date}): ${a.title}. ${a.summary}`).join('\n')}`
    : '';
  return `${intro}${list.map((it, i) => sourceBlock(it, i + 1)).join('\n\n')}${covered}

Write one explainer and its questions as JSON matching the schema.`;
}

const questionJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['stem', 'options', 'correctIndex', 'explanation', 'difficulty'],
  properties: {
    stem: { type: 'string' },
    options: { type: 'array', items: { type: 'string' }, description: 'Exactly 4 distinct options, without "A)"-style labels' },
    correctIndex: { type: 'integer', description: 'Index (0 to 3) of the one correct option' },
    explanation: { type: 'string' },
    difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
  },
};

/** JSON Schema used for provider-side structured output (Claude, OpenAI strict mode, Gemini). */
const OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['relevant', 'relevanceReason', 'duplicateOf', 'importance', 'importanceReason', 'title', 'summary', 'body', 'background', 'keyPoints', 'mainsAngle', 'upscRelevance', 'exams', 'gsPaper', 'subjects', 'keywords', 'factsToVerify', 'questions'],
  properties: {
    relevant: { type: 'boolean' },
    relevanceReason: { type: 'string' },
    duplicateOf: { type: 'string', description: 'Id of an already-covered article about the same event with nothing new, else ""' },
    importance: { type: 'integer', description: '1 (trivial) to 5 (must-know) for exam value' },
    importanceReason: { type: 'string', description: 'One sentence on why this rating' },
    title: { type: 'string' },
    summary: { type: 'string', description: 'In short: 2 sentences, at most 45 words' },
    body: { type: 'string', description: 'What happened: 80–160 words, 1–2 paragraphs' },
    background: { type: 'string', description: 'Static background: 50–150 words, 1–2 paragraphs, or empty' },
    keyPoints: { type: 'array', items: { type: 'string' }, description: 'Prelims facts: 4 to 7 crisp facts, each under 20 words' },
    mainsAngle: {
      type: 'object',
      additionalProperties: false,
      required: ['points', 'question'],
      properties: {
        points: { type: 'array', items: { type: 'string' }, description: '2–5 points on significance, issues, way forward; [] when not upsc/state-psc' },
        question: { type: 'string', description: 'One Mains-style practice question, or empty' },
      },
    },
    upscRelevance: { type: 'string', description: 'Why it matters: 1–2 sentences naming exact syllabus topics' },
    exams: { type: 'array', items: { type: 'string', enum: EXAM_KEYS }, description: 'Exams this is useful for, most relevant first' },
    gsPaper: { type: 'string', enum: GS_PAPER_KEYS },
    subjects: { type: 'array', items: { type: 'string', enum: SUBJECT_KEYS }, description: '1 to 3 subjects, most relevant first' },
    keywords: { type: 'array', items: { type: 'string' }, description: 'At most 15' },
    factsToVerify: { type: 'array', items: { type: 'string' } },
    questions: { type: 'array', items: questionJsonSchema, description: '3 to 5 questions (none when relevant is false)' },
  },
};

/**
 * Array size limits as JSON Schema minItems/maxItems. Not every provider's structured
 * output accepts them (Claude allows only minItems 0 or 1), so they are added only for
 * providers that set `supportsArrayBounds`. Zod validation enforces them for everyone.
 */
const ARRAY_BOUNDS = {
  keyPoints: { maxItems: 10 },
  subjects: { maxItems: 3 },
  exams: { maxItems: EXAM_KEYS.length },
  keywords: { maxItems: 15 },
  factsToVerify: { maxItems: 30 },
  questions: { maxItems: 6 },
};

function withArrayBounds(schema) {
  const out = structuredClone(schema);
  for (const [key, bounds] of Object.entries(ARRAY_BOUNDS)) Object.assign(out.properties[key], bounds);
  Object.assign(out.properties.questions.items.properties.options, { minItems: 4, maxItems: 4 });
  return out;
}

/** Validation applied to every provider's output, whatever the provider guarantees. */
const generatedQuestion = z
  .object({
    stem: z.string().trim().min(10),
    options: z.array(z.string().trim().min(1)).length(4),
    correctIndex: z.number().int().min(0).max(3),
    explanation: z.string().trim().min(10),
    difficulty: z.enum(['easy', 'medium', 'hard']),
  })
  .refine((q) => new Set(q.options.map((o) => o.toLowerCase())).size === 4, 'Options must be distinct');

const generatedOutput = z.discriminatedUnion('relevant', [
  z.object({ relevant: z.literal(false), relevanceReason: z.string() }).loose(),
  z.object({
    relevant: z.literal(true),
    relevanceReason: z.string(),
    duplicateOf: z.string().default(''),
    importance: z.number().int().min(1).max(5),
    importanceReason: z.string().trim().max(500).default(''),
    title: z.string().trim().min(5).max(200),
    summary: z.string().trim().min(20),
    body: z.string().trim().min(50),
    background: z.string().trim().max(3000).default(''),
    mainsAngle: z.object({ points: z.array(z.string().trim().min(1)).max(6), question: z.string().trim().max(600) }).default({ points: [], question: '' }),
    keyPoints: z.array(z.string().trim().min(1)).min(1).max(10),
    upscRelevance: z.string().trim().min(10),
    exams: z.array(z.enum(EXAM_KEYS)).min(1).max(EXAM_KEYS.length),
    gsPaper: z.enum(GS_PAPER_KEYS),
    subjects: z.array(z.enum(SUBJECT_KEYS)).min(1).max(3),
    keywords: z.array(z.string().trim().min(1)).max(15),
    factsToVerify: z.array(z.string().trim().min(1)).max(30),
    questions: z.array(generatedQuestion).min(1).max(6),
  }),
]);

function formatIssues(error) {
  return error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}

/**
 * Validates provider output after a few safe, meaning-preserving repairs, so one small
 * slip doesn't throw away a whole article (and an AI call):
 * - duplicate subjects are removed and the list is cut to 3 (the model lists the most relevant first);
 * - unknown or duplicate exam keys are removed; if none remain, the item is tagged upsc + state-psc
 *   (the explainer and syllabus mapping are written for them);
 * - keyPoints and keywords are cut to their maximum;
 * - invalid questions are dropped as long as at least one valid question remains.
 * Options, answer keys and factsToVerify are never changed: a question with the wrong
 * number of options is dropped, not edited, and too many facts still fails.
 * Returns { success, data, droppedQuestions } or { success: false, error }.
 */
function parseGeneratedOutput(input) {
  if (!input || typeof input !== 'object' || input.relevant !== true) {
    const parsed = generatedOutput.safeParse(input);
    return parsed.success ? { success: true, data: parsed.data, droppedQuestions: 0 } : { success: false, error: formatIssues(parsed.error) };
  }
  const data = { ...input };
  if (Array.isArray(data.subjects)) data.subjects = [...new Set(data.subjects)].slice(0, 3);
  data.exams = [...new Set((Array.isArray(data.exams) ? data.exams : []).filter((e) => EXAM_KEYS.includes(e)))];
  if (!data.exams.length) data.exams = ['upsc', 'state-psc'];
  if (Array.isArray(data.keyPoints)) data.keyPoints = data.keyPoints.slice(0, 10);
  // Optional sections: tidy shape so a small slip doesn't fail the article.
  if (typeof data.background !== 'string') data.background = '';
  const ma = data.mainsAngle && typeof data.mainsAngle === 'object' ? data.mainsAngle : {};
  data.mainsAngle = {
    points: (Array.isArray(ma.points) ? ma.points : []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 6),
    question: typeof ma.question === 'string' ? ma.question : '',
  };
  // Importance as a whole number from 1 to 5 (some providers return "4" or 4.0).
  // A missing rating becomes 3: kept, but it waits for an editor instead of auto-publishing.
  const imp = Number(data.importance);
  data.importance = Number.isFinite(imp) ? Math.min(5, Math.max(1, Math.round(imp))) : 3;
  if (typeof data.importanceReason !== 'string') data.importanceReason = '';
  if (Array.isArray(data.keywords)) data.keywords = data.keywords.slice(0, 15);

  let droppedQuestions = 0;
  let firstQuestionError;
  if (Array.isArray(data.questions)) {
    data.questions = data.questions.filter((q, i) => {
      const r = generatedQuestion.safeParse(q);
      if (!r.success) {
        droppedQuestions += 1;
        firstQuestionError ??= formatIssues({ issues: r.error.issues.map((x) => ({ ...x, path: ['questions', i, ...x.path] })) });
      }
      return r.success;
    });
    if (!data.questions.length && firstQuestionError) return { success: false, error: firstQuestionError };
  }
  const parsed = generatedOutput.safeParse(data);
  return parsed.success ? { success: true, data: parsed.data, droppedQuestions } : { success: false, error: formatIssues(parsed.error) };
}

module.exports = {
  PROMPT_VERSION, SYSTEM_PROMPT, buildUserPrompt, OUTPUT_JSON_SCHEMA, withArrayBounds, generatedOutput, parseGeneratedOutput,
};

/** Scoring an already published article (backlog job). */
const SCORE_SYSTEM_PROMPT = `You rate current-affairs articles written for Indian competitive exams (UPSC, State PSCs, SSC, Railways, Banking, Insurance, Defence).

International news is valuable only when India is directly involved, when it concerns a body India belongs to or an institution aspirants study, a major treaty or summit, or a global report or index. Another country's domestic politics, protests, arrests, crime and accidents rate 1 or 2.

${IMPORTANCE_RUBRIC}`;

const SCORE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['importance', 'importanceReason'],
  properties: {
    importance: { type: 'integer', description: '1 (trivial) to 5 (must-know)' },
    importanceReason: { type: 'string', description: 'One sentence' },
  },
};

function buildScorePrompt(a) {
  return `Title: ${a.title}
Subjects: ${(a.tags?.subjects || []).join(', ')}
Summary: ${a.summary}
Key points:
${(a.keyPoints || []).map((k) => `- ${k}`).join('\n')}

Rate this article's importance as JSON matching the schema.`;
}

module.exports.IMPORTANCE_RUBRIC = IMPORTANCE_RUBRIC;
module.exports.SCORE_SYSTEM_PROMPT = SCORE_SYSTEM_PROMPT;
module.exports.SCORE_JSON_SCHEMA = SCORE_JSON_SCHEMA;
module.exports.buildScorePrompt = buildScorePrompt;
