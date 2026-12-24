import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * When to show the occasional "How useful is Unbound Daily?" popup. The server says
 * whether it's on and how often (GET /meta → feedbackPrompt); this phone remembers when
 * it was first used, when the popup was last shown, and whether the user said
 * "Don't ask again".
 *
 * Rules: only after the user has read at least half of an article in this session,
 * never on the first day of use, at most once every `intervalDays` days.
 */
const KEY = 'feedbackPrompt:v1';
const DAY = 86400000;
// Development builds can set EXPO_PUBLIC_FEEDBACK_PROMPT_TEST=1 to skip the waiting
// rules and see the popup after any article. Never applies to store builds.
const TEST = __DEV__ && process.env.EXPO_PUBLIC_FEEDBACK_PROMPT_TEST === '1';

let readArticle = false;

async function load() {
  try { return JSON.parse((await AsyncStorage.getItem(KEY)) || '{}'); } catch { return {}; }
}
async function save(state) {
  try { await AsyncStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
}

/** Remembers the first day this phone used the app (call once at start-up). */
export async function noteAppOpened() {
  const s = await load();
  if (!s.firstSeen) await save({ ...s, firstSeen: Date.now() });
}

/** The article screen calls this once the reader is halfway through. */
export function noteArticleRead() { readArticle = true; }

/** Whether to show the popup now. Uses up the "read an article" signal either way. */
export async function shouldShowPrompt({ active, intervalDays = 3 } = {}, now = Date.now()) {
  if (!readArticle || !active) return false;
  readArticle = false;
  const s = await load();
  if (s.optedOut) return false;
  if (TEST) return true;
  if (!s.firstSeen || now - s.firstSeen < DAY) return false;
  return !s.lastShown || now - s.lastShown >= intervalDays * DAY;
}

export async function notePromptShown() { await save({ ...(await load()), lastShown: Date.now() }); }
export async function optOutOfPrompt() { await save({ ...(await load()), optedOut: true }); }
