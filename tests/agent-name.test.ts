import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el, useRef, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider, useQuery} from '@tanstack/react-query';
import type {AxiosResponse, InternalAxiosRequestConfig} from 'axios';
import type {AgentNameMode, MessageInfo} from '../src/api/types.ts';
import {MessageBubble} from '../src/features/chat/message-bubble.tsx';
import {messageQueryKeys} from '../src/features/chat/message-query-keys.ts';
import {http} from '../src/lib/http.ts';
import {MessageComposer} from '../src/features/chat/message-composer.tsx';
import {mediaPressScope, textPressScope} from '../src/features/chat/send-press-keys.ts';
import {AgentNameForm} from '../src/features/settings/agent-name-form.tsx';
import {extractWsIncomingMessage} from '../src/lib/events.ts';
import {useAuthStore} from '../src/stores/auth.ts';

/**
 * Agent name with the message (owner order 2026-12-21): the
 * settings card explains the three modes on screen, the composer
 * previews the customer-visible signature with a one-message
 * skip, the bubble carries the internal label, the live WS frame
 * passes the label through, and the press identity binds the
 * skip choice. DOM via React 19 + jsdom, no JSX; strings only.
 */
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {staleTime: Infinity, retry: false, retryOnMount: false, gcTime: Infinity},
    },
  });
}

async function render(element: React.ReactElement, client: QueryClient) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(el(MemoryRouter, {}, el(QueryClientProvider, {client}, element)));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

function bodyText(): string {
  return document.body.textContent ?? '';
}

