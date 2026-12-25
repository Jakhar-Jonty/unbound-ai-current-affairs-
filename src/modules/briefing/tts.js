'use strict';
const config = require('../../config');

/**
 * Text-to-speech and MP3 encoding for the audio briefing.
 * A TTS function takes { text, lang } and returns { pcm: Int16Array, sampleRate }.
 */

const STYLE = {
  en: 'You are a friendly Indian radio host talking to one student you know well. Say this the way a real person speaks: conversational and engaged, natural Indian English, varied pitch and rhythm, small natural pauses, emphasis on the key names and numbers, at a normal lively talking speed. Keep your energy up to the end of every sentence. Do not sound like you are reading:',
  hi: 'Read this in a warm, clear Hindi news presenter voice (like Akashvani), at a calm, steady pace:',
};

/**
 * Speech bytes to { pcm, sampleRate }. Gemini returns either raw 16-bit PCM or a WAV
 * file, which also carries a header and a trailing C2PA (AI label) chunk. Only the
 * WAV's "data" chunk is sound: playing the rest is a burst of loud noise.
 */
function decodeAudio(buf, mimeType = '') {
  let sampleRate = Number((String(mimeType).match(/rate=(\d+)/) || [])[1]) || 24000;
  let data = buf;
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') {
    data = null;
    for (let at = 12; at + 8 <= buf.length && !data;) {
      const id = buf.toString('latin1', at, at + 4);
      const size = buf.readUInt32LE(at + 4);
      const body = at + 8;
      if (id === 'fmt ') {
        const [format, channels, bits] = [buf.readUInt16LE(body), buf.readUInt16LE(body + 2), buf.readUInt16LE(body + 14)];
        if (format !== 1 || channels !== 1 || bits !== 16) throw new Error(`Unsupported WAV (format ${format}, ${channels} channels, ${bits}-bit)`);
        sampleRate = buf.readUInt32LE(body + 4);
      } else if (id === 'data') data = buf.subarray(body, Math.min(buf.length, body + size));
      at = body + size + (size % 2);
    }
    if (!data) throw new Error('WAV has no audio data');
  } else if (/wav|mpeg|mp3|ogg|opus|aac|flac/i.test(mimeType)) {
    throw new Error(`Unsupported audio type ${mimeType}`);
  }
  const even = data.length - (data.length % 2);
  const pcm = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + even));
  return { pcm, sampleRate };
}

/** Gemini speech generation (GEMINI_API_KEY). Returns 16-bit mono PCM. */
function createGeminiTts({ model = config.briefing.ttsModel, voices = config.briefing.voices, client } = {}) {
  let ai = client;
  return {
    name: 'gemini',
    model,
    voiceFor: (lang) => voices[lang] || voices.en,
    async speak({ text, lang }) {
      if (!ai) {
        const { GoogleGenAI } = require('@google/genai');
        ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, apiVersion: 'v1beta' });
      }
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [{ text: `${STYLE[lang] || STYLE.en}\n\n${text}` }] }],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voices[lang] || voices.en } } },
        },
      });
      const part = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      if (!part) throw new Error(`No audio returned (${response.candidates?.[0]?.finishReason || 'unknown reason'})`);
      return decodeAudio(Buffer.from(part.inlineData.data, 'base64'), part.inlineData.mimeType);
    },
  };
}

/** Returns the configured TTS, or null when audio is turned off. */
function createTts() {
  if (config.briefing.tts === 'gemini') return createGeminiTts();
  return null;
}

/** Joins PCM parts with a pause between them; returns { pcm, starts } (start seconds per part). */
function joinParts(parts, sampleRate, pauseSec = 0.7) {
  const pause = Math.round(pauseSec * sampleRate);
  const total = parts.reduce((n, p) => n + p.length, 0) + pause * Math.max(0, parts.length - 1);
  const pcm = new Int16Array(total);
  const starts = [];
  let at = 0;
  parts.forEach((p, i) => {
    if (i) at += pause;
    starts.push(Math.round((at / sampleRate) * 10) / 10);
    pcm.set(p, at);
    at += p.length;
  });
  return { pcm, starts };
}

/** Linear resample, used only if a part comes back at a different sample rate. */
function resample(pcm, from, to) {
  if (from === to) return pcm;
  const out = new Int16Array(Math.round((pcm.length * to) / from));
  for (let i = 0; i < out.length; i += 1) out[i] = pcm[Math.min(pcm.length - 1, Math.round((i * from) / to))];
  return out;
}

/** 16-bit mono PCM to MP3 (48 kbps is plenty for speech: about 2 MB for 5 minutes). */
async function encodeMp3(pcm, sampleRate, kbps = 48) {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const enc = new Mp3Encoder(1, sampleRate, kbps);
  const chunks = [];
  const push = (b) => { if (b.length) chunks.push(Buffer.from(b.buffer, b.byteOffset, b.length)); };
  for (let i = 0; i < pcm.length; i += 1152) push(enc.encodeBuffer(pcm.subarray(i, i + 1152)));
  push(enc.flush());
  return Buffer.concat(chunks);
}

module.exports = { decodeAudio, createGeminiTts, createTts, joinParts, resample, encodeMp3 };
