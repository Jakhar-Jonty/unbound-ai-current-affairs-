# Unbound AI – Current Affairs (backend, pipeline, admin)

Backend for a current affairs app for UPSC aspirants. An AI pipeline turns news feeds into exam explainers and MCQs. Editors check each item against its sources before it goes live. Every user then reads the same published library, while quiz attempts, bookmarks and progress are stored per user.

This repository holds the **API**, the **automated content pipeline**, the **admin panel** and the **mobile app** (`mobile/`, Expo / React Native; see [mobile/README.md](mobile/README.md)).

Brand palette, used in both the app and the admin panel: `#151515` black, `#F5F2EC` ivory, `#777777` grey, `#FF7928` orange.

## How it works

```
 News feeds (RSS/Atom)                                   Mobile app (React Native)
        │                                                        │
        ▼                                                        ▼
 ┌──────────────┐  ingest-feeds   ┌────────────┐          ┌──────────────┐
 │ Worker       │ ───────────────▶│  RawItem   │          │  API (Express)│
 │ (node-cron)  │  generate-      │  queue     │          │  /api/v1      │
 │              │  content ──────▶│            │──AI────▶ │               │
 │              │                 └────────────┘ Claude / │               │
 │              │                       │        OpenAI / │               │
 │              │                       ▼        Gemini   │               │
 │              │              Article + Questions        │               │
 │              │              status: in_review          │               │
 │              │                       │                 │               │
 │              │        Editor checks flagged facts      │               │
 │              │        in the admin panel → publish     │               │
 │              │                       │                 │               │
 │              │  daily-quiz ─────▶ Daily quiz + push ──▶│               │
 └──────────────┘                                          └──────────────┘
                          MongoDB (single source of truth)
```

**Content lifecycle:** `draft → in_review → published → (corrected vN) → retracted`, or `in_review → rejected`.

### Safeguards for accuracy

AI-generated content is the main risk in a current affairs product, so the pipeline is built around checking it:

- **Nothing is published automatically.** Generated articles and questions go to the review queue.
- **Flagged facts.** The model must list every checkable claim it made, such as figures, dates, names and legal provisions. An editor cannot publish until they have ticked each one against the source. The server enforces this; it isn't just a UI rule.
- **Source tracking.** Each article keeps the source URL, publisher, timestamp and the excerpt the model read. It also stores the provider, model, prompt version and raw AI output.
- **Validation.** Every provider's output is checked against one strict schema: exactly 4 distinct options, a valid answer index, known subjects, and so on. Invalid output is retried and never stored.
- **Corrections, not silent edits.** Editing published content requires a correction note. It bumps the version, stores an immutable revision snapshot and shows the note to readers.
- **Retraction.** A retracted article stays reachable with a notice explaining why. Its questions leave every quiz.
- **Past scores stay fixed.** Quiz attempts store the answer key and question version at the time of the attempt. A later answer-key fix is flagged on the result screen but doesn't change the past score.
- **Audit log.** Every editorial and admin action is recorded with who did it and when.

### Article format (revision notes)

New articles (prompt `exams-ca-v7`) follow one structure, each section with one job, so students can revise quickly:

| Section | Field | Content |
|---|---|---|
| In short | `summary` | 2 sentences, at most 45 words |
| What happened | `body` | 80–160 words, from the source |
| Background | `background` | 50–150 words of static context (concept, law, constitutional article, institution); optional |
| Prelims facts | `keyPoints` | 4–7 crisp facts to memorise |
| Mains angle | `mainsAngle.points`, `mainsAngle.question` | significance, issues, way forward, and a practice question (UPSC and State PSC stories only) |
| Why it matters | `upscRelevance` | the exact syllabus topics |

- **Hindi:** the translation (`exams-hi-v4`) covers the new sections with the same checks: paragraph counts, point counts, and every number carried over.
- **Older articles:** they have only `body` and `keyPoints`, and the app shows them in the earlier "Key points / Explainer" layout.
- **Editing:** editors can edit every section in the admin panel.

### Story selection (importance)

