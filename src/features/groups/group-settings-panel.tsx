import {useRef} from 'react';
import {Camera} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {useI18n} from '@/lib/i18n';

// Phase 6.3: settings tab moved verbatim from
// src/features/groups/group-workspace-panel.tsx. The panel keeps the
// name/topic/photo/locked/announce mutations; this component only renders the
// tab and reports changes (the hidden photo input lives here now).
export function GroupSettingsPanel({
  nameInput,
  onNameChange,
  onSaveName,
  isNameSaving,
  topicInput,
  onTopicChange,
  onSaveTopic,
  isTopicSaving,
  isPhotoPending,
  onUploadPhoto,
  onRemovePhoto,
  isLocked,
  isAnnounce,
  isLockedPending,
  isAnnouncePending,
  onLockedChange,
  onAnnounceChange,
  isJoinApproval,
  isJoinApprovalPending,
  onJoinApprovalChange,
  memberAddMode,
  isMemberAddModePending,
  onMemberAddModeChange,
}: {
  nameInput: string;
  onNameChange: (value: string) => void;
  onSaveName: () => void;
  isNameSaving: boolean;
  topicInput: string;
  onTopicChange: (value: string) => void;
  onSaveTopic: () => void;
  isTopicSaving: boolean;
  isPhotoPending: boolean;
  onUploadPhoto: (file: File) => void;
  onRemovePhoto: () => void;
  isLocked: boolean;
  isAnnounce: boolean;
  isLockedPending: boolean;
  isAnnouncePending: boolean;
  onLockedChange: (checked: boolean) => void;
  onAnnounceChange: (checked: boolean) => void;
  isJoinApproval: boolean;
  isJoinApprovalPending: boolean;
  onJoinApprovalChange: (checked: boolean) => void;
  memberAddMode: string;
  isMemberAddModePending: boolean;
  onMemberAddModeChange: (mode: 'admin_add' | 'all_member_add') => void;
}) {
  const {t} = useI18n();
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!nameInput.trim()) return;
          onSaveName();
        }}
      >
        <Label htmlFor="group-name-edit">{t.groups.renameGroupLabel}</Label>
        <div className="mt-1.5 flex items-center gap-2">
          <Input
            id="group-name-edit"
            value={nameInput}
            onChange={(e) => onNameChange(e.target.value)}
            required
          />
          <Button type="submit" disabled={isNameSaving || !nameInput.trim()}>
            {t.groups.saveName}
          </Button>
        </div>
      </form>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSaveTopic();
        }}
      >
        <Label htmlFor="group-topic-edit">{t.groups.topicLabel}</Label>
        <textarea
          id="group-topic-edit"
          rows={3}
          value={topicInput}
          onChange={(e) => onTopicChange(e.target.value)}
          placeholder={t.groups.topicPlaceholder}
          className="mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
        />
        <div className="mt-2 flex justify-end">
          <Button type="submit" size="sm" disabled={isTopicSaving}>
            {t.groups.saveTopic}
          </Button>
        </div>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <span className="text-sm font-medium text-foreground">{t.groups.photoLabel}</span>
        <div className="flex items-center gap-2">
          <input
            ref={photoInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onUploadPhoto(file);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPhotoPending}
            onClick={() => photoInputRef.current?.click()}
          >
            <Camera className="size-3.5" />
            <span>{t.groups.uploadPhoto}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPhotoPending}
            onClick={onRemovePhoto}
          >
            {t.groups.removePhoto}
          </Button>
        </div>
      </div>

      <div className="space-y-3 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="group-locked-switch" className="cursor-pointer">
            {t.groups.lockedSettingLabel}
          </Label>
          <Switch
            id="group-locked-switch"
            checked={isLocked}
            disabled={isLockedPending}
            onCheckedChange={onLockedChange}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="group-announce-switch" className="cursor-pointer">
            {t.groups.announceSettingLabel}
          </Label>
          <Switch
            id="group-announce-switch"
            checked={isAnnounce}
            disabled={isAnnouncePending}
            onCheckedChange={onAnnounceChange}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="group-join-approval-switch" className="cursor-pointer">
            {t.groups.joinApprovalSettingLabel}
          </Label>
          <Switch
            id="group-join-approval-switch"
            checked={isJoinApproval}
            disabled={isJoinApprovalPending}
            onCheckedChange={onJoinApprovalChange}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="group-member-add-mode">{t.groups.memberAddModeLabel}</Label>
          <select
            id="group-member-add-mode"
            className="rounded-lg border border-input bg-background px-2 py-1.5 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            value={memberAddMode === 'all_member_add' ? 'all_member_add' : 'admin_add'}
            disabled={isMemberAddModePending}
            onChange={(e) =>
              onMemberAddModeChange(e.target.value as 'admin_add' | 'all_member_add')
            }
          >
            <option value="admin_add">{t.groups.memberAddAdminOnly}</option>
            <option value="all_member_add">{t.groups.memberAddAllMembers}</option>
          </select>
        </div>
      </div>
    </div>
  );
}
