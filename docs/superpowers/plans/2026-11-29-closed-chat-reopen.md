# Plan — closed-chat reopen on already-cached customer message

Spec: `docs/superpowers/specs/2026-11-29-closed-chat-reopen-design.md`.
Base: `fb8cda4`. Branch: `fix/closed-chat-reopen-on-cached-message`.
Worktree: `~/workspace/Gowa-Lite-wt-reopen` (do not touch any other worktree/branch).

## Baseline (measure first, before any edit)

- `cd ~/workspace/Gowa-Lite-wt-reopen && npm ci` (only if `node_modules` is missing — the worktree is fresh, so expect to run it; symlink is NOT allowed, the worktree needs its own install).
- `npm run lint && npm run build && npm test > /tmp/reopen-baseline.log 2>&1` — record the pass/fail counts. Known baseline from main: 544 pass / 2 fail, both in `tests/schedule-account-line.test.ts` (timezone summary). Any other failure is new and must be explained or fixed.

## Read first (do not guess APIs)

- `server/services/chat-lifecycle.ts:772-847` — `handleIncomingCustomerMessageLifecycle` (no-op unless `closed`, timestamp passes the `closed_at` floor guard at :812). It does NOT check the sender — callers must pass only a non-from-me timestamp.
- `server/db/lifecycle-repo.ts:166` — `readChatAssignmentRow`.
- `server/db/messages-repo.ts:591-720` — `syncChatWatermarks` / `listPendingCatchupChats`; `:607` is the existing `MAX(timestamp_ms)` cached query pattern to copy for a customer-only variant (`AND is_from_me = 0` — verify the column name in `CACHED_MESSAGE_COLUMNS` first).
- `server/services/unified-chats-service.ts:660-756` — `runInitialUnreadCatchup`; called from `server/routes/inbox-chats.ts:142`.
- `server/routes/inbox-messages.ts:160-215` — chat-open fetch; `snapshot` already has resolved `is_from_me`; `wsBridge` is in scope (used at `getDeviceOwnJid`); check how other routes broadcast (`wsBridge.broadcast(...)`).
- `server/routes/gowa-webhook.ts` — `resolveWebhookDevice` result ignored when falsy; check the logger pattern used elsewhere in `server/routes/` (grep `console.warn` / `logger`) and copy it.
- `tests/phase5-lifecycle.test.ts` — read the harness first (temp SQLite DB setup, how assignments/messages are seeded, how the suite is run: `npm exec -- tsx --test <file>` per AGENTS.md).

## Tasks (2–5 min each, TDD: RED test first, then minimal GREEN)

### 1. Helper: reopen evaluation from cache
- File: `server/services/chat-lifecycle.ts` (new exported function, e.g. `evaluateCachedCustomerMessageReopen(deviceId, chatJid)`).
- Behavior: read assignment row; return `null` unless status is `closed`. Otherwise get the newest cached non-from-me message timestamp for (deviceId, chatJid) — add ONE query in `server/db/messages-repo.ts` following the `:607` pattern — and call `handleIncomingCustomerMessageLifecycle(deviceId, chatJid, newestCustomerMs)`. Return its payload (or null).
- RED first: test (a) below must fail on the unmodified helper (helper does not exist → test fails to import / returns null).

### 2. Call the helper in the catchup path
- File: `server/services/unified-chats-service.ts`, inside `runInitialUnreadCatchup`, AFTER `syncChatWatermarks(...)` and before the `if (pendingCatchups.length === 0) return;` early return — the whole point is chats whose watermark did NOT advance.
- For each chat in `pagedChats`: call the helper; if it returns a payload, `wsBridge.broadcast(payload)`.
- Bound the cost: the helper short-circuits on ONE indexed assignment read when the chat is not closed. Do NOT add extra upstream `gowaFetch` calls here. Do NOT change the existing `:719/:733` cache-miss logic.

### 3. Evaluate reopen in the chat-open fetch path
- File: `server/routes/inbox-messages.ts`, after `syncAndMergeChatMessages(...)` (only when `offset === 0 && !search && !mediaOnly` — same condition as `setChatMessagePresence` below it).
- From `snapshot` (in-memory, `is_from_me` already resolved): newest timestamp among messages with `is_from_me === false`. If one exists, call `handleIncomingCustomerMessageLifecycle(deviceId, chatJid, newestMs)`; if it returns a payload, `wsBridge.broadcast(payload)`.
- Do NOT evaluate on history/search/media-only fetches. The lifecycle guard already ignores messages older than the close.

### 4. Webhook device-resolution warning
- File: `server/routes/gowa-webhook.ts`, after `const deviceId = await wsBridge.resolveWebhookDevice(...)`: if falsy, log a warning with the event code and whether `upstreamId`/`sessionId` were present (never log the payload or secret). Response stays `res.sendStatus(204)` — do not change status codes or retry behavior.

