'use strict';
const mongoose = require('mongoose');
const config = require('../../config');

/**
 * App-wide switches that admins change from the admin panel (stored in MongoDB, so
 * they apply to the API and the worker without a restart or redeploy).
 *
 * autoPublish: when on, AI-generated articles (with their questions) and Hindi
 *   translations that pass the automatic checks go live straight away instead of
 *   waiting in the review queue. Editors can still correct or retract them.
 *
 * feedbackPrompt: the app's occasional "How useful is Unbound Daily?" popup for
 *   signed-in users, shown after reading an article at most once every
 *   `intervalDays` days, until `until` (an ISO date; null for no end date).
 *
 * examDates: upcoming exam dates for the app's countdown, e.g.
 *   [{ exam: 'upsc', name: 'UPSC Prelims 2027', nameHi: 'यूपीएससी प्रारंभिक परीक्षा 2027', date: '2027-05-23' }]
 *   Empty until an admin adds them (official dates change, so none are built in).
 */
// The default applies until an admin changes the setting in the admin panel.
const DEFAULTS = {
  autoPublish: config.pipeline.autoPublishDefault,
  feedbackPrompt: { enabled: false, intervalDays: 3, until: null },
  examDates: [],
};

const settingSchema = new mongoose.Schema(
  {
    _id: String, // setting name
    value: mongoose.Schema.Types.Mixed,
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);
const Setting = mongoose.model('Setting', settingSchema);

async function getSettings() {
  const rows = await Setting.find({ _id: { $in: Object.keys(DEFAULTS) } }).lean();
  const out = { ...DEFAULTS };
  for (const r of rows) out[r._id] = r.value;
  return out;
}

async function getSetting(name) {
  return (await getSettings())[name];
}

async function updateSettings(changes, { userId } = {}) {
  for (const [name, value] of Object.entries(changes)) {
    if (!(name in DEFAULTS)) continue;
    await Setting.updateOne({ _id: name }, { $set: { value, updatedBy: userId } }, { upsert: true });
  }
  return getSettings();
}

/** What the app needs to know about the feedback popup: whether it's on now, and how often. */
function feedbackPromptForApp(fp, now = new Date()) {
  const p = { ...DEFAULTS.feedbackPrompt, ...(fp || {}) };
  const active = !!p.enabled && (!p.until || now < new Date(p.until));
  return { active, intervalDays: p.intervalDays };
}

/** Exam dates still to come (today counts), soonest first. `today` is YYYY-MM-DD in the app timezone. */
function upcomingExamDates(list, today) {
  return (Array.isArray(list) ? list : [])
    .filter((e) => e && e.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ exam, name, nameHi, date }) => ({ exam, name, nameHi: nameHi || '', date }));
}

module.exports = { Setting, DEFAULTS, getSettings, getSetting, updateSettings, feedbackPromptForApp, upcomingExamDates };
