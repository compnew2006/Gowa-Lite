import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, it} from 'node:test';
import {
  DEFAULT_AWAY_MESSAGE,
  DEFAULT_BUSINESS_WINDOWS,
  isWithinBusinessHours,
  nextOpeningTime,
  pickVariantIndex,
  renderAwayMessage,
  sampleDelayMs,
  windowsOverlap,
  type BusinessHourWindow,
} from '../shared/business-hours.ts';
import {businessHoursUpdateSchema, parseSchema} from '../server/validation/schemas.ts';

/**
 * Track E1: business hours + auto-reply (unit tests, in-process temp DB).
 *
 * Pure time/variant logic is tested against fixed wall-clock instants
 * (Saturday 2026-11-28, device offset +180 Riyadh). The service is tested
 * with injected fake timers/send/broadcast so no test waits real minutes.
 */

const OFFSET = 180; // Riyadh, UTC+3
// Saturday 2026-11-28 15:00 Riyadh == 12:00 UTC (the 15:00-16:00 break).
const SAT_BREAK_MS = Date.UTC(2026, 10, 28, 12, 0, 0);
const SAT_1000_MS = Date.UTC(2026, 10, 28, 7, 0, 0); // Sat 10:00 Riyadh
const SAT_1630_MS = Date.UTC(2026, 10, 28, 13, 30, 0); // Sat 16:30 Riyadh
const FRI_1000_MS = Date.UTC(2026, 10, 27, 7, 0, 0); // Fri 10:00 Riyadh
const FRI_1700_MS = Date.UTC(2026, 10, 27, 14, 0, 0); // Fri 17:00 Riyadh

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('isWithinBusinessHours (library default windows)', () => {
  const windows = DEFAULT_BUSINESS_WINDOWS;

  it('is inside both Saturday periods and outside the 15:00-16:00 break', () => {
    assert.equal(isWithinBusinessHours(windows, SAT_1000_MS, OFFSET), true);
    assert.equal(isWithinBusinessHours(windows, SAT_BREAK_MS, OFFSET), false);
    assert.equal(isWithinBusinessHours(windows, SAT_1630_MS, OFFSET), true);
  });

  it('treats the window start as inclusive and the end as exclusive', () => {
    // Sat 08:00 Riyadh == 05:00 UTC; Sat 15:00 == 12:00 UTC.
    assert.equal(
      isWithinBusinessHours(windows, Date.UTC(2026, 10, 28, 5, 0, 0), OFFSET),
      true,
    );
    assert.equal(
      isWithinBusinessHours(windows, Date.UTC(2026, 10, 28, 12, 0, 0), OFFSET),
      false,
    );
  });

  it('covers Friday only in the evening and Saturday night until midnight', () => {
    assert.equal(isWithinBusinessHours(windows, FRI_1000_MS, OFFSET), false);
    assert.equal(isWithinBusinessHours(windows, FRI_1700_MS, OFFSET), true);
    // Sat 23:59 Riyadh == 20:59 UTC.
    assert.equal(
      isWithinBusinessHours(windows, Date.UTC(2026, 10, 28, 20, 59, 0), OFFSET),
      true,
    );
    // Sun 00:30 Riyadh == Sat 21:30 UTC.
    assert.equal(
      isWithinBusinessHours(windows, Date.UTC(2026, 10, 28, 21, 30, 0), OFFSET),
      false,
    );
  });

  it('supports an overnight window spilling into the next day', () => {
    const overnight: BusinessHourWindow[] = [
      {days: [6], start_time: '22:00', end_time: '02:00'},
    ];
    // Sat 23:00 Riyadh, Sun 01:00 Riyadh (prev day Sat), Sun 03:00, Sat 21:00.
    assert.equal(
      isWithinBusinessHours(overnight, Date.UTC(2026, 10, 28, 20, 0, 0), OFFSET),
      true,
    );
    assert.equal(
      isWithinBusinessHours(overnight, Date.UTC(2026, 10, 28, 22, 0, 0), OFFSET),
      true,
    );
    assert.equal(
      isWithinBusinessHours(overnight, Date.UTC(2026, 10, 29, 0, 0, 0), OFFSET),
      false,
    );
    assert.equal(
      isWithinBusinessHours(overnight, Date.UTC(2026, 10, 28, 18, 0, 0), OFFSET),
      false,
    );
  });

  it('treats a broken window, an empty list, and bad days as inside (fail-silent)', () => {
    assert.equal(
      isWithinBusinessHours([{days: [6], start_time: 'xx', end_time: '10:00'}], SAT_BREAK_MS, OFFSET),
      true,
    );
    assert.equal(
      isWithinBusinessHours([{days: [6], start_time: '08:00', end_time: '08:00'}], SAT_BREAK_MS, OFFSET),
      true,
    );
    assert.equal(
      isWithinBusinessHours([{days: [7], start_time: '08:00', end_time: '10:00'}], SAT_BREAK_MS, OFFSET),
      true,
    );
    assert.equal(isWithinBusinessHours([], SAT_BREAK_MS, OFFSET), true);
    assert.equal(
      isWithinBusinessHours(
        [
          {days: [6], start_time: '08:00', end_time: '15:00'},
          {days: [6], start_time: 'bad', end_time: '24:00'},
        ],
        SAT_BREAK_MS,
        OFFSET,
      ),
      true,
    );
  });
});

