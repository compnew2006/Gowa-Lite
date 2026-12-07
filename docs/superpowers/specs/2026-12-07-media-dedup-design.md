# Media dedup inside Gowa-Lite — short design

Date: 2026-12-07. Status: awaiting owner approval. No code written yet.

## Intent and why

The same WhatsApp media file gets stored once per receipt in
`/opt/gowa-ui/uploads` (a fresh UUID name every time, no matching at
all). A file that circulates between branches/users is stored N times.
Measured 2026-12-07 on the live folder (see
`~/workspace/gowa-lite-disk-cleanup/dedup-scan-2026-12-07.md`):
11,642 files, 9.8G — 1,099 duplicate groups, 2,294 extra copies,
**2.4G wasted (~25%)**, one file stored 19 times. The disk filled up
on 2026-12-06 and took Lite down; pruning frees space by deleting
media, dedup frees it without deleting anything.

Goal: when a file arrives whose fingerprint already exists locally,
reuse the local copy instead of storing another one.

## Goals

- Free the measured ~2.4G from the existing folder without any
  message losing its media.
- Keep the folder deduplicated going forward (new duplicates linked
  within minutes of arrival).
- Zero change to message receipt and zero risk to delivery: the job
  only ever replaces a file with a hardlink to an identical copy.
- Visible in logs (files hashed, duplicates linked, bytes freed).

## Non-goals

- Skipping the download itself (phase 2, needs a patch in gowa-ui's
  receive path — Lite is not in the download path and cannot do it).
- Fuzzy/perceptual matching: exact SHA-256 only. Photos re-sent as
  photos get re-encoded by WhatsApp, so their hash changes and they
  will not match; forwards and documents will.
- The gateway's `statics/` dir (short-lived cache, pruned daily).
- Any change to GOWA or gowa-ui code.

## Anti-goals

- Never delete a file that is the last copy of its content.
- Never break a message's media link (a failed link leaves the file
  untouched).
- Never block Lite startup or request handling; a failed sweep logs
  loudly and retries next round, never crashes boot.

## Constraints

- Lite runs as root on the same VPS; `uploads/` is root-owned, so
  Lite can read/write/link there. No permission change needed.
- The folder path comes from an env var (`MEDIA_DEDUP_DIR`,
  default `/opt/gowa-ui/uploads`). If the dir is missing, the job
  logs and skips — never crashes boot.
- Same filesystem (one dir tree), so `link()` works. If a link ever
  fails, leave the file and log (fail-safe).
- The job must respect the existing prune script: it deletes oldest
  paths first; a hardlinked file's bytes survive while any link
  remains, and `du` counts shared blocks once, so the 10G cap math
  stays correct.

## Approaches

- **Standalone service** (systemd, watches the folder): works, but
  one more service to manage. Rejected — the owner prefers Lite.
- **Hook in gowa-ui's receive path** (check the hash before
  downloading): the only way to save bandwidth too. Deferred to
  phase 2 — needs a gowa-ui build/deploy and careful testing; also
  cannot live in Lite.
- **CHOSEN: periodic job inside Lite's server.** Fits the existing
  pattern: `server.ts` already runs the scheduled DB backup
  (`scripts/backup-db.ts`), and `server/services/chat-daily-reset.ts`
  already runs a periodic `setInterval(safeTick, …)` job.

## Design (what was decided)

- New service in `server/services/media-dedup.ts`, started from
  `server.ts` next to the backup scheduling, following the
  `chat-daily-reset.ts` safe-tick pattern. No value-import cycles
  (enforced by `tests/import-cycles.test.ts`); SQLite only via
  `server/db/connection.ts`.
- Index: a `media_dedup` table in Lite's main SQLite DB (hash →
  canonical path, size, first seen), reached only through
  `server/db/connection.ts` — repo rule: it is the only file that
  value-imports `node:sqlite`. Derived state — if lost, it is
  rebuilt by re-hashing (cheap, ~2 min for the current folder).
- Sweep every 15 minutes (first run 5 minutes after boot), each
  sweep: hash files not yet in the index; if a hash already exists,
  replace the new file with a hardlink to the canonical copy.
- Retroactive first pass on enable: hash everything already there,
  link the duplicates — this is what frees the ~2.4G.
- Skip files modified in the last 60 seconds (a file gowa-ui may
  still be writing); never hash a partial file.
- Before linking, re-check the canonical copy still exists and its
  size matches; if it was pruned, promote the next copy to canonical.
- Log every sweep (hashed / linked / bytes freed).

## Left to the builder

- Exact service naming, the env-var name, the sweep interval and
  first-run delay, log format.
- Tests: hash/link logic in temp dirs; never deletes the last copy;
  missing dir skips cleanly; in-flight files skipped; canonical
  promotion after prune. Full gate per the repo workflow
  (lint → build → test) in an independent worktree; no push, merge or
  deploy without owner approval.
