'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setupDb, teardownDb, clearDb, http, makeUser } = require('./helpers');
const config = require('../src/config');
const { publishedArticles } = require('./fixtures');
const { User } = require('../src/modules/users/user.model');
const { Article } = require('../src/modules/content/article.model');
const { Briefing } = require('../src/modules/briefing/briefing.model');
const { buildBriefing, buildTodayBriefings, cleanupOld } = require('../src/modules/briefing/build');
const { validateScript } = require('../src/modules/briefing/script');
const { joinParts, encodeMp3, decodeAudio } = require('../src/modules/briefing/tts');
const { createMockProvider } = require('../src/modules/pipeline/ai/mock');
const { translateArticle } = require('../src/modules/pipeline/translate');
const { publishHindi } = require('../src/modules/admin/translation.service');
const { localDateString } = require('../src/lib/dates');

const saved = { premium: { ...config.premium }, dir: config.briefing.dir };
let dir;
before(async () => {
  await setupDb(__filename);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefing-'));
  config.briefing.dir = dir;
});
after(async () => {
  Object.assign(config.premium, saved.premium);
  config.briefing.dir = saved.dir;
  fs.rmSync(dir, { recursive: true, force: true });
  await teardownDb();
});
beforeEach(async () => { await clearDb(); config.premium.enabled = true; });

/** Fake TTS: a tone whose length follows the text (0.02 s per character). */
function fakeTts({ fail = false, rate = 24000 } = {}) {
  const calls = [];
  return {
    name: 'fake', model: 'fake-tts', calls,
    voiceFor: () => 'TestVoice',
    async speak({ text, lang }) {
      calls.push({ text, lang });
      if (fail) throw new Error('TTS is down');
      const pcm = new Int16Array(Math.round(text.length * 0.02 * rate));
      for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.round(3000 * Math.sin(i / 8));
      return { pcm, sampleRate: rate };
    },
  };
}

async function premiumUser() {
  const u = await makeUser();
  await User.updateOne({ _id: u.user._id }, { $set: { premium: { plan: 'complimentary', until: new Date(Date.now() + 86400000), source: 'admin', status: 'active' } } });
  return u;
}

test('joins parts with pauses and encodes a playable MP3', async () => {
  const { pcm, starts } = joinParts([new Int16Array(24000), new Int16Array(12000), new Int16Array(24000)], 24000, 0.5);
  assert.deepEqual(starts, [0, 1.5, 2.5]);
  assert.equal(pcm.length, 24000 * 3.5);
  const mp3 = await encodeMp3(pcm, 24000);
  assert.ok(mp3.length > 1000);
  assert.ok(mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0, 'starts with an MPEG frame header');
});

test('builds an AI-scripted, voiced briefing and serves it by signed link', async () => {
  const editor = await makeUser('editor');
  await publishedArticles(4, editor.user._id);
  const tts = fakeTts();
  const r = await buildBriefing({ lang: 'en', provider: createMockProvider(), tts });
  assert.equal(r.result, 'audio');
  assert.equal(r.segments, 4);
  assert.equal(tts.calls.length, 6, 'intro, 4 stories, outro');

  const doc = await Briefing.findOne({ lang: 'en' });
  assert.equal(doc.scriptModel, 'mock-1');
  assert.match(doc.intro, /welcome to today/);
  assert.ok(fs.existsSync(path.join(dir, doc.audio.file)));
  const starts = doc.segments.map((s) => s.start);
  assert.ok(starts[0] > 0 && starts.every((s, i) => !i || s > starts[i - 1]), 'story start times increase');
  assert.ok(doc.outroStart > starts[3]);

  const u = await premiumUser();
  const res = await http().get('/api/v1/briefing/today').set(u.auth);
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 4);
  assert.equal(res.body.items[0].start, starts[0]);
  assert.match(res.body.items[0].text, /This matters for the exam/);
  assert.ok(res.body.audio.durationSec > 0);
  assert.equal(res.body.minutes, Math.max(1, Math.round(res.body.audio.durationSec / 60)));

  const audio = await http().get(res.body.audio.url).buffer(true).parse((r2, cb) => { const b = []; r2.on('data', (c) => b.push(c)); r2.on('end', () => cb(null, Buffer.concat(b))); });
  assert.equal(audio.status, 200);
  assert.equal(audio.headers['content-type'], 'audio/mpeg');
  assert.equal(audio.body.length, doc.audio.bytes);
  const part = await http().get(res.body.audio.url).set('Range', 'bytes=0-99');
  assert.equal(part.status, 206);

  const tampered = res.body.audio.url.replace(/sig=[^&]+/, 'sig=abc');
  assert.equal((await http().get(tampered)).status, 403);
  const expired = res.body.audio.url.replace(/exp=\d+/, 'exp=1000');
  assert.equal((await http().get(expired)).status, 403);
  assert.equal((await http().get('/api/v1/briefing/audio/..%2F..%2Fpackage.json?exp=9999999999&sig=x')).status, 403);

  // Running again leaves a finished briefing alone.
  assert.equal((await buildBriefing({ lang: 'en', provider: createMockProvider(), tts })).result, 'exists');
  assert.equal(tts.calls.length, 6);
});