Every story gets an **importance rating from 1 to 5** for exam value, from the AI (with a one-line reason) or an editor:
- **5, must-know:** new central laws, constitutional judgments, the Budget, RBI policy, major national schemes, landmark international agreements involving India, flagship reports.
- **4, important:** significant government decisions, official data releases, India-related international news, notable appointments.
- **3, useful background.**
- **1–2, marginal or trivial:** skipped, and hidden from the app if already published.

International news counts only when India is involved, or it concerns a body India belongs to, a major treaty or summit, or a global report. Another country's domestic politics, protests, crime and accidents are skipped.

**With auto-publish on:**
- Stories rated 4–5 go live straight away, up to `DAILY_PUBLISH_CAP` a day and `SUBJECT_DAILY_CAP` per main subject.
- Everything else waits in the review queue, most important first, marked **held** with the reason.
- Editors can change a rating from the article page in the admin panel; it isn't treated as a correction.

**In the app:** Today shows the most important story of the last 36 hours as the Top story, then "Also important today", then the latest feed. The audio briefing and the evening digest also lead with the most important stories. `GET /articles?sort=top&since=36&minImportance=4` serves Top stories.

**Older articles:** articles published before ratings existed are rated by the `score-recent` job (hourly, the last 14 days, until none are left). Those rated 1–2 drop out of lists but stay published, so links, bookmarks and quizzes keep working.

### Story grouping

Several outlets usually report the same event. The pipeline groups them so editors review each story once, and the explainer draws on every report:

1. **When news is collected**, each new item is compared with items from the last 72 hours (`src/modules/pipeline/similarity.js`). It uses word-overlap scoring (TF-IDF cosine) on headline and summary and runs locally, so it costs nothing and works with any AI provider. Close matches share a `storyKey`.
2. **When articles are written**, all queued items in a story are sent to the AI together (up to 4, official sources such as PIB, ministries, RBI and courts first). The prompt tells the model to prefer official sources and to flag any disagreement between outlets as a fact to verify.
3. **Coverage arriving later** is added as an extra source (marked "added later") while the article is still in review. Published, retracted and rejected stories are never changed or brought back by the pipeline.
4. **Already covered.** When an article is written, the five most similar articles from the last 72 hours (by the same word-overlap scoring, low bar) are listed in the prompt. If the AI says it's the same event with no significant new development (`duplicateOf`), no article is made: the sources go to the existing article if it's still in review, otherwise the items are skipped as `duplicate_story` with a link to it. Real new developments (a bill passed after being introduced, a verdict after a hearing) are written as new articles.
5. **Safety net.** If a new article's headline and summary are still very close to a recent one (`DUPLICATE_THRESHOLD`, default 0.4, and at least 3 shared headline words), it isn't auto-published: it waits in review marked "Possible duplicate of …".
6. **Missed duplicates.** The collection-time threshold is deliberately conservative, because blending two different stories is worse than missing a duplicate. Each article in review shows "Possible duplicates" in the admin panel; merging moves sources, flagged facts and questions into the other article, resets fact confirmations, and rejects the duplicate with a link to where it went.

### Hindi

Articles, quizzes and practice are available in Hindi as well as English. English stays the source of truth; Hindi is a reviewed translation of a specific English version.

1. **Translate after approval.** The `translate-content` job (every 2 hours by default, `CRON_TRANSLATE`) picks published articles whose Hindi is missing or older than the English, and translates the article text and its published questions in one AI call. The model sees only the approved English and is told to add nothing, keep every number as digits, use official Hindi names and standard UPSC terms, and keep the options in the same order.
2. **Automatic checks** (`src/modules/pipeline/translatePrompts.js`): every number in each English field, and in each option, must appear in its Hindi counterpart; key point and option counts must match; Hindi fields must actually be in Devanagari. A failing translation is not stored; after 3 failures on the same English version the article is left for an editor.
3. **Hindi review.** Admin panel → **Hindi** tab, or the Hindi panel on any published article: English and Hindi side by side, editable, with any number warnings at the top. **Publish Hindi** makes it visible; **Translate again** discards the version waiting for review.
4. **Corrections.** When the English article or a question is corrected, its version changes and the old Hindi stops being served immediately. Readers get English until the new translation is reviewed.