describe('nextOpeningTime', () => {
  it('returns the same-day opening after the midday break', () => {
    const opening = nextOpeningTime(DEFAULT_BUSINESS_WINDOWS, SAT_BREAK_MS, OFFSET);
    assert.ok(opening);
    assert.equal(opening.atMs, Date.UTC(2026, 10, 28, 13, 0, 0)); // Sat 16:00 Riyadh
    assert.equal(opening.label, '4:00 م');
  });

  it('returns the morning opening before the day starts', () => {
    const opening = nextOpeningTime(
      DEFAULT_BUSINESS_WINDOWS,
      Date.UTC(2026, 10, 28, 4, 0, 0), // Sat 07:00 Riyadh
      OFFSET,
    );
    assert.ok(opening);
    assert.equal(opening.atMs, Date.UTC(2026, 10, 28, 5, 0, 0)); // Sat 08:00 Riyadh
    assert.equal(opening.label, '8:00 ص');
  });

  it('skips Friday morning (no Friday morning window) and lands Saturday morning, same day', () => {
    const opening = nextOpeningTime(
      DEFAULT_BUSINESS_WINDOWS,
      Date.UTC(2026, 10, 27, 21, 30, 0), // Sat 00:30 Riyadh
      OFFSET,
    );
    assert.ok(opening);
    assert.equal(opening.atMs, Date.UTC(2026, 10, 28, 5, 0, 0)); // Sat 08:00 Riyadh
    assert.equal(opening.label, '8:00 ص');
  });

  it('returns the next weekday name when the opening is days away', () => {
    const fridayOnly: BusinessHourWindow[] = [
      {days: [5], start_time: '16:00', end_time: '24:00'},
    ];
    const opening = nextOpeningTime(
      fridayOnly,
      Date.UTC(2026, 10, 28, 21, 30, 0), // Sat 00:30 Riyadh
      OFFSET,
    );
    assert.ok(opening);
    assert.equal(opening.atMs, Date.UTC(2026, 11, 4, 13, 0, 0)); // Fri 16:00 Riyadh
    assert.equal(opening.label, 'الجمعة 4:00 م');
  });

  it('returns null for broken or empty windows', () => {
    assert.equal(nextOpeningTime([], SAT_BREAK_MS, OFFSET), null);
    assert.equal(
      nextOpeningTime([{days: [6], start_time: 'bad', end_time: '10:00'}], SAT_BREAK_MS, OFFSET),
      null,
    );
  });
});