test('Hindi waits for enough translated stories before noon, then builds in Hindi', async () => {
  const editor = await makeUser('editor');
  const [a1] = await publishedArticles(3, editor.user._id);
  await translateArticle(a1._id, { provider: createMockProvider() });
  await publishHindi(a1._id, { userId: editor.user._id });
  const today = localDateString();
  const morning = new Date(`${today}T09:00:00+05:30`);
  const afternoon = new Date(`${today}T13:00:00+05:30`);
  const tts = fakeTts();
  assert.deepEqual(await buildBriefing({ lang: 'hi', provider: createMockProvider(), tts, now: morning }), { lang: 'hi', result: 'waiting', stories: 1 });
  const r = await buildBriefing({ lang: 'hi', provider: createMockProvider(), tts, now: afternoon });
  assert.equal(r.result, 'audio');
  assert.ok(tts.calls.every((c) => c.lang === 'hi'));
  const doc = await Briefing.findOne({ lang: 'hi' });
  assert.match(doc.intro, /नमस्ते/);
  assert.equal(doc.segments.length, 1);
});

test('a bad AI script falls back to the plain script; failed audio is retried', async () => {
  const editor = await makeUser('editor');
  const arts = await publishedArticles(3, editor.user._id);
  await Article.updateOne({ _id: arts[0]._id }, { $set: { title: `${arts[0].title} [bad-script]` } });
  const r = await buildBriefing({ lang: 'en', provider: createMockProvider(), tts: fakeTts({ fail: true }) });
  assert.equal(r.result, 'audio-failed');
  let doc = await Briefing.findOne({ lang: 'en' });
  assert.equal(doc.scriptModel, '');
  assert.match(doc.intro, /^Hello\. This is your current affairs briefing/);
  assert.equal(doc.audioAttempts, 1);
  assert.match(doc.audioError, /TTS is down/);

  const u = await premiumUser();
  const res = await http().get('/api/v1/briefing/today').set(u.auth);
  assert.equal(res.body.audio, null, 'no audio yet: the app uses the phone voice');
  assert.equal(res.body.items.length, 3);

  const again = await buildBriefing({ lang: 'en', provider: createMockProvider(), tts: fakeTts() });
  assert.equal(again.result, 'audio');
  doc = await Briefing.findOne({ lang: 'en' });
  assert.ok(doc.audio.file);
  assert.equal(doc.scriptModel, '', 'script is kept; only the audio was redone');
});

test('a retracted story drops the stored briefing; audio off still improves the script', async () => {
  const editor = await makeUser('editor');
  const arts = await publishedArticles(3, editor.user._id);
  const r = await buildBriefing({ lang: 'en', provider: createMockProvider(), tts: null });
  assert.equal(r.result, 'script');
  const u = await premiumUser();
  let res = await http().get('/api/v1/briefing/today').set(u.auth);
  assert.equal(res.body.audio, null);
  assert.match(res.body.intro, /welcome to today/);

  await Article.updateOne({ _id: arts[1]._id }, { $set: { status: 'retracted' } });
  res = await http().get('/api/v1/briefing/today').set(u.auth);
  assert.match(res.body.intro, /^Hello\. This is your current affairs briefing/, 'falls back to a fresh plain script');
  assert.equal(res.body.items.length, 2);
});