Readers choose the language in the app (intro, Profile, or the switch on each article and quiz). The API takes `?lang=hi` on content, quiz, practice, bookmark and insights endpoints; responses include `lang` (what was actually served) and, for articles, `hindiAvailable`. Grading is by option position, so scores are the same in either language.

With Gemini's free tier (20 requests a day), each translated article uses one request, on top of article generation. Lower `TRANSLATE_BATCH_SIZE` or move to a paid tier if generation needs the quota.

### Weekly mock test

Every Sunday at 08:00 IST the `weekly-mock` job builds a Prelims-style test from the week's published questions: up to 50 (`MOCK_SIZE`), spread across subjects, and at least 10 or it skips the week.

- **Timing and marking:** 72 seconds per question (the Prelims pace), +2 correct, −⅔ wrong, 0 skipped. One attempt per user; guests must sign in.
- **No peeking:** questions are sent only after `POST /quizzes/:id/start`, which starts a server-side clock. A submission later than the limit plus 2 minutes is saved but not ranked.
- **Results:** marks, correct/wrong/skipped, rank and percentile among on-time takers, and the top 10. Mock attempts count toward the streak but not the daily-quiz leaderboard.

### Reminders

Push notifications go only to users with the app installed, in their language (`lang` on the account, set by the app), and each one is sent at most once (`PushReceipt`):
- **07:00** (with `daily-quiz`): today's quiz is live.
- **20:00** (`daily-reminder`): to active users (last 14 days) who haven't done today's quiz, with their streak ("Don't lose your 6-day streak") when they have one.
- **Sunday** (with `weekly-mock`): the new mock test is live. **Saturday 18:00** (`mock-reminder`): to those who haven't taken it.
- Users can turn off the daily reminder and the mock alerts in the app (Profile → Notifications), stored as `notificationPrefs`.

### Home screen

- **Exam countdown:** "UPSC Prelims 2027 · 147 days to go" for the first upcoming exam the user picked (UPSC if none). Admins set the dates on the admin dashboard under **Exam dates**. None are built in, so it stays hidden until dates are added.
- **Today in 5 facts:** swipeable cards from `/facts/today`, each opening its article. In Hindi, only stories with published Hindi are used; if fewer than three facts remain, English facts are shown with a note.
- **Weekly recap:** on Sundays (India time), a card opens the week's 10 most important stories followed by the weekly mock test.

### Audio briefing

The `briefing-audio` job (hourly, from 6 AM IST) builds each day's briefing once per language:

1. **Script:** the AI writes it like a radio presenter, using the six most important stories of the last 36 hours. An intro previews the headlines; each story says what happened, why it matters for the exam and one fact to remember; the recap repeats three facts and points to the quiz. If the AI output fails the checks (word counts, every story present, Hindi in Devanagari), the plain title-summary-points script is used.
2. **Voice:** with `GEMINI_API_KEY` set, Gemini speech (`BRIEFING_TTS_MODEL`, voices `BRIEFING_VOICE_EN` and `BRIEFING_VOICE_HI`) voices each part. The parts are joined into one MP3 (48 kbps, about 2 MB for five minutes) in `BRIEFING_AUDIO_DIR` (default `data/briefings`), with the start time of each story. Failed audio is retried up to three times; files older than `BRIEFING_KEEP_DAYS` (7) are deleted.

`GET /briefing/today` (Premium) returns the script and, when voiced, `audio` with a signed MP3 link (valid 6 hours) and story start times. The app plays the MP3 with a seek bar, story chapters and speed control. Without audio (no key, not built yet, or the file fails to load), the phone's own text-to-speech reads the script. Hindi includes only articles with published Hindi; before noon the job waits for at least three. Set `BRIEFING_TTS=off` to keep only the improved script.

### Free and Premium