describe('windowsOverlap', () => {
  it('detects same-day overlap and allows adjacent windows', () => {
    const a: BusinessHourWindow = {days: [6], start_time: '08:00', end_time: '12:00'};
    const b: BusinessHourWindow = {days: [6], start_time: '11:00', end_time: '13:00'};
    const c: BusinessHourWindow = {days: [6], start_time: '12:00', end_time: '13:00'};
    assert.equal(windowsOverlap(a, b), true);
    assert.equal(windowsOverlap(a, c), false);
  });

  it('detects an overnight spill into the next day', () => {
    const overnight: BusinessHourWindow = {days: [6], start_time: '22:00', end_time: '02:00'};
    const sundayEarly: BusinessHourWindow = {days: [0], start_time: '01:00', end_time: '03:00'};
    const sundayLater: BusinessHourWindow = {days: [0], start_time: '03:00', end_time: '04:00'};
    assert.equal(windowsOverlap(overnight, sundayEarly), true);
    assert.equal(windowsOverlap(overnight, sundayLater), false);
  });

  it('ignores different days and invalid windows', () => {
    const a: BusinessHourWindow = {days: [6], start_time: '08:00', end_time: '12:00'};
    const b: BusinessHourWindow = {days: [0], start_time: '08:00', end_time: '12:00'};
    assert.equal(windowsOverlap(a, b), false);
    const broken: BusinessHourWindow = {days: [6], start_time: 'bad', end_time: '12:00'};
    assert.equal(windowsOverlap(a, broken), false);
  });
});

describe('pickVariantIndex / sampleDelayMs / renderAwayMessage', () => {
  it('never repeats the last variant and covers every other variant', () => {
    const seen = new Set<number>();
    const random = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
      const picked = pickVariantIndex(3, 1, random);
      assert.ok(picked !== 1, `picked the last variant ${picked}`);
      seen.add(picked);
    }
    assert.deepEqual([...seen].sort(), [0, 2]);
  });

  it('picks every variant when there is no previous one, and a single variant always', () => {
    const seen = new Set<number>();
    const random = mulberry32(7);
    for (let i = 0; i < 500; i++) seen.add(pickVariantIndex(3, -1, random));
    assert.deepEqual([...seen].sort(), [0, 1, 2]);
    for (let i = 0; i < 20; i++) assert.equal(pickVariantIndex(1, 0, random), 0);
  });

  it('samples delays uniformly inside [min, max] and exactly at min == max', () => {
    const random = mulberry32(99);
    for (let i = 0; i < 1000; i++) {
      const ms = sampleDelayMs(2, 5, random);
      assert.ok(ms >= 2 * 60_000 && ms <= 5 * 60_000, `delay ${ms} out of bounds`);
    }
    assert.equal(sampleDelayMs(3, 3, random), 3 * 60_000);
  });

  it('renders every {open_time} placeholder and leaves other text alone', () => {
    assert.equal(
      renderAwayMessage('نفتح {open_time} وهنرد {open_time}.', '4:00 م'),
      'نفتح 4:00 م وهنرد 4:00 م.',
    );
    assert.equal(renderAwayMessage('لا يوجد متغير هنا.', '4:00 م'), 'لا يوجد متغير هنا.');
  });
});

