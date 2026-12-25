'use strict';
const config = require('../../config');

/**
 * Text-to-speech and MP3 encoding for the audio briefing.
 * A TTS function takes { text, lang } and returns { pcm: Int16Array, sampleRate }.
 */

const STYLE = {
  en: 'Read this in a warm, clear Indian English news presenter voice, at a calm, steady pace:',
  hi: 'Read this in a warm, clear Hindi news presenter voice (like Akashvani), at a calm, steady pace:',
};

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
      const mime = part.inlineData.mimeType || '';
      const sampleRate = Number((mime.match(/rate=(\d+)/) || [])[1]) || 24000;
      const buf = Buffer.from(part.inlineData.data, 'base64');
      const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 2)));
      return { pcm, sampleRate };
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

module.exports = { createGeminiTts, createTts, joinParts, resample, encodeMp3 };
