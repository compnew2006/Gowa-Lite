import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, afterEach, before, beforeEach, describe, it} from 'node:test';

/**
 * Task 1.3 (S6, decision هـ) — private GOWA URLs are blocked BY DEFAULT;
 * only loopback (127.0.0.1/::1) is excepted, plus an explicit
 * GOWA_URL_ALLOWLIST. The metadata/link-local block is permanent and is
 * never overridden by the allowlist.
 *
 * Written RED before the fix. Only node/test modules are imported
 * statically; the server module is imported dynamically in before(),
 * AFTER GOWA_LITE_DB_PATH is set at module top.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gowa-lite-gowa-url-'));
const dbPath = path.join(tmpDir, 'gowa-url.db');
process.env.GOWA_LITE_DB_PATH = dbPath;
delete process.env.GOWA_SETTINGS_SECRET;
delete process.env.GOWA_URL_ALLOWLIST;

function expectBlocked(gowaMod: typeof import('../server/gowa-client.ts'), url: string): void {
  assert.throws(
    () => gowaMod.validateGowaUrl(url),
    (err: unknown) =>
      err instanceof gowaMod.GowaError && err.status === 400 && err.code === 'INVALID_GOWA_URL',
    `Should block ${url}`,
  );
}

describe('gowa-url-validation (S6)', () => {
  let gowaMod: typeof import('../server/gowa-client.ts');
  let prevBlock: string | undefined;
  let prevAllowlist: string | undefined;

  before(async () => {
    gowaMod = await import('../server/gowa-client.ts');
  });

  after(() => {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  });

  function resetEnv(): void {
    if (prevBlock === undefined) delete process.env.BLOCK_PRIVATE_GOWA_URL;
    else process.env.BLOCK_PRIVATE_GOWA_URL = prevBlock;
    if (prevAllowlist === undefined) delete process.env.GOWA_URL_ALLOWLIST;
    else process.env.GOWA_URL_ALLOWLIST = prevAllowlist;
  }

  beforeEach(() => {
    prevBlock = process.env.BLOCK_PRIVATE_GOWA_URL;
    prevAllowlist = process.env.GOWA_URL_ALLOWLIST;
    delete process.env.BLOCK_PRIVATE_GOWA_URL;
    delete process.env.GOWA_URL_ALLOWLIST;
  });

  afterEach(() => {
    resetEnv();
  });

  it('private-rfc1918-rejected-by-default', () => {
    for (const url of [
      'http://192.168.1.5:3000',
      'http://10.0.0.8:3000',
      'http://172.16.0.5:3000',
      'http://localhost:3000',
      'http://gowa.local:3000',
      'http://gowa.internal:3000',
      'http://[fd00::1]:3000',
    ]) {
      expectBlocked(gowaMod, url);
    }
  });

  it('loopback-127-0-0-1-allowed', () => {
    // Decision (هـ): the live gateway runs on 127.0.0.1 — the flip must
    // not cut it off.
    assert.equal(gowaMod.validateGowaUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
    assert.equal(gowaMod.validateGowaUrl('http://[::1]:3000'), 'http://[::1]:3000');
    assert.equal(
      gowaMod.validateGowaUrl('http://127.0.0.1:3000/'),
      'http://127.0.0.1:3000',
    );
  });

  it('allowlisted-lan-allowed-only-if-listed', () => {
    // Review fix 7: the allowlist takes literal IPs ONLY — a hostname
    // entry never admits the name it spells, because DNS could resolve
    // it to a different address later.
    process.env.GOWA_URL_ALLOWLIST = '192.168.1.5';
    assert.equal(
      gowaMod.validateGowaUrl('http://192.168.1.5:3000'),
      'http://192.168.1.5:3000',
    );
    expectBlocked(gowaMod, 'http://192.168.1.6:3000');
    expectBlocked(gowaMod, 'http://10.0.0.8:3000');
    // `.local` is a private suffix the validator blocks on its own;
    // `.lan` is not (no DNS is consulted) — a name is only refused
    // with the literal-IP message when it is spelled in the allowlist.
    expectBlocked(gowaMod, 'http://gowa.local:3000');
  });

  it('allowlist-hostname-entries-are-rejected-with-a-clear-message', () => {
    process.env.GOWA_URL_ALLOWLIST = 'gowa.lan';
    assert.throws(
      () => gowaMod.validateGowaUrl('http://gowa.lan:3000'),
      (err: unknown) =>
        err instanceof gowaMod.GowaError &&
        err.status === 400 &&
        err.code === 'INVALID_GOWA_URL' &&
        /IP حرفية/.test(err.message),
      'a hostname allowlist entry must be refused naming the literal-IP rule',
    );
    // A hostname entry must not admit any other private hostname either.
    process.env.GOWA_URL_ALLOWLIST = '192.168.1.5,gowa.lan';
    assert.throws(
      () => gowaMod.validateGowaUrl('http://gowa.lan:3000'),
      (err: unknown) =>
        err instanceof gowaMod.GowaError && /IP حرفية/.test(err.message),
    );
    // ...while the literal-IP entry in the same list still works.
    assert.equal(
      gowaMod.validateGowaUrl('http://192.168.1.5:3000'),
      'http://192.168.1.5:3000',
    );
  });

  it('allowlist-hostname-entry-blocks-only-itself-public-urls-still-pass', () => {
    // A single bad hostname entry in the allowlist must refuse ONLY
    // that name (with the literal-IP message) — it must not block every
    // hostname URL. Written RED before the fix: the old condition
    // (`allowlist.names.length > 0`) rejected any non-IP hostname once
    // the list held any name at all.
    process.env.GOWA_URL_ALLOWLIST = 'gowa.lan';
    assert.equal(
      gowaMod.validateGowaUrl('https://gowa.example.com:8080'),
      'https://gowa.example.com:8080',
      'an unrelated public hostname must be accepted',
    );
    assert.throws(
      () => gowaMod.validateGowaUrl('http://gowa.lan:3000'),
      (err: unknown) =>
        err instanceof gowaMod.GowaError &&
        err.status === 400 &&
        err.code === 'INVALID_GOWA_URL' &&
        /IP حرفية/.test(err.message),
      'only the listed hostname itself is refused, with the literal-IP message',
    );
  });

  it('metadata-link-local-always-blocked', () => {
    for (const url of [
      'http://169.254.169.254/latest/meta-data',
      'http://0.0.0.0:3000',
      'http://metadata.google.internal',
      'http://100.100.100.200',
      'http://[fe80::1]:8080',
    ]) {
      expectBlocked(gowaMod, url);
    }
    // Even an explicit opt-out or an allowlist entry never lifts the
    // permanent metadata/link-local block.
    process.env.BLOCK_PRIVATE_GOWA_URL = 'false';
    expectBlocked(gowaMod, 'http://169.254.169.254/latest/meta-data');
    process.env.GOWA_URL_ALLOWLIST = '169.254.169.254';
    expectBlocked(gowaMod, 'http://169.254.169.254/latest/meta-data');
  });

  it('explicit-false-still-allows-private', () => {
    process.env.BLOCK_PRIVATE_GOWA_URL = 'false';
    assert.equal(gowaMod.validateGowaUrl('http://10.0.0.8:3000'), 'http://10.0.0.8:3000');
    assert.equal(
      gowaMod.validateGowaUrl('http://192.168.1.5:3000'),
      'http://192.168.1.5:3000',
    );
  });

  it('public-url-allowed-by-default', () => {
    assert.equal(
      gowaMod.validateGowaUrl('https://gowa.example.com:8080'),
      'https://gowa.example.com:8080',
    );
  });
});