describe('businessHoursUpdateSchema', () => {
  const valid = {
    enabled: true,
    utc_offset_min: 180,
    away_messages: [DEFAULT_AWAY_MESSAGE],
    min_delay_min: 2,
    max_delay_min: 5,
    windows: [
      {days: [6, 0, 1, 2, 3, 4], start_time: '08:00', end_time: '15:00'},
      {days: [6, 0, 1, 2, 3, 4], start_time: '16:00', end_time: '24:00'},
      {days: [5], start_time: '16:00', end_time: '24:00'},
    ],
  };

  it('accepts the library default shape and a 24:00 end', () => {
    const parsed = parseSchema(businessHoursUpdateSchema, valid);
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.windows.length, 3);
  });

  it('rejects overlapping windows on the same day (including overnight spill)', () => {
    assert.throws(
      () =>
        parseSchema(businessHoursUpdateSchema, {
          ...valid,
          windows: [
            {days: [6], start_time: '08:00', end_time: '12:00'},
            {days: [6], start_time: '11:00', end_time: '13:00'},
          ],
        }),
      /متعارض/,
    );
    assert.throws(
      () =>
        parseSchema(businessHoursUpdateSchema, {
          ...valid,
          windows: [
            {days: [6], start_time: '22:00', end_time: '02:00'},
            {days: [0], start_time: '01:00', end_time: '03:00'},
          ],
        }),
      /متعارض/,
    );
  });

  it('rejects bad times, equal start/end, and a 24:00 start', () => {
    for (const windows of [
      [{days: [6], start_time: '25:00', end_time: '26:00'}],
      [{days: [6], start_time: '08:00', end_time: '08:00'}],
      [{days: [6], start_time: '24:00', end_time: '24:00'}],
      [{days: [6], start_time: '8:00', end_time: '10:00'}],
    ]) {
      assert.throws(() => parseSchema(businessHoursUpdateSchema, {...valid, windows}));
    }
  });

  it('rejects bad days, bad delays, bad variants, and a bad offset', () => {
    assert.throws(() =>
      parseSchema(businessHoursUpdateSchema, {
        ...valid,
        windows: [{days: [7], start_time: '08:00', end_time: '10:00'}],
      }),
    );
    assert.throws(() =>
      parseSchema(businessHoursUpdateSchema, {
        ...valid,
        windows: [{days: [], start_time: '08:00', end_time: '10:00'}],
      }),
    );
    assert.throws(() =>
      parseSchema(businessHoursUpdateSchema, {
        ...valid,
        windows: [{days: [1, 1], start_time: '08:00', end_time: '10:00'}],
      }),
    );
    assert.throws(() => parseSchema(businessHoursUpdateSchema, {...valid, min_delay_min: 5, max_delay_min: 2}));
    assert.throws(() => parseSchema(businessHoursUpdateSchema, {...valid, min_delay_min: -1}));
    assert.throws(() => parseSchema(businessHoursUpdateSchema, {...valid, max_delay_min: 61}));
    assert.throws(() => parseSchema(businessHoursUpdateSchema, {...valid, away_messages: []}));
    assert.throws(() =>
      parseSchema(businessHoursUpdateSchema, {...valid, away_messages: ['a', 'b', 'c', 'd', 'e']}),
    );
    assert.throws(() => parseSchema(businessHoursUpdateSchema, {...valid, away_messages: ['   ']}));
    assert.throws(() => parseSchema(businessHoursUpdateSchema, {...valid, utc_offset_min: 841}));
  });
});