| | Free | Premium (₹49/month or ₹499/year) |
|---|---|---|
| Daily articles and quizzes | Last 30 days | Full archive |
| Weekly leaderboard | ✓ | ✓ |
| Practice by subject | 10 questions a day | Unlimited |
| Saved articles and questions | 20 | Unlimited |
| Weekly mock test | ✓ | ✓ |
| Offline reading | – | ✓ |
| Weak-topic insights | – | ✓ |
| Daily audio briefing | – | ✓ |
| AI tutor | – | When it launches |

- Limits are enforced on the server (`src/modules/billing/entitlements.js`) and set in `.env`. Limited endpoints return `403` with `error.code = "premium_required"` and `details.feature`, and the app shows an upgrade prompt.
- **`PREMIUM_ENABLED=false` (the default) unlocks everything for everyone.** Turn it on once payments work.
- Admins can give complimentary Premium from the admin panel's **Users** tab.

**Payments (Razorpay subscriptions).** People pay on a web checkout page (`/premium`) using UPI, card or net banking:
1. The app asks for a 15-minute sign-in link (`POST /billing/checkout-link`). The token travels in the URL fragment, so it never reaches server logs, and it only works for `/billing` endpoints.
2. The page creates a Razorpay subscription and opens Razorpay Checkout.
3. After payment, `POST /billing/verify` checks Razorpay's signature (HMAC of `payment_id|subscription_id`) and grants access for the paid period.
4. Webhooks (`POST /billing/webhook`, signature-checked, each event handled once) keep access in sync with renewals, cancellations and failed payments. A *halted* subscription (renewals failing) ends access immediately; a *cancelled* one keeps access until the paid period ends.
5. Deleting an account cancels its subscription straight away.

**Store rules.** Apple doesn't allow digital subscriptions sold outside in-app purchase, or links to them, so the iOS app never shows a buy button. Google Play has the same rule unless you're enrolled in its *user choice billing* programme (India), so the Android buy button stays off until you set `PREMIUM_PURCHASE_ANDROID=true`. The web page works for anyone, any time.

**Setting up Razorpay**
1. Put the API keys (test mode first) in `.env`: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`.
2. Run `npm run razorpay:plans` and copy the two plan IDs it prints into `.env`.
3. In the Razorpay dashboard, add a webhook to `https://<your server>/api/v1/billing/webhook` for the `subscription.*` events (`activated`, `charged`, `pending`, `halted`, `cancelled`, `completed`, `paused`, `resumed`), and put its secret in `RAZORPAY_WEBHOOK_SECRET`.
4. Set `PUBLIC_URL` and `PREMIUM_ENABLED=true`.

### Sign-in

- **Email and password.** Accounts get a 6-digit verification code by email on sign-up (shared code system with password reset: hashed, 15 minutes, single use, 5 tries). A verified email is needed before buying Premium, because receipts go there.
- **Google and Apple.** The app sends the provider's ID token; the server checks its signature against Google's or Apple's public keys, plus the issuer and audience (`GOOGLE_CLIENT_IDS`, `APPLE_CLIENT_IDS`). A provider-verified email that matches an existing account is linked to it. Google/Apple-only accounts can set a password later, and confirm account deletion by typing DELETE.

### Reliable background jobs

- The worker runs as a **separate process** from the API, so long AI batches don't slow down requests.
- Each job runs under a **MongoDB lock**, so the same job can't run twice at once, even with several workers. Locks expire on their own, so a crash can't block a job forever.
- **Every job is safe to re-run:** duplicate feed URLs are ignored, items are claimed atomically, items stuck after a crash go back to the queue, and there is one daily quiz per date with one notification.
- Every run is stored in `jobruns` with status, duration, stats and error. Failed runs show in the admin panel.
- Failed items are retried up to `PIPELINE_MAX_ATTEMPTS` times, then marked `failed`. An admin can retry them from the panel.

## Project layout

