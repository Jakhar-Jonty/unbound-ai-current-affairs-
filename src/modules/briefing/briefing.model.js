'use strict';
const mongoose = require('mongoose');

const segmentSchema = new mongoose.Schema(
  {
    article: { type: mongoose.Schema.Types.ObjectId, ref: 'Article', required: true },
    title: String,
    text: String,
    start: Number, // seconds into the audio file
  },
  { _id: false },
);

/**
 * One day's briefing in one language: the spoken script and, when voiced, the MP3
 * file (in config.briefing.dir). Built by the briefing-audio job.
 */
const briefingSchema = new mongoose.Schema(
  {
    date: { type: String, required: true }, // YYYY-MM-DD, app timezone
    lang: { type: String, enum: ['en', 'hi'], required: true },
    intro: String,
    segments: [segmentSchema],
    outro: String,
    outroStart: Number,
    scriptModel: String, // empty when the plain fallback script was used
    audio: {
      file: String,
      durationSec: Number,
      bytes: Number,
      model: String,
      voice: String,
    },
    audioError: String,
    audioAttempts: { type: Number, default: 0 },
  },
  { timestamps: true },
);

briefingSchema.index({ date: 1, lang: 1 }, { unique: true });

module.exports = { Briefing: mongoose.model('Briefing', briefingSchema) };
