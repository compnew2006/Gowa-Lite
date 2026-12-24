import './db/schema.ts';

export {
  closeDatabaseSafely,
  db,
  dbPath,
  disableQueryCounting,
  enableQueryCounting,
  getQueryExecutionCount,
  parseTimestampMs,
  queryAll,
  queryOne,
  resetQueryExecutionCount,
  verifyDatabaseIntegrity,
  withImmediateTransaction,
} from './db/connection.ts';

export {hashPassword, hashPasswordAsync, hashSessionToken, verifyPassword, verifyPasswordAsync} from './db/crypto.ts';

export {bootstrapSchema, seedAndMigrateRbac} from './db/schema.ts';

// Phase 5, task 5.1 (A1) — `migrate-multi-gateway.ts` is deliberately NOT
// re-exported here: it imports `../gowa-client.ts`, which imports this
// facade (`./db.ts`), so re-exporting it would create a value import
// cycle (db.ts -> migrate-multi-gateway.ts -> gowa-client.ts -> db.ts)
// that `tests/import-cycles.test.ts` (task 5.9) forbids. It stays imported
// directly (see `server.ts`).
//
// Task 5.4 (A4) decision — position DOCUMENTED, not moved: moving it to
// a migrations folder would churn its ~9 test importers
// (`tests/gateway-migration.test.ts`, `tests/helpers/run-migration.ts`,
// ...) for no size benefit (the file keeps its 972 lines either way),
// and the move alone would not break its `gowa-client.ts` dependency.
// It stays in `server/db/` as the one migration module, imported
// directly by `server.ts` only.

export {applyConnectionForeignKeys, type ForeignKeyMigrationResult} from './db/foreign-keys-migration.ts';

export {
  authenticateUserAsync,
  bumpUserCacheVersion,
  countActiveAdmins,
  createRole,
  createSession,
  createUser,
  createUserAsync,
  deleteAllSessionsForUser,
  deleteRole,
  deleteSession,
  deleteUser,
  getRoleById,
  getRoleBySlug,
  getSessionUser,
  getUserById,
  getUserCacheVersion,
  getUserPreferences,
  hasActiveSession,
  hasAnyUsers,
  listRoles,
  listUsers,
  setUserPreferences,
  setUserTheme,
  updateRole,
  updateUser,
  updateUserAsync,
  type LanguagePreference,
  type PublicUser,
  type RoleRecord,
  type ThemePreference,
  type UserRole,
} from './db/auth-repo.ts';

export {
  cleanupExpiredRecords,
  deleteCachedAvatars,
  deleteSetting,
  getAccountAlias,
  getAccountAliases,
  getCachedAvatar,
  getGowaConfig,
  getSetting,
  listKnownDeviceIds,
  migrateLegacySettingToPairs,
  setAccountAlias,
  setGowaConfig,
  setSetting,
  upsertCachedAvatar,
  type CachedAvatarRow,
  type GowaConfig,
  type KnownDevicePair,
} from './db/config-repo.ts';

export {initializeFirstAdmin} from './db/bootstrap-repo.ts';

export {
  getCachedMessage,
  hasExistingChatHistory,
  markCachedMessageRevoked,
  storeMessageReaction,
  syncAndMergeChatMessages,
  upsertCachedMessages,
  type CachedMessagePayload,
  type CachedReactionLike,
} from './db/messages-repo.ts';

export {
  clearChatCatchup,
  getChatsMessagePresenceMap,
  getGroupUnreadSummaryForUser,
  getLastMessagePreviews,
  getUnreadCountsForUser,
  listCachedCustomerMessagesSince,
  listCachedCustomerMessagesSinceMany,
  listPendingCatchupChats,
  markChatReadForUser,
  markChatUnreadForUser,
  setChatMessagePresence,
  syncChatWatermarks,
  type CachedCustomerMessagesSinceRow,
  type CachedCustomerMessagesSinceTarget,
  type PendingCatchupChat,
} from './db/messages-read-repo.ts';

export {
  clearChatHistoryInDb,
  computeMutedUntilMs,
  createChatListForUser,
  createConversationNote,
  deleteChatInDb,
  deleteChatListForUser,
  deleteConversationNote,
  getChatDeviceState,
  getChatDeviceStatesMap,
  getConversationNoteById,
  getDeletedChat,
  type DeletedChat,
  getUserChatListMemberships,
  getUserChatPreferencesMap,
  getUserMutedChatKeys,
  isChatBlocked,
  listChatListsForUser,
  listConversationNotes,
  listNoteEditHistory,
  normalizeActiveMutedUntil,
  setChatArchiveOverride,
  setChatBlockedState,
  setChatListMembership,
  setChatPinState,
  setUserChatFavourite,
  setUserChatMute,
  updateConversationNote,
  type ChatDeviceState,
  type ChatListSummary,
  type ConversationNote,
  type MuteDuration,
  type NoteEditHistoryEntry,
  type UserChatPreference,
} from './db/chat-states-repo.ts';

export {
  createCannedResponse,
  deleteCannedResponse,
  getCannedResponseById,
  listCannedResponses,
  updateCannedResponse,
  type CannedResponse,
} from './db/canned-responses-repo.ts';

export {
  getDailyResetSettings,
  listEnabledDailyResets,
  resetAssignedChatsForDevice,
  updateDailyResetSettings,
  type DailyResetResult,
  type DailyResetSettings,
} from './db/daily-reset-repo.ts';