```
src/
  app.js, server.js          Express app and API entry point
  worker.js                  Scheduled pipeline (separate process)
  config.js                  All configuration, from environment variables
  lib/                       db, logger, errors, validation, helpers
  modules/
    users/                   accounts, JWT auth, roles (user / editor / admin)
    taxonomy/                UPSC GS papers and subjects
    content/                 articles, revisions, public content API
    quiz/                    questions, quizzes, attempts, progress, daily quiz
    bookmarks/               user bookmarks (articles and questions)
    notifications/           device tokens, Expo push
    admin/                   review workflow, corrections, audit log, admin API
    pipeline/                feed ingestion, AI generation, prompts and schema
      ai/                    claude.js, openai.js, gemini.js, mock.js
    jobs/                    job runner, locks, run log, job registry
public/admin/                Admin panel (plain HTML/JS, served at /admin)
scripts/                     create-admin, run a job once
test/                        Integration tests (node:test + real MongoDB)
mobile/                      React Native app (Expo)
```

## Running locally

Requirements: Node.js 20+ and MongoDB 7 (or Docker).

```bash
npm install
cp .env.example .env            # AI_PROVIDER=mock needs no API key
docker compose up -d mongo      # or point MONGODB_URI at your own MongoDB

ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm run seed:admin
npm run seed:demo               # optional: 5 published explainers, a quiz and a test user (no AI calls)

npm run dev                     # API on http://localhost:4000, admin panel at /admin
npm run worker                  # scheduled pipeline (in another terminal)

# Or run single jobs by hand:
npm run job -- ingest-feeds
npm run job -- generate-content
npm run job -- daily-quiz
```

`seed:demo` loads hand-written explainers on settled topics (MPC, GST Council, Fundamental Duties, right to privacy, Ramsar), published through the normal approval rules, plus a topic quiz and a verified test user, `student@example.com`. The password is printed once; set `DEMO_PASSWORD` to choose it. Running it again adds nothing. `npm run seed:demo -- --reset` removes it all, and keeps any quiz that also holds real questions. It refuses to run with `NODE_ENV=production`.

Tests use a real MongoDB, with a separate throwaway database per test file:

```bash
npm test                        # uses mongodb://127.0.0.1:27017 (override with MONGODB_URI_TEST)
```

## Choosing the AI provider

Set `AI_PROVIDER` and the matching API key. All four providers share one interface: `generateJSON({ system, prompt, schema })`. Each requests schema-constrained JSON output, and the result is validated by the same zod schema whichever provider produced it.

