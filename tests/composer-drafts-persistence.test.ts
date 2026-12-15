import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';
import {
  clearComposerDrafts,
  composerDraftKey,
  composerDraftsPersisted,
  getComposerDraft,
  setComposerDraft,
  setComposerDraftScope,
} from '../src/features/chat/composer-drafts.ts';

// Instinct batches 1-4 item 6: per-chat drafts must survive a page
// reload (localStorage), scoped by tenant+user so another user on
// the same browser never sees them, and cleared on logout.

class FakeStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  get length() { return this.map.size; }
}

const storage = new FakeStorage();
(globalThis as Record<string, unknown>).localStorage = storage;

const key = composerDraftKey('conn1', 'dev1', '333@s.whatsapp.net');

describe('composer draft persistence', () => {
  beforeEach(() => {
    storage.map.clear();
    setComposerDraftScope(null);
  });

  it('persists across reload (storage-backed, not only memory)', () => {
    setComposerDraftScope('tenant-a:7');
    setComposerDraft(key, 'hello draft');
    // Simulate reload: scope reset drops memory, storage keeps it.
    setComposerDraftScope(null);
    setComposerDraftScope('tenant-a:7');
    assert.equal(getComposerDraft(key), 'hello draft');
    assert.ok([...storage.map.values()].includes('hello draft'));
  });

  it('another user/tenant scope never sees the draft', () => {
    setComposerDraftScope('tenant-a:7');
    setComposerDraft(key, 'secret');
    setComposerDraftScope('tenant-b:9');
    assert.equal(getComposerDraft(key), '');
  });

  it('clear on logout removes persisted drafts', () => {
    setComposerDraftScope('tenant-a:7');
    setComposerDraft(key, 'bye');
    clearComposerDrafts();
    setComposerDraftScope('tenant-a:7');
    assert.equal(getComposerDraft(key), '');
    assert.equal(storage.length, 0);
  });

  it('empty value (send) deletes the persisted draft', () => {
    setComposerDraftScope('tenant-a:7');
    setComposerDraft(key, 'sent soon');
    setComposerDraft(key, '');
    assert.equal(getComposerDraft(key), '');
    assert.equal(storage.length, 0);
  });

  it('no scope (logged out) stores nothing', () => {
    setComposerDraft(key, 'orphan');
    assert.equal(getComposerDraft(key), '');
    assert.equal(storage.length, 0);
  });

  it('private-mode storage: memory-only draft, persisted probe false', () => {
    const throwing = {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceeded'); },
      removeItem: () => {},
      key: () => null,
      length: 0,
    };
    (globalThis as Record<string, unknown>).localStorage = throwing;
    try {
      setComposerDraftScope('tenant-a:7');
      setComposerDraft(key, 'session only');
      assert.equal(getComposerDraft(key), 'session only');
      assert.equal(composerDraftsPersisted(), false);
    } finally {
      (globalThis as Record<string, unknown>).localStorage = storage;
    }
    assert.equal(composerDraftsPersisted(), true);
  });
});