export {
  claimQueuedRating,
  expireChatCloseRatings,
  failRatingPrompt,
  getAccountRatingRows,
  getUserRatingRows,
  hasPendingChatCloseRating,
  hasRecordedRatingReply,
  insertQueuedRating,
  listQueuedRatingEvents,
  listRatingConnectionIds,
  listUsersCloseRatingSummaries,
  markRatingPromptSent,
  recordPendingRating,
} from './db/close-rating-repo.ts';

// Task 4.10 (R13): the retry backoff schedule is part of the repo's
// public surface (tests + any future admin view of retry state).
export {
  RATING_RETRY_DELAYS_MS,
  RATING_RETRY_WINDOW_MS,
  ratingRetryDelayMs,
  ratingRetryExhausted,
} from './db/close-rating-repo.ts';

export {
  GATEWAY_EVENT_RETENTION_MS,
  claimGatewayEvent,
  countProcessedGatewayEvents,
  purgeExpiredGatewayEvents,
} from './db/gateway-events-repo.ts';

export {
  beginCallRejection,
  completeCallRejection,
  listCallRejectConnectionIds,
  listRecentCallRejections,
  type CallAutoRejectLogEntry,
  type CallRejectStatus,
  type CallReplyStatus,
} from './db/call-reject-repo.ts';

export {
  claimPendingAwayReply,
  defaultBusinessHoursSettings,
  deletePendingAwayReply,
  getAwayReplyLog,
  getBusinessHoursSettings,
  getPendingAwayReply,
  hasAgentRepliedSince,
  listPendingAwayReplies,
  updateAwayReplyLog,
  upsertBusinessHoursSettings,
  type AwayReplyLogEntry,
  type BusinessHoursSettings,
  type BusinessHoursSettingsInput,
  type BusinessWindowRow,
  type PendingAwayReply,
} from './db/business-hours-repo.ts';

export {
  countClosedChatsToday,
  countMessagesToday,
  countOpenChats,
  countWaitingChats,
  listAssignedChatCountsByUser,
  listClosedChatCountsByActor,
  type AssignedChatCountRow,
  type ClosedChatCountRow,
  type DevicePairFilter,
} from './db/analytics-repo.ts';

export {
  createGowaConnection,
  defaultConnectionNameForUrl,
  deleteDeviceLocalRows,
  deleteGowaConnection,
  getConnectionByName,
  getFirstEnabledConnectionId,
  getGowaConnection,
  getGowaConnectionWithCredentials,
  getMigrationMarker,
  listGowaConnections,
  purgeConnectionRows,
  setGowaConnectionEnabled,
  setGowaConnectionStatus,
  updateGowaConnection,
  DEVICE_TABLES,
  type CreateGowaConnectionInput,
  type GowaConnection,
  type GowaConnectionStatus,
  type GowaConnectionWithCredentials,
  type UpdateGowaConnectionPatch,
} from './db/gateway-registry-repo.ts';

export {
  deleteScheduleOwnership,
  getScheduleChatJid,
  getScheduleOwnership,
  listScheduleOwnersByDevice,
  recordScheduleOwnership,
  transferScheduleOwnership,
  type ScheduleCreator,
  type ScheduleOwner,
  type ScheduleOwnershipRow,
} from './db/schedule-ownership-repo.ts';

export {
  batchUpdateAssignmentMetadata,
  defaultChatAssignment,
  getAssignmentStatsForDevices,
  getChatLifecycleMap,
  getOpenChatCountsByUser,
  insertChatLifecycleEventRow,
  listAssignmentsForDevices,
  listChatLifecycleEventRows,
  listClosedChatsWithNewerCachedCustomerMessage,
  listDbChatsByLifecycleStatus,
  readChatAssignmentRow,
  readChatAssignmentRowWithFallback,
  readChatAssignmentRowsWithFallback,
  recordChatActionEvent,
  resolveKnownChatActivityMs,
  updateChatAssignmentActivityAndTitle,
  upsertChatAssignmentRow,
  type ChatAssignmentInfo,
  type ChatLifecycleEvent,
  type ChatLifecycleEventType,
  type ChatLifecycleStatus,
  type ClosedChatReopenCandidate,
  type DbLifecycleChatEntry,
} from './db/lifecycle-repo.ts';

export {
  isScopedChatRefList,
  legacyOwnerConnectionId,
  normalizeScopedDeviceRefs,
  scopedChatTripleParams,
  scopedDevicePairParams,
  type ScopedChatRef,
  type ScopedDeviceRef,
} from './db/scoped-read.ts';

export {
  claimIdempotencyKey,
  completeIdempotencyKey,
  deleteExpiredIdempotencyKeys,
  IDEMPOTENCY_PENDING_STALE_MS,
  IDEMPOTENCY_RESULT_TTL_MS,
  type ClaimOutcome,
  type IdempotencyMeta,
  type IdempotencyResult,
  type IdempotencyStatus,
} from './db/idempotency-repo.ts';

export {
  deleteDedupFileByPath,
  findAllDedupFiles,
  findDedupFileByPath,
  findDedupFilesByHash,
  setDedupCanonical,
  upsertDedupFile,
  type DedupFileRow,
} from './db/media-dedup-repo.ts';
