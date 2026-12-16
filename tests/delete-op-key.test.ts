import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  getDeleteOpKey,
  releaseDeleteOpKey,
  type KeyStorage,
} from '../src/features/chat/delete-op-key.ts';

function fakeStorage(): KeyStorage & {map: Map<string, string>} {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

describe('chat delete op key (browser key reuse)', () => {
  it('lost response: retry reuses the same key until reply releases it', () => {
    const storage = fakeStorage();
    let minted = 0;
    const mint = () => `op-${++minted}`;
    const first = getDeleteOpKey(storage, 'dev1', '123@s.whatsapp.net', mint);
    // Response lost: no release. Retry must reuse.
    const retry = getDeleteOpKey(storage, 'dev1', '123@s.whatsapp.net', mint);
    assert.equal(retry, first);
    assert.equal(minted, 1);
    // Reply received: release, next delete is a new operation.
    releaseDeleteOpKey(storage, 'dev1', '123@s.whatsapp.net');
    const next = getDeleteOpKey(storage, 'dev1', '123@s.whatsapp.net', mint);
    assert.notEqual(next, first);
    assert.equal(minted, 2);
  });

  it('different chat/device get different keys; storage failure still mints', () => {
    const storage = fakeStorage();
    let minted = 0;
    const mint = () => `op-${++minted}`;
    const a = getDeleteOpKey(storage, 'dev1', '1@s.whatsapp.net', mint);
    const b = getDeleteOpKey(storage, 'dev1', '2@s.whatsapp.net', mint);
    assert.notEqual(a, b);
    const broken: KeyStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    assert.ok(getDeleteOpKey(broken, 'dev1', '1@s.whatsapp.net', mint));
    releaseDeleteOpKey(broken, 'dev1', '1@s.whatsapp.net'); // must not throw
  });
});
