// Composer drafts: one per connection+device+chat, persisted in
// localStorage so a page reload keeps them (Instinct batches 1-4
// item 6; previously session-only). Entries are scoped by
// tenant+user (`setComposerDraftScope`, driven by the auth store):
// another user or tenant on the same browser never reads them, and
// logout clears the scope's drafts entirely. With no scope (logged
// out / boot before auth status) nothing is stored or read. Empty
// text deletes the entry so a sent/cleared draft never resurrects.
// Storage failures (private mode, quota) degrade to memory-only.
const PREFIX = 'wasla-draft:v1:';
const drafts = new Map<string, string>();
let scope: string | null = null;

function storageKey(key: string): string {
  return `${PREFIX}${scope}:${key}`;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

// setComposerDraftScope binds drafts to the signed-in user
// (`<tenant_id>:<user_id>`; null on logout/boot). Switching scope
// drops the in-memory copy so the previous user's drafts cannot
// surface; persisted entries stay keyed under their own scope until
// that scope logs out (clearComposerDrafts) — they are never read
// under a different scope.
export function setComposerDraftScope(next: string | null): void {
  if (next === scope) return;
  scope = next;
  drafts.clear();
}

// clearComposerDrafts removes every persisted draft of the current
// scope (logout / tenant switch) and unbinds the scope.
export function clearComposerDrafts(): void {
  const store = storage();
  if (store && scope) {
    const prefix = `${PREFIX}${scope}:`;
    try {
      const doomed: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k?.startsWith(prefix)) doomed.push(k);
      }
      for (const k of doomed) store.removeItem(k);
    } catch {
      // best effort; scope unbind below still hides them
    }
  }
  drafts.clear();
  scope = null;
}

export function composerDraftKey(
  connectionId: string | undefined,
  deviceId: string,
  jid: string,
): string {
  return `${connectionId ?? ''}|${deviceId}|${jid}`;
}

export function getComposerDraft(key: string): string {
  if (!scope) return '';
  const hit = drafts.get(key);
  if (hit !== undefined) return hit;
  try {
    const value = storage()?.getItem(storageKey(key)) ?? '';
    if (value) drafts.set(key, value);
    return value;
  } catch {
    return '';
  }
}

export function setComposerDraft(key: string, value: string): void {
  if (!scope) return;
  if (value) drafts.set(key, value);
  else drafts.delete(key);
  try {
    const store = storage();
    if (!store) return;
    if (value) store.setItem(storageKey(key), value);
    else store.removeItem(storageKey(key));
  } catch {
    // quota/private mode: memory copy above still applies
  }
}

// composerDraftsPersisted reports whether drafts survive a reload
// in this browser (private mode / quota / storage disabled =>
// memory-only). Probe writes+removes a throwaway key; a failed
// setItem (private mode) or read-back mismatch means not persisted.
export function composerDraftsPersisted(): boolean {
  const store = storage();
  if (!store) return false;
  const probe = `${PREFIX}probe`;
  try {
    store.setItem(probe, '1');
    const ok = store.getItem(probe) === '1';
    store.removeItem(probe);
    return ok;
  } catch {
    return false;
  }
}
