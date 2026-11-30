import {useMemo} from 'react';
import {getInboxPolicy} from '@/api/client';
import type {ChatAssignmentSummary, UnifiedChat} from '@/api/types';
import type {ComposerLockState} from '@/features/chat/message-composer';

/**
 * Derives the composer lock (blocked / closed / assigned-other /
 * claim-required) and the auto-reopen hint from lifecycle + policy.
 * Moved verbatim out of message-view.tsx; no behaviour change.
 */
export function useChatComposerLock({
  chat,
  effectiveLifecycle,
  isLifecycleSupported,
  policy,
  canCloseChats,
  canViewAllChats,
  userId,
}: {
  chat: UnifiedChat;
  effectiveLifecycle?: ChatAssignmentSummary;
  isLifecycleSupported: boolean;
  policy: Awaited<ReturnType<typeof getInboxPolicy>> | undefined;
  canCloseChats: boolean;
  canViewAllChats: boolean;
  userId?: number;
}) {
  return useMemo<{
    lockState: ComposerLockState | undefined;
    autoReopenHint: boolean;
  }>(() => {
    if (chat.is_blocked) {
      return {lockState: {reason: 'blocked'}, autoReopenHint: false};
    }
    if (!isLifecycleSupported || !effectiveLifecycle) {
      return {lockState: undefined, autoReopenHint: false};
    }
    if (effectiveLifecycle.status === 'closed') {
      if (
        policy?.closed_reply_policy === 'reopen_and_claim' &&
        (canCloseChats || canViewAllChats)
      ) {
        return {lockState: undefined, autoReopenHint: true};
      }
      return {
        lockState: {
          reason: 'closed',
          closedByName: effectiveLifecycle.closed_by_name,
        },
        autoReopenHint: false,
      };
    }
    if (
      effectiveLifecycle.status === 'open' &&
      effectiveLifecycle.assigned_user_id !== null &&
      userId !== undefined &&
      effectiveLifecycle.assigned_user_id !== userId &&
      !canViewAllChats
    ) {
      return {
        lockState: {
          reason: 'assigned_other',
          ownerName: effectiveLifecycle.assigned_user_name || '',
        },
        autoReopenHint: false,
      };
    }
    if (
      effectiveLifecycle.status === 'pending' &&
      policy?.unassigned_reply_policy === 'require_claim'
    ) {
      return {
        lockState: {reason: 'claim_required'},
        autoReopenHint: false,
      };
    }
    return {lockState: undefined, autoReopenHint: false};
  }, [
    canCloseChats,
    canViewAllChats,
    chat.is_blocked,
    effectiveLifecycle,
    isLifecycleSupported,
    policy,
    userId,
  ]);
}