describe('business hours repository + service (temp DB, fake timers)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-business-hours-'));
  const dbPath = path.join(tmpDir, 'unit.db');
  const deviceId = 'bh-line';
  const otherDeviceId = 'bh-other-line';
  const customerJid = '966500000001@s.whatsapp.net';
  const customer2Jid = '966500000002@s.whatsapp.net';
  // Fresh JIDs per service test: the 12h cooldown log would otherwise leak
  // between tests that share a customer.
  const jidA = '966500000101@s.whatsapp.net';
  const jidB = '966500000102@s.whatsapp.net';
  const jidC = '966500000103@s.whatsapp.net';
  const jidD = '966500000104@s.whatsapp.net';
  const jidE = '966500000105@s.whatsapp.net';
  const jidF = '966500000106@s.whatsapp.net';
  const jidG = '966500000107@s.whatsapp.net';
  const jidH = '966500000108@s.whatsapp.net';
  const groupJid = '120363999000111222@g.us';
  const internalJid = '966500000099@s.whatsapp.net';

  let dbMod: typeof import('../server/db.ts');
  let service: typeof import('../server/services/business-hours-service.ts');
  let connId: string;

  // Fake timers: capture scheduled callbacks instead of waiting real minutes.
  interface CapturedTimer {
    id: number;
    fn: () => void;
    ms: number;
    cleared: boolean;
  }
  let timers: CapturedTimer[];
  let timerSeq: number;
  let nowMs: number;
  let sends: Array<{deviceId: string; jid: string; text: string}>;
  let broadcasts: Array<unknown>;

  function makeDeps(randomSeed = 1234) {
    const random = mulberry32(randomSeed);
    return {
      now: () => nowMs,
      random,
      sendMessage: async (d: string, j: string, text: string) => {
        sends.push({deviceId: d, jid: j, text});
        return {message_id: `away-msg-${sends.length}`};
      },
      broadcast: (event: unknown) => {
        broadcasts.push(event);
      },
      setTimeoutFn: (fn: () => void, ms: number) => {
        const id = ++timerSeq;
        timers.push({id, fn, ms, cleared: false});
        return id;
      },
      clearTimeoutFn: (handle: unknown) => {
        const found = timers.find((t) => t.id === handle);
        if (found) found.cleared = true;
      },
    };
  }

  function liveTimers(): CapturedTimer[] {
    return timers.filter((t) => !t.cleared);
  }

  before(async () => {
    process.env.GOWA_LITE_DB_PATH = dbPath;
    dbMod = await import('../server/db.ts');
    dbMod.bootstrapSchema();
    service = await import('../server/services/business-hours-service.ts');
    // Review fix (phase 3, item 2): settings, pendings and cached
    // messages run on a real connection with FK enforcement ON, as in
    // production — the old whole-file PRAGMA foreign_keys=OFF hid
    // ''-scoped writes.
    connId = dbMod.createGowaConnection({name: 'Business Hours GW', url: 'http://127.0.0.1:9/business-hours'}).id;
  });

  after(() => {
    service.shutdownBusinessHoursTimers();
    dbMod?.closeDatabaseSafely();
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  it('returns library defaults for a new device and round-trips an upsert', () => {
    const fresh = dbMod.getBusinessHoursSettings('brand-new-device', connId);
    assert.equal(fresh.enabled, false);
    assert.equal(fresh.utc_offset_min, 180);
    assert.equal(fresh.min_delay_min, 2);
    assert.equal(fresh.max_delay_min, 5);
    assert.deepEqual(fresh.away_messages, [DEFAULT_AWAY_MESSAGE]);
    assert.deepEqual(
      fresh.windows.map((w) => [w.days, w.start_time, w.end_time]),
      DEFAULT_BUSINESS_WINDOWS.map((w) => [w.days, w.start_time, w.end_time]),
    );

    const saved = dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: 180,
      away_messages: ['صيغة أولى {open_time}', 'صيغة ثانية {open_time}'],
      min_delay_min: 2,
      max_delay_min: 5,
      windows: [{days: [0], start_time: '08:00', end_time: '09:00'}],
    }, connId);
    assert.equal(saved.enabled, true);
    assert.equal(saved.windows.length, 1);
    assert.equal(typeof saved.windows[0].id, 'number');
    assert.deepEqual(saved.windows[0].days, [0]);
    const reloaded = dbMod.getBusinessHoursSettings(deviceId, connId);
    assert.deepEqual(reloaded, saved);
  });

  it('reserves the 12h cooldown at schedule time and allows one pending per customer', () => {
    const t0 = SAT_BREAK_MS;
    const first = dbMod.claimPendingAwayReply(deviceId, customerJid, t0 + 120_000, t0, connId);
    assert.ok(first);
    assert.equal(first.device_id, deviceId);
    assert.equal(first.jid, customerJid);
    // Second claim for the same customer is refused while one is pending.
    assert.equal(dbMod.claimPendingAwayReply(deviceId, customerJid, t0 + 130_000, t0, connId), null);
    // Another customer is independent.
    assert.ok(dbMod.claimPendingAwayReply(deviceId, customer2Jid, t0 + 120_000, t0, connId));
    // After the pending is deleted, the cooldown (reserved at t0) still blocks a re-claim.
    assert.ok(dbMod.deletePendingAwayReply(first.id));
    assert.equal(dbMod.claimPendingAwayReply(deviceId, customerJid, t0 + 140_000, t0 + 60_000, connId), null);
    // 12h after the reservation the customer can be scheduled again.
    const after12h = dbMod.claimPendingAwayReply(
      deviceId,
      customerJid,
      t0 + 12 * 60 * 60_000 + 120_000,
      t0 + 12 * 60 * 60_000 + 1,
      connId);
    assert.ok(after12h);
    assert.ok(dbMod.deletePendingAwayReply(after12h.id));
    const secondPending = dbMod.listPendingAwayReplies().find((p) => p.jid === customer2Jid);
    assert.ok(secondPending);
    assert.ok(dbMod.deletePendingAwayReply(secondPending.id));
  });

  it('detects an agent reply after the pending was created', () => {
    const since = SAT_BREAK_MS;
    assert.equal(dbMod.hasAgentRepliedSince(deviceId, customerJid, since, connId), false);
    dbMod.upsertCachedMessages(deviceId, customerJid, [
      {
        id: 'agent-msg-1',
        chat_jid: customerJid,
        sender_jid: 'me',
        content: 'أهلًا، كيف أقدر أساعدك؟',
        timestamp: new Date(since + 30_000).toISOString(),
        is_from_me: true,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      },
    ], {connectionId: connId});
    assert.equal(dbMod.hasAgentRepliedSince(deviceId, customerJid, since, connId), true);
    // An inbound message from the customer does not count as an agent reply.
    assert.equal(dbMod.hasAgentRepliedSince(deviceId, customer2Jid, since, connId), false);
  });

  it('schedules exactly one delayed reply per customer, inside the delay bounds', async () => {
    timers = [];
    timerSeq = 0;
    nowMs = SAT_BREAK_MS;
    sends = [];
    broadcasts = [];
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 2,
      max_delay_min: 5,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    const deps = makeDeps(555);
    const pending = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidA, senderJid: jidA, connectionId: connId},
      deps,
    );
    assert.ok(pending);
    assert.equal(liveTimers().length, 1);
    const armed = liveTimers()[0];
    assert.ok(armed.ms >= 2 * 60_000 && armed.ms <= 5 * 60_000, `armed ${armed.ms}ms`);
    assert.equal(pending.scheduled_at, nowMs + armed.ms);
    // A second inbound message while one is pending schedules nothing.
    const again = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidA, senderJid: jidA, connectionId: connId},
      deps,
    );
    assert.equal(again, null);
    assert.equal(liveTimers().length, 1);
    // Another customer gets their own pending.
    const other = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidB, senderJid: jidB, connectionId: connId},
      deps,
    );
    assert.ok(other);
    assert.equal(liveTimers().length, 2);
    // Clean up: cancel both so later tests start fresh.
    assert.ok(dbMod.deletePendingAwayReply(pending.id));
    assert.ok(dbMod.deletePendingAwayReply(other.id));
    service.shutdownBusinessHoursTimers();
    timers = [];
  });

  it('sends nothing in-hours, when disabled, for groups, internal numbers, or own messages', async () => {
    timers = [];
    timerSeq = 0;
    nowMs = SAT_1000_MS; // inside the morning window
    sends = [];
    broadcasts = [];
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 2,
      max_delay_min: 5,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    const deps = makeDeps(1);
    assert.equal(
      await service.maybeScheduleAwayReply({deviceId, chatJid: jidC, senderJid: jidC, connectionId: connId}, deps),
      null,
    );
    // Disabled device: outside hours but no schedule.
    nowMs = SAT_BREAK_MS;
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: false,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 2,
      max_delay_min: 5,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    assert.equal(
      await service.maybeScheduleAwayReply({deviceId, chatJid: jidC, senderJid: jidC, connectionId: connId}, deps),
      null,
    );
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 2,
      max_delay_min: 5,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    // Group chat.
    assert.equal(
      await service.maybeScheduleAwayReply({deviceId, chatJid: groupJid, senderJid: jidC, connectionId: connId}, deps),
      null,
    );
    // Internal number (another library account).
    assert.equal(
      await service.maybeScheduleAwayReply(
        {deviceId, chatJid: internalJid, senderJid: internalJid, internalJids: new Set([internalJid]), connectionId: connId},
        deps,
      ),
      null,
    );
    // Own message (gateway flag) and sender 'me'.
    assert.equal(
      await service.maybeScheduleAwayReply(
        {deviceId, chatJid: jidC, senderJid: jidC, gatewayIsFromMe: true, connectionId: connId},
        deps,
      ),
      null,
    );
    assert.equal(
      await service.maybeScheduleAwayReply({deviceId, chatJid: jidC, senderJid: 'me', connectionId: connId}, deps),
      null,
    );
    // Blocked chat.
    dbMod.setChatBlockedState(deviceId, jidC, true, undefined, connId);
    assert.equal(
      await service.maybeScheduleAwayReply({deviceId, chatJid: jidC, senderJid: jidC, connectionId: connId}, deps),
      null,
    );
    dbMod.setChatBlockedState(deviceId, jidC, false, undefined, connId);
    assert.equal(liveTimers().length, 0);
    assert.equal(sends.length, 0);
  });

  it('fires with the fresh next-opening time, rotates variants without immediate repeat, and caches before broadcast', async () => {
    timers = [];
    timerSeq = 0;
    nowMs = SAT_BREAK_MS; // break: next opening Sat 16:00 -> '4:00 م'
    sends = [];
    broadcasts = [];
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: ['صيغة أولى {open_time}', 'صيغة ثانية {open_time}'],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    // Pretend variant 0 was the last one sent to this customer.
    dbMod.updateAwayReplyLog(deviceId, jidD, {lastVariantIdx: 0}, connId);
    const deps = makeDeps(77);
    const pending = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidD, senderJid: jidD, connectionId: connId},
      deps,
    );
    assert.ok(pending);
    assert.equal(liveTimers().length, 1);
    const outcome = await service.firePendingAwayReply(pending.id, deps);
    assert.equal(outcome, 'sent');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].jid, jidD);
    // Variant 0 was last: the rotation must pick variant 1.
    assert.equal(sends[0].text, 'صيغة ثانية 4:00 م');
    // Persisted as an outgoing message before any broadcast.
    const cached = dbMod.getCachedMessage(deviceId, jidD, 'away-msg-1', connId);
    assert.ok(cached);
    assert.equal(cached.is_from_me, true);
    assert.equal(cached.content, 'صيغة ثانية 4:00 م');
    assert.equal(broadcasts.length, 1);
    const event = broadcasts[0] as {code: string; device_id: string; result: {is_from_me: boolean}};
    assert.equal(event.code, 'MESSAGE');
    assert.equal(event.device_id, deviceId);
    assert.equal(event.result.is_from_me, true);
    // Log now records variant 1; the pending row is gone.
    const log = dbMod.getAwayReplyLog(deviceId, jidD, connId);
    assert.ok(log);
    assert.equal(log.last_variant_idx, 1);
    assert.equal(dbMod.getPendingAwayReply(pending.id), undefined);
    // Cooldown: a new inbound within 12h schedules nothing.
    const again = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidD, senderJid: jidD, connectionId: connId},
      deps,
    );
    assert.equal(again, null);
  });

  it('cancels the pending reply when an agent replied in the chat since scheduling', async () => {
    timers = [];
    timerSeq = 0;
    nowMs = SAT_BREAK_MS;
    sends = [];
    broadcasts = [];
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    const deps = makeDeps(9);
    const pending = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidE, senderJid: jidE, connectionId: connId},
      deps,
    );
    assert.ok(pending);
    dbMod.upsertCachedMessages(deviceId, jidE, [
      {
        id: 'agent-msg-2',
        chat_jid: jidE,
        sender_jid: 'me',
        content: 'رد الوكيل بنفسه.',
        timestamp: new Date(nowMs + 10_000).toISOString(),
        is_from_me: true,
        media_type: '',
        filename: '',
        url: '',
        file_length: 0,
      },
    ], {connectionId: connId});
    assert.equal(await service.firePendingAwayReply(pending.id, deps), 'cancelled');
    assert.equal(sends.length, 0);
    assert.equal(dbMod.getPendingAwayReply(pending.id), undefined);
  });

  it('cancels when the opening has passed by fire time, and when the device is disabled by then', async () => {
    timers = [];
    timerSeq = 0;
    nowMs = SAT_BREAK_MS;
    sends = [];
    broadcasts = [];
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    const deps = makeDeps(3);
    const pending = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidF, senderJid: jidF, connectionId: connId},
      deps,
    );
    assert.ok(pending);
    // The 16:00 opening has passed: we are inside hours now.
    nowMs = SAT_1630_MS;
    assert.equal(await service.firePendingAwayReply(pending.id, deps), 'cancelled');
    assert.equal(sends.length, 0);

    nowMs = SAT_BREAK_MS;
    const pending2 = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidG, senderJid: jidG, connectionId: connId},
      deps,
    );
    assert.ok(pending2);
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: false,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    assert.equal(await service.firePendingAwayReply(pending2.id, deps), 'cancelled');
    assert.equal(sends.length, 0);
  });

  it('drops the pending without retry when the gateway send fails', async () => {
    timers = [];
    timerSeq = 0;
    nowMs = SAT_BREAK_MS;
    sends = [];
    broadcasts = [];
    dbMod.upsertBusinessHoursSettings(deviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    const failingDeps = {
      ...makeDeps(4),
      sendMessage: async () => {
        throw new Error('gateway down');
      },
    };
    const pending = await service.maybeScheduleAwayReply(
      {deviceId, chatJid: jidH, senderJid: jidH, connectionId: connId},
      failingDeps,
    );
    assert.ok(pending);
    assert.equal(await service.firePendingAwayReply(pending.id, failingDeps), 'failed');
    assert.equal(sends.length, 0);
    assert.equal(dbMod.getPendingAwayReply(pending.id), undefined);
    assert.equal(liveTimers().length, 0);
  });

  it('re-arms pending rows on start: overdue ones fire immediately, future ones keep their time', async () => {
    timers = [];
    timerSeq = 0;
    nowMs = SAT_BREAK_MS;
    sends = [];
    broadcasts = [];
    dbMod.upsertBusinessHoursSettings(otherDeviceId, {
      enabled: true,
      utc_offset_min: OFFSET,
      away_messages: [DEFAULT_AWAY_MESSAGE],
      min_delay_min: 0,
      max_delay_min: 0,
      windows: DEFAULT_BUSINESS_WINDOWS,
    }, connId);
    const overdue = dbMod.claimPendingAwayReply(otherDeviceId, customerJid, nowMs - 60_000, nowMs - 120_000, connId);
    const future = dbMod.claimPendingAwayReply(otherDeviceId, customer2Jid, nowMs + 300_000, nowMs, connId);
    assert.ok(overdue);
    assert.ok(future);
    const deps = makeDeps(11);
    const armed = service.rearmPendingAwayReplies(deps);
    assert.equal(armed, 2);
    const byId = new Map(liveTimers().map((t) => [t.ms, t]));
    assert.ok(byId.has(0), 'overdue pending must be armed for immediate fire');
    assert.ok(byId.has(300_000), 'future pending must keep its remaining delay');
    // Firing the overdue timer sends its reply.
    const overdueTimer = liveTimers().find((t) => t.ms === 0);
    assert.ok(overdueTimer);
    await overdueTimer.fn();
    assert.equal(sends.length, 1);
    assert.equal(sends[0].jid, customerJid);
    // The future timer is still armed; stop the processor and it clears.
    const stop = service.startBusinessHoursProcessor(deps);
    stop();
    service.shutdownBusinessHoursTimers();
    assert.equal(liveTimers().length, 0);
    assert.ok(dbMod.deletePendingAwayReply(future.id));
  });
});
