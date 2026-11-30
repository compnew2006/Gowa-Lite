// Phase 1 (multi-gateway): every message/lifecycle key is scoped by
// connection first — ['unified-messages', connectionId, deviceId, ...].
// Callers pass the connection they know; the transitional connection id
// (TRANSITIONAL_CONNECTION_ID, '') stands in until phase 2 migrates the
// live database and phase 5 stamps connection_id on chat objects.
const messageQueryRoot = ['unified-messages'] as const;

export const messageQueryKeys = {
  all: messageQueryRoot,
  device: (connectionId: string, deviceId: string) =>
    [...messageQueryRoot, connectionId, deviceId] as const,
  chat: (connectionId: string, deviceId: string, chatJid: string) =>
    [...messageQueryRoot, connectionId, deviceId, chatJid] as const,
  history: (
    connectionId: string,
    deviceId: string,
    chatJid: string,
    search = '',
    mediaOnly = false,
  ) => [...messageQueryRoot, connectionId, deviceId, chatJid, search, mediaOnly] as const,
};

const chatLifecycleQueryRoot = ['chat-lifecycle'] as const;

export const chatLifecycleQueryKeys = {
  all: chatLifecycleQueryRoot,
  chat: (connectionId: string, deviceId: string, chatJid: string) =>
    [...chatLifecycleQueryRoot, connectionId, deviceId, chatJid] as const,
};
