// F-20: composer drafts survive switching chats. One draft per
// connection+device+chat, kept for the session (not persisted — a
// reload starts clean, same as before). Empty text deletes the entry
// so a sent/cleared draft never resurrects.
const drafts = new Map<string, string>();

export function composerDraftKey(
  connectionId: string | undefined,
  deviceId: string,
  jid: string,
): string {
  return `${connectionId ?? ''}|${deviceId}|${jid}`;
}

export function getComposerDraft(key: string): string {
  return drafts.get(key) ?? '';
}

export function setComposerDraft(key: string, value: string): void {
  if (value) drafts.set(key, value);
  else drafts.delete(key);
}