### 5. Tests (new or extended — prefer extending `tests/phase5-lifecycle.test.ts` if its harness fits, else a new `tests/closed-chat-reopen.test.ts`)
- (a) Closed chat + newest cached customer message newer than `closed_at` → status becomes `pending` + a `reopened_by_customer` event, via the catchup path with the message already cached (`needs_catchup = 0`, watermark already advanced). This is the exact 29 Nov live scenario.
- (b) Closed chat + newest customer message OLDER than `closed_at` → stays `closed`, no event.
- (c) Chat-open fetch path: closed chat with a post-close customer message in the fetched snapshot → reopen evaluated (unit-test the evaluation with a mocked `gowaFetch` if the route harness allows; otherwise test through the same helper + a route-level test if one exists for this route).
- (d) Webhook with unresolvable device → warning logged AND response still 204.
- Also cover: from-me message newer than close does NOT reopen; a `pending`/`open` chat is untouched (no event).

### 6. Verify (evidence before any claim)
- `npm run lint` — clean.
- `npm run build` — clean; record entry-chunk size (budget: ≤120 kB raw / 40 kB gzip).
- `npm exec -- tsx --test tests/phase5-lifecycle.test.ts` (or the new test file) — all pass, including the 4 new tests.
- Full `npm test` — compare against the baseline log: no NEW failures; the same 2 known `schedule-account-line` failures allowed.
- `git status` / `git diff --stat` — only the files listed in the spec's §4 plus tests and these two docs. No other file touched.

## Out of scope (do not do)

- Fixing live-event delivery (`findEventDevice`, WS-bridge reconnect, webhook relay). The warning log is the diagnostic for that.
- Any deploy, merge, or WhatsApp send. Any live retest (staging shares the live gateway — needs the owner's explicit approval and the ماجد test chat only).
- Changing `handleIncomingCustomerMessageLifecycle`, close-rating capture, the closed-reply policy, or any UI.

## Deliverable

Commit on `fix/closed-chat-reopen-on-cached-message` in the worktree with subject `fix(chat): reopen closed chats on cached customer messages`. Report: files changed, test counts (new tests + full suite vs baseline), lint/build results, and the deploy proposal (staging verify → live deploy) for the owner's approval.

## Follow-up (review converge 2026-11-29)

All four findings below were verified against the code before fixing; gap 5 (the index change) was SKIPPED as instructed — no measured need.

- **Gap 1 — catchup reopen unreachable for agents (AC1).** Verified: `inbox-chats.ts:141` gates the catchup on `requestedTab !== 'closed'` and `paginateUnifiedChats` excludes closed chats from the `pending`/`open`/`me` tabs and the non-supervisor `all` list. Fix: `runInitialUnreadCatchup` now also runs a BOUNDED scan — one SQL query in `server/db/lifecycle-repo.ts` (`listClosedChatsWithNewerCachedCustomerMessage`, closed assignments joined with the newest cached non-from-me message, kept only when newer than the `closed_at` floor, LIMIT 50, devices the user can access) — and feeds each candidate through the same rating-aware helper, broadcasting any payload. No extra upstream `gowaFetch`. Decision: the scan lives inside `runInitialUnreadCatchup`, which the route calls only when `offset === 0` and `requestedTab !== 'closed'` — the closed tab deliberately does NOT trigger reopen evaluation (rows would vanish mid-view); a closed chat reopens on the next non-closed-tab inbox load or on chat-open.
- **Gap 2 — rating replies must not reopen (AC5).** Verified: neither new path called `captureChatCloseRating`; a `"5"` reply was the MAX non-from-me timestamp and `handle…` then expired the rating — rating lost, chat wrongly reopened. Fix: shared `evaluateCustomerMessagesReopen` in `chat-lifecycle.ts` used by BOTH new paths (cached helper + chat-open snapshot) — captures ratings oldest-first via `captureChatCloseRating`, excludes a `'recorded'`/`'duplicate'` reply from the reopen timestamp, broadcasts `CHAT_CLOSE_RATING_UPDATED` when a rating is recorded (parity with `chat-sync.ts` and the old catchup path). `getLatestCachedCustomerMessageMs` was replaced by `listCachedCustomerMessagesSince` in `messages-repo.ts` (returns the newest non-from-me rows with id/content/media_type/timestamp/context_metadata/sender name, not just MAX). Deliberate: ratings are captured BEFORE the reopen call, so a rating arriving after an ordinary message is still recorded — the old catchup loop would lose it once the chat reopened mid-loop.
- **Gap 3 — missing negative tests.** Added to `tests/closed-chat-reopen.test.ts`: group JID + status-broadcast JID through the helper and the chat-open route (no reopen); chat-open fetch with `offset=1`, `search=…`, `media_only=true` (no reopen evaluation); `open`-status chat through the catchup helper (untouched, no event).
- **Gap 4 — `server/db.ts:75` barrel re-export outside spec §4.** Fixed: `chat-lifecycle.ts` now imports `listCachedCustomerMessagesSince` directly from `../db/messages-repo.ts`; the `server/db.ts` hunk is dropped. Spec §4's file list updated to include `server/db/lifecycle-repo.ts` (gap-1 scan query) with a one-line note, so spec and diff agree.