| `AI_PROVIDER` | Key | Default model (override with `AI_MODEL`) | Notes |
|---|---|---|---|
| `claude` | `ANTHROPIC_API_KEY` | `claude-opus-5-5` | Adaptive thinking, `AI_EFFORT` (default `high`), server-side refusal fallback enabled |
| `openai` | `OPENAI_API_KEY` | `gpt-5-mini` | Strict JSON schema output |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash` | JSON response schema |
| `mock` | – | – | Offline, deterministic output for development and tests |

Check the OpenAI and Gemini default model names against each provider's current model list before production, and set `AI_MODEL` if needed. To add another provider, add one file in `src/modules/pipeline/ai/` and register it in `index.js`.

The prompt is in `src/modules/pipeline/prompts.js`. Bump `PROMPT_VERSION` whenever you change it; every article records the version it was generated with.

## API reference (v1)

All endpoints are under `/api/v1`. Authenticated endpoints take `Authorization: Bearer <token>`. Errors look like `{ "error": { "code", "message", "details?" } }`. List endpoints take `?page=&limit=` (maximum 50).

**Public and account**

| Method | Path | Description |
|---|---|---|
| GET | `/meta` | `minAppVersion`, `latestAppVersion` for update prompts; `examDates` (upcoming, soonest first) for the home countdown |
| POST | `/auth/register` | `{ email, name, password }` → `{ user, token }` |
| POST | `/auth/login` | `{ email, password }` → `{ user, token }` |
| GET | `/auth/me` | Current user |
| POST | `/auth/google` | `{ idToken }` → `{ user, token }` |
| POST | `/auth/apple` | `{ identityToken, fullName? }` → `{ user, token }` |
| POST | `/auth/email/send` · `/auth/email/verify` | Send a verification code / verify with `{ code }` |
| POST | `/auth/password/forgot` | `{ email }` → always 202; emails a 6-digit code (15 min, single use, 5 tries) |
| POST | `/auth/password/reset` | `{ email, code, password }` → `{ user, token }`; signs out other sessions |
| POST | `/auth/password/change` | `{ currentPassword, newPassword }` → `{ user, token }`; signs out other sessions |
| PATCH | `/auth/me` | `{ name?, showOnLeaderboard?, preferredSubjects?, lang?, notificationPrefs? }` |
| DELETE | `/auth/me` | `{ password }` permanently deletes the account and personal data |
| GET | `/taxonomy` | GS papers and subjects |
| GET | `/facts/today` | "Today in 5 facts": Prelims facts from the most important stories of the last 36 hours (7 days if too few), one per story first; `exams` filter, `?lang=hi` |
| GET | `/articles` | Published articles with `readingMinutes`; filters `subject` or `subjects` (comma-separated), `gsPaper`, `q` (text search), `from`, `to` |
| GET | `/articles/:id/related` | Up to 4 recent articles on the same subjects, most similar first |
| GET | `/articles/:idOrSlug` | Article detail with sources, corrections and any retraction notice |
| GET | `/quizzes` | Published quizzes (`?type=daily`) |
| GET | `/quizzes/today` | Today's daily quiz (IST), without answers; `myAttempt` if signed in |
| GET | `/quizzes/:id` | A quiz, without answers |
| POST | `/quizzes/:id/check` | Guests: grade answers without saving (same result shape, `id: null`); rate-limited per IP |
| GET | `/quizzes/mock/current` | The latest weekly mock (no questions until started) |
| POST | `/quizzes/:id/start` | Start a mock test: starts the timer and returns the questions |
| GET | `/briefing/today` | Premium: today's audio briefing script, plus a signed MP3 link when voiced (`?lang=hi`) |
| GET | `/briefing/audio/:file` | The briefing MP3, by the signed link from `/briefing/today` (range requests supported) |
| POST | `/quizzes/:id/attempts` | `{ answers: [{ questionId, selectedIndex \| null, timeMs? }], durationMs? }` → result with explanations. One attempt per quiz |
| GET | `/attempts/:id` | Your result, with explanations and any corrections made since |
| GET | `/me/attempts` | Your attempt history |
| GET | `/me/progress` | Accuracy overall and per subject (quizzes + practice), practice totals, daily streak (quiz or practice) |
| GET/POST | `/me/bookmarks` | List, or add `{ itemType: article\|question, itemId, note? }` |
| GET | `/me/bookmarks/status` | `?itemType=article&ids=a,b` → `{ bookmarks: { [itemId]: bookmarkId } }` |
| DELETE | `/me/bookmarks/:id` | Remove a bookmark |
| GET | `/leaderboard/weekly` | Daily-quiz correct answers this week (Mon–Sun IST): top 50 as "First L.", plus `me` |
| GET | `/practice/subjects` | Published question count per subject |
| GET | `/practice/questions` | `?subject=&count=10`: random set, favouring questions not yet answered correctly. Works without an account |
| POST | `/practice/answers` | `{ questionId, selectedIndex }` → correct answer and explanation immediately. Guests: not stored, free daily allowance per IP |
| GET | `/me/insights` | Premium: weak subjects, trends, accuracy by GS paper, questions to revisit (last 90 days) |
| GET | `/billing/plans` | Plans, prices, free limits, where purchase is available |
| GET | `/billing/status` | Your premium status, limits and subscription |
| POST | `/billing/checkout-link` | 15-minute signed-in link to the web checkout |
| POST | `/billing/subscriptions` · `/billing/verify` · `/billing/cancel` | Used by the checkout page |
| POST | `/billing/webhook` | Razorpay webhooks (signature-checked) |
| POST | `/me/devices` | Register an Expo push token `{ token, platform, appVersion? }` |
| DELETE | `/me/devices` | Unregister `{ token }` (call on sign-out) |

**Admin** (`/admin/*`, role `editor` or above; routes marked ★ need `admin`)

| Method | Path | Description |
|---|---|---|
| GET | `/admin/dashboard` | Counts by status, last run of each job |
| GET | `/admin/articles` | All articles, `?status=in_review` |
| GET | `/admin/articles/:id` | Full detail with questions, revisions, history and raw AI output |
| GET | `/admin/translations` | `?status=in_review\|failed\|pending`: articles for the Hindi tab |
| PATCH | `/admin/articles/:id/translations/hi` · `/admin/questions/:id/translations/hi` | Edit the Hindi text |
| POST | `/admin/articles/:id/translations/hi/publish` | Publish Hindi waiting for review |
| POST | `/admin/articles/:id/translations/hi/retranslate` | Discard Hindi in review and translate again now |
| GET | `/admin/articles/:id/similar` | Up to 5 recent articles that look like the same event |
| POST | `/admin/articles/:id/merge` | `{ intoId }` merges this article (in review) into another one in review |
| POST | `/admin/articles` | Write an article by hand (goes to review) |
| PATCH | `/admin/articles/:id` | Edit; published articles need `correctionNote` |
| POST | `/admin/articles/:id/approve` | `{ confirmedFacts: [indexes], notes? }` publishes the article and its questions |
| POST | `/admin/articles/:id/reject` | `{ reason }` |
| POST | `/admin/articles/:id/retract` | `{ reason }` |
| POST | `/admin/articles/:id/questions` | Add a question |
| PATCH | `/admin/questions/:id` | Edit; published questions need `correctionNote` |
| POST | `/admin/questions/:id/reject` · `/restore` | Reject or restore a question |
| GET/POST | `/admin/quizzes` | List, or create a topic/custom quiz from published questions |
| POST | `/admin/quizzes/:id/publish` | Publish a draft quiz |
| GET | `/admin/raw-items` | Pipeline queue, `?status=failed` |
| POST | `/admin/raw-items/:id/retry` ★ | Re-queue a failed or skipped item |
| GET | `/admin/jobs/runs` | Job run history |
| POST | `/admin/jobs/:name/run` ★ | Run a job now (`?wait=true` to wait for the result) |
| POST | `/admin/notifications` ★ | Send a push notification to all devices |
| GET/PATCH | `/admin/users[/:id]` ★ | List/search users; change role, disable, or give complimentary Premium (`premiumUntil`) |
| GET | `/admin/audit` | Audit log |

## Deploying to a single Linux VPS

Step-by-step commands for Ubuntu (server hardening, Node, pm2, nginx, HTTPS, updates) are in [docs/DEPLOY.md](docs/DEPLOY.md). In short:

1. **MongoDB.** MongoDB Atlas is the simplest choice: it handles backups and failover. If you self-host, enable auth, bind to `127.0.0.1` and **never expose port 27017**. Set up daily off-site backups (`mongodump --gzip --archive` to object storage) and **test a restore**.
2. **App:** `npm ci --omit=dev`, fill in `.env` (a strong `JWT_SECRET`, an AI key, `SMTP_URL` for password-reset emails), then `npm run seed:admin`.
3. **Processes:** `pm2 start ecosystem.config.js && pm2 save && pm2 startup`. This runs `ca-api` and `ca-worker` separately.
4. **nginx** in front with TLS (Let's Encrypt), proxying to `127.0.0.1:4000`. Published-content endpoints send `Cache-Control: public`, so a CDN or nginx cache can serve most reads.
5. **Monitoring:** an uptime check on `/health`, and an alert when a job run fails (they show in the admin panel's Pipeline tab).

### Scaling later

The plan's next step is "background workers + Redis". Jobs already sit behind `runJob(job)` and a registry, so moving to BullMQ means replacing `src/modules/jobs/runner.js` and `worker.js`. Routes and pipeline code don't change. The API is stateless (JWT), so you can run more API instances behind nginx at any time.

## Not in this release

- **Provider batch APIs.** The pipeline processes items in small concurrent batches. Moving overnight runs to a provider's batch API (about 50% cheaper on Claude and OpenAI) is a possible cost optimisation.
- From the later releases in the plan: AI tutor, audio briefings, leaderboards and study plans. Per-question, per-subject attempt data is already being recorded, so study plans and leaderboards can use history from day one.