describe('agent name with the message', () => {
  beforeEach(() => {
    useAuthStore.setState({language: 'ar', user: null, status: 'unauthenticated'});
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    root = null;
    container?.remove();
    container = null;
    document.body.innerHTML = '';
  });

  it('settings card explains the three modes and reflects the saved one', async () => {
    const client = makeClient();
    client.setQueryData(['agent-name-settings'], {
      mode: 'customer',
      format: 'suffix',
      allow_skip: false,
      display_name: 'أحمد',
    });
    await render(el(AgentNameForm, {canWrite: true}), client);
    const text = bodyText();
    assert.ok(text.includes('اسم الوكيل مع الرسالة'), text);
    assert.ok(text.includes('مقفول'), text);
    assert.ok(text.includes('داخلي عندنا فقط'), text);
    assert.ok(text.includes('ظاهر للعميل'), text);
    const customer = document.querySelector<HTMLInputElement>(
      'input[name="agent_name_mode"][value="customer"]',
    );
    assert.ok(customer?.checked, 'saved customer mode is selected');
    const suffix = document.querySelector<HTMLInputElement>(
      'input[name="agent_name_format"][value="suffix"]',
    );
    assert.ok(suffix?.checked, 'saved suffix format is selected');
  });

  it('settings card is read-only without settings:write', async () => {
    const client = makeClient();
    client.setQueryData(['agent-name-settings'], {
      mode: 'internal',
      format: 'prefix',
      allow_skip: true,
      display_name: 'أحمد',
    });
    await render(el(AgentNameForm, {canWrite: false}), client);
    assert.ok(!bodyText().includes('حفظ إعداد اسم الوكيل'), 'no save button for agents');
    const radio = document.querySelector<HTMLInputElement>(
      'input[name="agent_name_mode"][value="customer"]',
    );
    assert.ok(radio?.matches(':disabled'), 'mode radios disabled for agents');
  });

  it('composer previews the signed text and toggles the one-message skip', async () => {
    const client = makeClient();
    const state = {skip: false};
    function Harness() {
      const [draft, setDraft] = useState('السلام عليكم');
      const [skip, setSkip] = useState(false);
      const inputRef = useRef<HTMLTextAreaElement>(null);
      return el(MessageComposer, {
        inputRef,
        deviceDisplayName: 'Test device',
        isDeviceReady: true,
        canWrite: true,
        canSchedule: false,
        draft,
        attachment: null,
        replyingTo: null,
        isSending: false,
        onDraftChange: setDraft,
        onAttachmentChange: () => {},
        onCancelReply: () => {},
        onOpenSchedule: () => {},
        onSubmit: (event: React.FormEvent) => event.preventDefault(),
        agentNameSettings: {
          mode: 'customer' as const,
          format: 'prefix' as const,
          allow_skip: true,
          display_name: 'أحمد',
        },
        skipAgentSignature: skip,
        onSkipAgentSignatureChange: (next: boolean) => {
          state.skip = next;
          setSkip(next);
        },
      });
    }
    await render(el(Harness), client);
    const bar = document.querySelector('[data-testid="agent-signature-preview"]');
    assert.ok(bar, 'preview bar renders in customer mode');
    assert.ok(bodyText().includes('*أحمد:* السلام عليكم'), bodyText());
    const toggle = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('إرسال بلا توقيع'),
    );
    assert.ok(toggle, 'skip toggle renders when policy allows');
    act(() => {
      toggle.click();
    });
    assert.equal(state.skip, true);
    assert.ok(bodyText().includes('من غير اسمك'), bodyText());
    assert.ok(!bodyText().includes('*أحمد:*'), 'skipped preview is the plain text');
  });

  it('composer shows no signature bar in internal mode', async () => {
    const client = makeClient();
    function Harness() {
      const [draft, setDraft] = useState('السلام عليكم');
      const inputRef = useRef<HTMLTextAreaElement>(null);
      return el(MessageComposer, {
        inputRef,
        deviceDisplayName: 'Test device',
        isDeviceReady: true,
        canWrite: true,
        canSchedule: false,
        draft,
        attachment: null,
        replyingTo: null,
        isSending: false,
        onDraftChange: setDraft,
        onAttachmentChange: () => {},
        onCancelReply: () => {},
        onOpenSchedule: () => {},
        onSubmit: (event: React.FormEvent) => event.preventDefault(),
        agentNameSettings: {
          mode: 'internal' as const,
          format: 'prefix' as const,
          allow_skip: true,
          display_name: 'أحمد',
        },
      });
    }
    await render(el(Harness), client);
    assert.ok(
      !document.querySelector('[data-testid="agent-signature-preview"]'),
      'internal mode never previews a customer signature',
    );
  });

  it('bubble shows the internal agent label on outgoing messages only', async () => {
    const client = makeClient();
    const message: MessageInfo = {
      id: 'm1',
      chat_jid: '966500000000@s.whatsapp.net',
      sender_jid: '966500000000@s.whatsapp.net',
      agent_display_name: 'أحمد',
      content: 'السلام عليكم',
      timestamp: '2026-12-21T00:00:00.000Z',
      is_from_me: true,
      media_type: '',
      filename: '',
      url: '',
      file_length: 0,
    };
    await render(
      el(MessageBubble, {
        message,
        quoted: null,
        deviceId: 'device-1',
        isDeviceReady: true,
        isReactionPickerOpen: false,
        onToggleReactionPicker: () => {},
        onCloseReactionPicker: () => {},
        onReact: () => {},
        onReply: () => {},
        onForward: () => {},
        onRevoke: () => {},
        onJumpToMessage: () => {},
      }),
      client,
    );
    assert.ok(bodyText().includes('أحمد'), bodyText());
    assert.ok(bodyText().includes('السلام عليكم'), bodyText());
  });

  it('live WS frame passes the internal agent label through', () => {
    const extracted = extractWsIncomingMessage({
      code: 'MESSAGE_RECEIVED',
      device_id: 'device-1',
      result: {
        id: 'm9',
        chat_jid: '966500000000@s.whatsapp.net',
        sender_jid: '966500000000@s.whatsapp.net',
        agent_display_name: 'سارة',
        content: 'أهلًا',
        timestamp: '2026-12-21T00:00:00.000Z',
        is_from_me: true,
        media_type: '',
      },
    } as never);
    assert.ok(extracted, 'frame extracts');
    assert.equal(extracted.message.agent_display_name, 'سارة');
  });

  it('saving the policy refreshes open chats at once, no reload', async () => {
    // Regression (Instinct retest on Wasla d79b1545): after saving
    // Off and returning to an open chat, the old internal label
    // stayed on the bubble until a reload — the save invalidated
    // only ['agent-name-settings'], while the label rides inside
    // the cached messages payload (15s staleTime), which nothing
    // invalidated. The save must publish the new policy to the
    // shared settings query and invalidate every cached history.
    const client = makeClient();
    let serverMode: AgentNameMode = 'internal';
    let historyFetches = 0;
    const originalAdapter = http.defaults.adapter;
    http.defaults.adapter = (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
      if (config.method === 'put') {
        serverMode = (JSON.parse(String(config.data)) as {mode: AgentNameMode}).mode;
      }
      return Promise.resolve({
        data: {
          code: 'SUCCESS',
          message: 'ok',
          results: {mode: serverMode, format: 'prefix', allow_skip: true, display_name: 'أحمد'},
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      });
    };
    try {
      client.setQueryData(['agent-name-settings'], {
        mode: 'internal',
        format: 'prefix',
        allow_skip: true,
        display_name: 'أحمد',
      });
      const jid = '966500000000@s.whatsapp.net';
      function OpenChatProbe() {
        const history = useQuery({
          queryKey: messageQueryKeys.history('', 'device-1', jid),
          queryFn: async () => {
            historyFetches += 1;
            return {
              pages: [
                {
                  data: [
                    {
                      id: 'm1',
                      content: 'السلام عليكم',
                      ...(serverMode === 'internal' ? {agent_display_name: 'أحمد'} : {}),
                    },
                  ],
                },
              ],
              pageParams: [0],
            };
          },
        });
        const label = history.data?.pages[0]?.data[0]?.agent_display_name;
        return el('p', {'data-testid': 'open-chat-label'}, label ?? 'no-label');
      }
      await render(
        el('div', null, el(AgentNameForm, {canWrite: true}), el(OpenChatProbe)),
        client,
      );
      assert.equal(
        document.querySelector('[data-testid="open-chat-label"]')?.textContent,
        'أحمد',
        'internal label visible before the save',
      );
      const fetchesBeforeSave = historyFetches;

      const off = document.querySelector<HTMLInputElement>(
        'input[name="agent_name_mode"][value="off"]',
      );
      assert.ok(off, 'off radio renders');
      act(() => {
        off.click();
      });
      const form = document.querySelector('form');
      assert.ok(form, 'settings form renders');
      await act(async () => {
        form.dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
        await new Promise((resolve) => setTimeout(resolve, 30));
      });

      assert.equal(serverMode, 'off');
      assert.equal(
        (client.getQueryData(['agent-name-settings']) as {mode: string}).mode,
        'off',
        'shared settings query carries the saved policy at once',
      );
      assert.ok(
        historyFetches > fetchesBeforeSave,
        'cached message history is invalidated and refetched after the save',
      );
      assert.equal(
        document.querySelector('[data-testid="open-chat-label"]')?.textContent,
        'no-label',
        'label disappears from the open chat without a reload',
      );
    } finally {
      // Unmount + clear so the mutation/query gc timers do not hold
      // the test process open.
      if (root) {
        await act(async () => {
          root!.unmount();
        });
        root = null;
      }
      client.clear();
      http.defaults.adapter = originalAdapter;
    }
  });

  it('bubble hides a stale label when the policy no longer shows it', async () => {
    const client = makeClient();
    const message: MessageInfo = {
      id: 'm1',
      chat_jid: '966500000000@s.whatsapp.net',
      sender_jid: '966500000000@s.whatsapp.net',
      agent_display_name: 'أحمد',
      content: 'السلام عليكم',
      timestamp: '2026-12-21T00:00:00.000Z',
      is_from_me: true,
      media_type: '',
      filename: '',
      url: '',
      file_length: 0,
    };
    await render(
      el(MessageBubble, {
        message,
        quoted: null,
        deviceId: 'device-1',
        isDeviceReady: true,
        showAgentName: false,
        isReactionPickerOpen: false,
        onToggleReactionPicker: () => {},
        onCloseReactionPicker: () => {},
        onReact: () => {},
        onReply: () => {},
        onForward: () => {},
        onRevoke: () => {},
        onJumpToMessage: () => {},
      }),
      client,
    );
    assert.ok(!bodyText().includes('أحمد'), 'stale label hidden in off/customer mode');
    assert.ok(bodyText().includes('السلام عليكم'), bodyText());
  });

  it('press identity binds the skip choice', () => {
    const plain = textPressScope('', 'dev', 'chat@s.whatsapp.net', 'hello');
    const skipped = textPressScope('', 'dev', 'chat@s.whatsapp.net', 'hello', undefined, true);
    assert.notEqual(plain, skipped);
    const file = {name: 'a.png', size: 10, lastModified: 1};
    assert.notEqual(
      mediaPressScope('', 'dev', 'chat@s.whatsapp.net', file, 'cap'),
      mediaPressScope('', 'dev', 'chat@s.whatsapp.net', file, 'cap', true),
    );
  });
});
