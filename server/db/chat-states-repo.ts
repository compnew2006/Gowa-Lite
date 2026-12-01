/**

 * Re-export facade (phase 5, task 5.4 / A4).

 *

 * `chat-states-repo.ts` was split by responsibility into the modules below;

 * this file only re-exports them so every existing import path

 * (including `server/db.ts` and the tests) keeps working with

 * the same public surface. No behaviour change.

 */

export {
  type ConversationNote,
  listConversationNotes,
  type NoteEditHistoryEntry,
  listNoteEditHistory,
  getConversationNoteById,
  createConversationNote,
  updateConversationNote,
  deleteConversationNote,
} from './chat-notes.ts';

export {
  type ChatDeviceState,
  getChatDeviceState,
  getChatDeviceStatesMap,
  isChatBlocked,
  setChatPinState,
  setChatArchiveOverride,
  setChatBlockedState,
  clearChatHistoryInDb,
  type DeletedChat,
  getDeletedChat,
  deleteChatInDb,
} from './chat-device-states.ts';

export {
  type UserChatPreference,
  type MuteDuration,
  computeMutedUntilMs,
  normalizeActiveMutedUntil,
  getUserChatPreferencesMap,
  getUserMutedChatKeys,
  setUserChatMute,
  setUserChatFavourite,
} from './chat-preferences.ts';

export {
  type ChatListSummary,
  listChatListsForUser,
  createChatListForUser,
  deleteChatListForUser,
  getUserChatListMemberships,
  setChatListMembership,
} from './chat-lists.ts';
