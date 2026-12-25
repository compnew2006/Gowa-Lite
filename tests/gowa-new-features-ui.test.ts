import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';
import React, {act, createElement as el, useRef, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {
  PRIVACY_SETTINGS,
  PRIVACY_SETTING_VALUES,
  isPrivacySettingValue,
} from '../src/api/contracts/profile.ts';
import {lookupUserLid, updateAccountPrivacy} from '../src/api/requests/profile.ts';
import {sendUnifiedChatPresence, sendUnifiedMediaMessage} from '../src/api/requests/chats.ts';
import {AccountProfilePanel} from '../src/features/accounts/account-profile-panel.tsx';
import {AccountLookupDetail} from '../src/features/accounts/account-lookup-detail.tsx';
import type {AccountLookup} from '../src/features/accounts/use-account-lookup.ts';
import {MessageComposer} from '../src/features/chat/message-composer.tsx';
import {mediaPressScope} from '../src/features/chat/send-press-keys.ts';
import {useRecordingPresence} from '../src/features/chat/use-recording-presence.ts';
import {http} from '../src/lib/http.ts';
import {arabicTranslations, loadEnglishTranslations} from '../src/lib/i18n.ts';
import {useAuthStore} from '../src/stores/auth.ts';
import type {RegistryDevice, User} from '../src/api/types.ts';

/**
 * New GOWA features in Lite (UI contracts):
 * - editable account privacy (accounts:privacy), all ten settings
 * - LID lookup mode with copyable LID/PN
 * - recording presence toggle (presence only, no audio)
 * - circular video note (as_note, video only, no caption)
 * Synthetic ids/numbers only — never a real account.
 */

interface Captured {
  method?: string;
  url?: string;
  params?: Record<string, unknown>;
  data?: unknown;
}

const captured: Captured[] = [];
let privacyState: Record<string, string> = {};

function resetPrivacy() {
  privacyState = {
    group_add: 'contacts',
    last_seen: 'all',
    status: 'contact_blacklist',
    profile: 'none',
    read_receipts: 'all',
    online: 'match_last_seen',
    call_add: 'known',
    messages: 'contacts',
    defense: 'on_standard',
    stickers: 'contact_allowlist',
  };
}
resetPrivacy();

http.defaults.adapter = async (config) => {
  const data =
    typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  captured.push({method: config.method, url: config.url, params: config.params, data});
  let results: unknown = {};
  if (config.url?.endsWith('/user/privacy')) {
    if (config.method === 'post') {
      privacyState = {...privacyState, [data.setting]: data.value};
    }
    results = {...privacyState};
  } else if (config.url?.endsWith('/user/lid')) {
    results = {lid: '123456789012345@lid', pn: '201000000001@s.whatsapp.net'};
  } else if (config.url?.endsWith('/send-media')) {
    results = {message_id: 'synthetic-media', status: 'sent'};
  }
  return {
    data: {code: 'SUCCESS', message: 'ok', results},
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  };
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

async function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false, gcTime: 0}, mutations: {retry: false, gcTime: 0}},
  });
  await act(async () => {
    root!.render(el(MemoryRouter, {}, el(QueryClientProvider, {client: queryClient!}, element)));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  return container;
}

async function rerender(element: React.ReactElement) {
  await act(async () => {
    root!.render(el(MemoryRouter, {}, el(QueryClientProvider, {client: queryClient!}, element)));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  captured.length = 0;
  resetPrivacy();
  useAuthStore.setState({user: null, language: 'ar'});
  document.body.innerHTML = '';
});

function signIn(permissions: string[], language: 'ar' | 'en' = 'ar') {
  useAuthStore.setState({language, user: {permissions} as unknown as User});
}

const device = {
  id: 'synthetic-device',
  state: 'logged_in',
  connection_id: 'conn-a',
  created_at: '2026-01-01T00:00:00Z',
} as unknown as RegistryDevice;

describe('privacy contract', () => {
  it('offers exactly the backend settings and values', () => {
    assert.deepEqual(PRIVACY_SETTINGS, [
      'group_add',
      'last_seen',
      'status',
      'profile',
      'read_receipts',
      'online',
      'call_add',
      'messages',
      'defense',
      'stickers',
    ]);
    assert.deepEqual(PRIVACY_SETTING_VALUES.group_add, [
      'all',
      'contacts',
      'contact_blacklist',
      'none',
    ]);
    assert.deepEqual(PRIVACY_SETTING_VALUES.read_receipts, ['all', 'none']);
    assert.deepEqual(PRIVACY_SETTING_VALUES.online, ['all', 'match_last_seen']);
    assert.deepEqual(PRIVACY_SETTING_VALUES.call_add, ['all', 'known']);
    assert.deepEqual(PRIVACY_SETTING_VALUES.messages, ['all', 'contacts']);
    assert.deepEqual(PRIVACY_SETTING_VALUES.defense, ['on_standard', 'off']);
    assert.deepEqual(PRIVACY_SETTING_VALUES.stickers, [
      'contacts',
      'contact_allowlist',
      'none',
    ]);
    assert.equal(isPrivacySettingValue('defense', 'off'), true);
    assert.equal(isPrivacySettingValue('defense', 'all'), false);
    assert.equal(isPrivacySettingValue('online', undefined), false);
  });

  it('labels every setting, value, and the permission in Arabic and English', async () => {
    const en = await loadEnglishTranslations();
    for (const t of [arabicTranslations, en]) {
      for (const setting of PRIVACY_SETTINGS) {
        assert.ok(t.account.privacyKeys[setting], `missing key label ${setting}`);
        for (const value of PRIVACY_SETTING_VALUES[setting]) {
          assert.ok(t.account.privacyValues[value], `missing value label ${value}`);
        }
      }
      assert.ok(t.rbac.actions['accounts:privacy']);
      assert.ok(t.account.lookupModeLid);
      assert.ok(t.chats.recordingPresenceStart);
      assert.ok(t.chats.videoNoteToggle);
    }
  });

  it('POSTs one setting with the connection and returns all settings', async () => {
    const res = await updateAccountPrivacy('synthetic-device', 'stickers', 'none', 'conn-a');
    assert.equal(res.stickers, 'none');
    assert.equal(res.group_add, 'contacts');
    const call = captured.at(-1)!;
    assert.equal(call.method, 'post');
    assert.equal(call.url, '/devices/synthetic-device/user/privacy');
    assert.deepEqual(call.data, {setting: 'stickers', value: 'none', connection_id: 'conn-a'});
  });
});

describe('privacy panel', () => {
  it('is read-only with localized values without accounts:privacy', async () => {
    signIn(['accounts:read']);
    const dom = await render(el(AccountProfilePanel, {device, onDeviceUpdated: () => {}}));
    assert.equal(dom.querySelectorAll('select[data-privacy-setting]').length, 0);
    const text = dom.textContent ?? '';
    assert.ok(text.includes(arabicTranslations.account.privacyReadOnlyHint), text);
    assert.ok(text.includes(arabicTranslations.account.privacyValues.contact_allowlist), text);
    assert.ok(text.includes(arabicTranslations.account.privacyKeys.defense), text);
    assert.ok(!text.includes('contact_allowlist'), 'raw values stay hidden');
  });

  it('edits through selects with accounts:privacy and seeds the reply', async () => {
    signIn(['accounts:read', 'accounts:privacy']);
    const dom = await render(el(AccountProfilePanel, {device, onDeviceUpdated: () => {}}));
    const selects = dom.querySelectorAll<HTMLSelectElement>('select[data-privacy-setting]');
    assert.equal(selects.length, 10);
    const defense = dom.querySelector<HTMLSelectElement>(
      'select[data-privacy-setting="defense"]',
    )!;
    assert.equal(defense.value, 'on_standard');
    assert.deepEqual(
      [...defense.options].map((o) => o.value),
      ['on_standard', 'off'],
    );
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLSelectElement.prototype,
      'value',
    )!.set!;
    await act(async () => {
      setter.call(defense, 'off');
      defense.dispatchEvent(new window.Event('change', {bubbles: true}));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const post = captured.find((c) => c.method === 'post' && c.url?.endsWith('/user/privacy'));
    assert.deepEqual(post?.data, {setting: 'defense', value: 'off', connection_id: 'conn-a'});
    assert.equal(
      dom.querySelector<HTMLSelectElement>('select[data-privacy-setting="defense"]')!.value,
      'off',
    );
  });
});

describe('LID lookup', () => {
  it('requests lid with phone and connection', async () => {
    const res = await lookupUserLid('synthetic-device', '201000000001', 'conn-a');
    assert.deepEqual(res, {lid: '123456789012345@lid', pn: '201000000001@s.whatsapp.net'});
    const call = captured.at(-1)!;
    assert.equal(call.url, '/devices/synthetic-device/user/lid');
    assert.deepEqual(call.params, {phone: '201000000001', connection_id: 'conn-a'});
  });

  it('is the fifth mode and shows copyable LID and PN', async () => {
    signIn(['accounts:read']);
    const copied: string[] = [];
    Object.defineProperty(window.navigator, 'clipboard', {
      value: {writeText: async (text: string) => copied.push(text)},
      configurable: true,
    });
    const lookup = {
      lookupMode: 'lid',
      isPreviewAvatar: false,
      isCommunityAvatar: false,
      lookupError: null,
      businessNotFound: false,
      userInfoResult: null,
      checkResult: null,
      avatarResult: null,
      businessResult: null,
      lidResult: {lid: '123456789012345@lid', pn: '201000000001@s.whatsapp.net'},
      lookupMutation: {isPending: false},
      runLookup: () => {},
      clearLookupError: () => {},
      setLookupMode: () => {},
      setIsPreviewAvatar: () => {},
      setIsCommunityAvatar: () => {},
    } as unknown as AccountLookup;
    const dom = await render(
      el(AccountLookupDetail, {
        deviceId: 'synthetic-device',
        connectionId: 'conn-a',
        lookupTarget: '201000000001',
        selectedContactName: '',
        onLookupTargetChange: () => {},
        onClearSelectedContactName: () => {},
        onBack: () => {},
        canReadChats: false,
        lookup,
      }),
    );
    assert.equal(dom.querySelectorAll('[role="tab"]').length, 5);
    const text = dom.textContent ?? '';
    assert.ok(text.includes('123456789012345@lid'), text);
    assert.ok(text.includes('201000000001@s.whatsapp.net'), text);
    const copyButtons = [...dom.querySelectorAll<HTMLButtonElement>('button')].filter((b) =>
      (b.getAttribute('aria-label') ?? '').startsWith(arabicTranslations.account.lidCopy),
    );
    assert.equal(copyButtons.length, 2);
    await act(async () => {
      copyButtons[0].click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    assert.deepEqual(copied, ['123456789012345@lid']);
  });
});

describe('recording presence', () => {
  it('POSTs recording/stop with the connection', async () => {
    await sendUnifiedChatPresence('synthetic-device', '201000000001@s.whatsapp.net', 'recording', 'conn-a');
    assert.equal(
      captured.at(-1)?.url,
      '/unified/chats/synthetic-device/201000000001%40s.whatsapp.net/presence',
    );
    assert.deepEqual(captured.at(-1)?.data, {action: 'recording', connection_id: 'conn-a'});
  });

  it('stops on chat switch, on losing enabled, and on unmount', async () => {
    signIn(['chats:write']);
    let api: ReturnType<typeof useRecordingPresence> | null = null;
    function Probe(props: {chatJid: string; enabled: boolean}) {
      api = useRecordingPresence({
        deviceId: 'synthetic-device',
        chatJid: props.chatJid,
        connectionId: 'conn-a',
        enabled: props.enabled,
      });
      return null;
    }
    await render(el(Probe, {chatJid: '201000000001@s.whatsapp.net', enabled: true}));
    await act(async () => {
      await api!.toggle();
    });
    assert.equal(api!.active, true);

    // Chat switch stops presence on the OLD chat.
    await rerender(el(Probe, {chatJid: '201000000002@s.whatsapp.net', enabled: true}));
    assert.equal(api!.active, false);
    let stops = captured.filter((c) => (c.data as {action?: string})?.action === 'stop');
    assert.equal(stops.length, 1);
    assert.ok(stops[0].url?.includes('201000000001'));

    // Losing enabled (lock / device / permission) stops it too.
    await act(async () => {
      await api!.toggle();
    });
    assert.equal(api!.active, true);
    await rerender(el(Probe, {chatJid: '201000000002@s.whatsapp.net', enabled: false}));
    assert.equal(api!.active, false);

    // Unmount stops a live presence.
    await rerender(el(Probe, {chatJid: '201000000002@s.whatsapp.net', enabled: true}));
    await act(async () => {
      await api!.toggle();
    });
    assert.equal(api!.active, true);
    const before = captured.filter((c) => (c.data as {action?: string})?.action === 'stop').length;
    act(() => root?.unmount());
    root = null;
    await new Promise((resolve) => setTimeout(resolve, 10));
    stops = captured.filter((c) => (c.data as {action?: string})?.action === 'stop');
    assert.equal(stops.length, before + 1);
  });
});

describe('video note', () => {
  it('sends as_note=true and never a caption; plain video keeps its caption', async () => {
    const file = new File(['video'], 'clip.mp4', {type: 'video/mp4'});
    await sendUnifiedMediaMessage('synthetic-device', '201000000001@s.whatsapp.net', {
      file,
      caption: 'must not ride along',
      asNote: true,
    });
    let form = captured.at(-1)?.data as FormData;
    assert.equal(form.get('as_note'), 'true');
    assert.equal(form.get('caption'), null);

    await sendUnifiedMediaMessage('synthetic-device', '201000000001@s.whatsapp.net', {
      file,
      caption: 'plain caption',
    });
    form = captured.at(-1)?.data as FormData;
    assert.equal(form.get('as_note'), null);
    assert.equal(form.get('caption'), 'plain caption');
  });

  it('binds the press identity to the video-note choice, not the caption', () => {
    const file = {name: 'clip.mp4', size: 5, lastModified: 7};
    const plain = mediaPressScope('conn-a', 'd1', '201000000001@s.whatsapp.net', file, 'cap');
    const note = mediaPressScope('conn-a', 'd1', '201000000001@s.whatsapp.net', file, 'cap', false, true);
    const noteOtherCaption = mediaPressScope(
      'conn-a',
      'd1',
      '201000000001@s.whatsapp.net',
      file,
      'other',
      false,
      true,
    );
    assert.notEqual(note, plain);
    assert.equal(note, noteOtherCaption);
  });

  function composerHarness(options: {
    attachment: File | null;
    allowVideoNote?: boolean;
    recording?: boolean;
    onToggleRecording?: () => void;
  }) {
    const state = {draft: 'caption text', videoNote: false};
    function Harness() {
      const [draft, setDraft] = useState(state.draft);
      const [videoNote, setVideoNote] = useState(false);
      const inputRef = useRef<HTMLTextAreaElement>(null);
      state.draft = draft;
      state.videoNote = videoNote;
      return el(MessageComposer, {
        inputRef,
        deviceDisplayName: 'Synthetic',
        isDeviceReady: true,
        canWrite: true,
        canSchedule: false,
        draft,
        attachment: options.attachment,
        replyingTo: null,
        isSending: false,
        onDraftChange: setDraft,
        onAttachmentChange: () => {},
        onCancelReply: () => {},
        onOpenSchedule: () => {},
        onSubmit: (event: React.FormEvent) => event.preventDefault(),
        recordingPresence: options.recording ?? false,
        onToggleRecordingPresence: options.onToggleRecording,
        videoNote,
        onVideoNoteChange: setVideoNote,
        allowVideoNote: options.allowVideoNote ?? true,
      });
    }
    return {Harness, state};
  }

  it('toggle clears and locks the caption; mic button is a pressed toggle', async () => {
    signIn(['chats:write']);
    let micToggles = 0;
    const {Harness, state} = composerHarness({
      attachment: new File(['video'], 'clip.mp4', {type: 'video/mp4'}),
      onToggleRecording: () => {
        micToggles += 1;
      },
    });
    const dom = await render(el(Harness));
    const toggle = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      (b.textContent ?? '').includes(arabicTranslations.chats.videoNoteToggle),
    )!;
    assert.ok(toggle);
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    act(() => toggle.click());
    assert.equal(state.videoNote, true);
    assert.equal(state.draft, '', 'caption cleared');
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    const textarea = dom.querySelector<HTMLTextAreaElement>('textarea')!;
    assert.equal(textarea.disabled, true, 'caption locked while video note is on');
    assert.equal(textarea.placeholder, arabicTranslations.chats.videoNoteCaptionPlaceholder);

    const mic = dom.querySelector<HTMLButtonElement>('[data-recording-presence-toggle]')!;
    assert.ok(mic);
    assert.equal(mic.getAttribute('aria-pressed'), 'false');
    assert.equal(mic.getAttribute('aria-label'), arabicTranslations.chats.recordingPresenceStart);
    act(() => mic.click());
    assert.equal(micToggles, 1);
  });

  it('never offers the toggle for non-video or status/newsletter chats', async () => {
    signIn(['chats:write']);
    for (const options of [
      {attachment: new File(['img'], 'pic.png', {type: 'image/png'})},
      {
        attachment: new File(['video'], 'clip.mp4', {type: 'video/mp4'}),
        allowVideoNote: false,
      },
    ]) {
      const {Harness} = composerHarness(options);
      const dom = await render(el(Harness));
      assert.ok(
        !(dom.textContent ?? '').includes(arabicTranslations.chats.videoNoteToggle),
        'no video-note toggle',
      );
      act(() => root?.unmount());
      container?.remove();
      root = null;
      container = null;
    }
  });
});