test('the job waits until morning and old briefings are cleaned up', async () => {
  const early = new Date(`${localDateString()}T04:00:00+05:30`);
  assert.deepEqual(await buildTodayBriefings({ now: early, provider: createMockProvider(), tts: null }), { skipped: 'too early' });

  fs.writeFileSync(path.join(dir, 'old.mp3'), 'x');
  await Briefing.create({ date: '2020-01-01', lang: 'en', segments: [], audio: { file: 'old.mp3' } });
  assert.equal(await cleanupOld(), 1);
  assert.equal(fs.existsSync(path.join(dir, 'old.mp3')), false);
  assert.equal(await Briefing.countDocuments(), 0);
});

test('script checks: word counts, Hindi, every story present', () => {
  const stories = [{ a: { _id: 'a1' }, t: { title: 'One' } }, { a: { _id: 'a2' }, t: { title: 'Two' } }];
  const seg = (id) => ({ id, text: 'word '.repeat(60) });
  const ok = validateScript({ intro: 'word '.repeat(20), segments: [seg('a2'), seg('a1')], outro: 'word '.repeat(20) }, stories, 'en');
  assert.deepEqual(ok.script.segments.map((s) => s.title), ['One', 'Two'], 'kept in the given order');
  assert.match(validateScript({ intro: 'word '.repeat(20), segments: [seg('a1')], outro: 'word '.repeat(20) }, stories, 'en').error, /missing for 1/);
  assert.match(validateScript({ intro: 'short', segments: [seg('a1'), seg('a2')], outro: 'word '.repeat(20) }, stories, 'en').error, /intro must be/);
  assert.match(validateScript({ intro: 'word '.repeat(20), segments: [seg('a1'), seg('a2')], outro: 'word '.repeat(20) }, stories, 'hi').error, /Hindi/);
});

test('decodeAudio keeps only the sound: WAV header and trailing C2PA chunk are dropped', () => {
  const samples = Int16Array.from([0, 100, -100, 32767, -32768, 5]);
  const raw = Buffer.from(samples.buffer);
  const chunk = (id, body) => {
    const head = Buffer.alloc(8);
    head.write(id, 'latin1');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
  };
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0); fmt.writeUInt16LE(1, 2); fmt.writeUInt32LE(22050, 4); fmt.writeUInt32LE(44100, 8); fmt.writeUInt16LE(2, 12); fmt.writeUInt16LE(16, 14);
  const wav = (...chunks) => { const b = Buffer.concat([Buffer.from('WAVE'), ...chunks]); const h = Buffer.alloc(8); h.write('RIFF'); h.writeUInt32LE(b.length, 4); return Buffer.concat([h, b]); };

  const r = decodeAudio(wav(chunk('fmt ', fmt), chunk('LIST', Buffer.alloc(7, 9)), chunk('data', raw), chunk('C2PA', Buffer.alloc(7708, 0x7f))), 'audio/wav');
  assert.deepEqual([...r.pcm], [...samples]);
  assert.equal(r.sampleRate, 22050);

  const plain = decodeAudio(raw, 'audio/L16;codec=pcm;rate=16000');
  assert.deepEqual([...plain.pcm], [...samples]);
  assert.equal(plain.sampleRate, 16000);

  assert.throws(() => decodeAudio(wav(chunk('fmt ', fmt)), 'audio/wav'), /no audio data/);
  assert.throws(() => decodeAudio(raw, 'audio/mpeg'), /Unsupported/);
});

test('a used-up speech quota does not count as a failed attempt', async () => {
  const editor = await makeUser('editor');
  await publishedArticles(3, editor.user._id);
  const limited = { ...fakeTts(), async speak() { throw Object.assign(new Error('quota exceeded'), { status: 429 }); } };
  for (let i = 0; i < 4; i += 1) {
    assert.equal((await buildBriefing({ lang: 'en', provider: createMockProvider(), tts: limited })).result, 'rate-limited');
  }
  assert.equal((await Briefing.findOne({ lang: 'en' })).audioAttempts, 0);
  assert.equal((await buildBriefing({ lang: 'en', provider: createMockProvider(), tts: fakeTts() })).result, 'audio');
});
