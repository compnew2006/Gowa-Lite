import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el, useRef, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import type {AxiosResponse} from 'axios';
import {http} from '../src/lib/http.ts';
import type {CannedResponse} from '../src/api/types.ts';
import {MessageComposer} from '../src/features/chat/message-composer.tsx';
import {
  CannedResponsesPicker,
  filterCannedResponses,
} from '../src/features/chat/canned-responses-picker.tsx';
import {CannedResponsesForm} from '../src/features/settings/canned-responses-form.tsx';

/**
 * Track A2: canned responses picker in the composer + Settings management.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in .ts
 * test files, and the `npm test` glob only matches `*.test.ts`).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and React-rendered
 * nodes carry __reactFiber$ trees whose inspection never finishes (the test
 * file hangs and can OOM). Compare with assert.ok(a === b) instead.
 *
 * Rendering twice in one test leaked the first React root/QueryClient and
 * hung the runner (trap hit during B1) — render() below unmounts any
 * previous root and clears the client first, and each test renders once.
 */

const SAMPLE: CannedResponse[] = [
  {id: 1, title: 'تحية صباحية', body: 'صباح الخير، أهلًا بك في مكتبة الأركان.', created_by: 1, created_by_name: 'المدير', created_at: '2026-11-29T07:00:00.000Z', updated_at: '2026-11-29T07:00:00.000Z'},
  {id: 2, title: 'أسعار الطباعة', body: 'سعر الطباعة 10 ريال للصفحة.', created_by: 1, created_by_name: 'المدير', created_at: '2026-11-29T07:01:00.000Z', updated_at: '2026-11-29T07:01:00.000Z'},
  {id: 3, title: 'مواعيد العمل', body: 'نفتح السبت إلى الخميس 8 صباحًا حتى 3 عصرًا.', created_by: 1, created_by_name: 'المدير', created_at: '2026-11-29T07:02:00.000Z', updated_at: '2026-11-29T07:02:00.000Z'},
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient | null = null;

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {queries: {staleTime: 0, retry: false, gcTime: 0}},
  });
}

async function render(element: React.ReactElement) {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    queryClient?.clear();
    container?.remove();
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = makeQueryClient();
  const tree = el(QueryClientProvider, {client: queryClient}, element);
  await act(async () => {
    root!.render(tree);
  });
}

function flushTimers() {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  root = null;
  container = null;
  queryClient = null;
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  queryClient?.clear();
  queryClient = null;
  container?.remove();
  container = null;
});

describe('filterCannedResponses', () => {
  it('returns everything on an empty query', () => {
    assert.equal(filterCannedResponses(SAMPLE, '').length, 3);
    assert.equal(filterCannedResponses(SAMPLE, '   ').length, 3);
  });

  it('matches a title substring', () => {
    const found = filterCannedResponses(SAMPLE, 'أسعار');
    assert.equal(found.length, 1);
    assert.equal(found[0].id, 2);
  });

  it('matches the body text too', () => {
    const found = filterCannedResponses(SAMPLE, '10 ريال');
    assert.equal(found.length, 1);
    assert.equal(found[0].id, 2);
  });

  it('is case-insensitive and trims the query', () => {
    const found = filterCannedResponses(SAMPLE, '  مواعيد  ');
    assert.equal(found.length, 1);
    assert.equal(found[0].id, 3);
  });

  it('returns nothing when nothing matches', () => {
    assert.equal(filterCannedResponses(SAMPLE, 'لا يوجد').length, 0);
  });
});

describe('CannedResponsesPicker', () => {
  it('lists responses and inserts the full body on click', async () => {
    let selected: string | null = null;
    await render(
      el(CannedResponsesPicker, {
        responses: SAMPLE,
        onSelect: (body: string) => {
          selected = body;
        },
        onClose: () => {},
      }),
    );
    const picker = document.querySelector('[data-testid="canned-responses-picker"]');
    assert.ok(picker instanceof HTMLDivElement, 'picker renders');
    assert.equal(
      picker.querySelectorAll('[data-testid^="canned-response-option-"]').length,
      3,
      'all responses listed',
    );
    const option = document.querySelector('[data-testid="canned-response-option-2"]');
    assert.ok(option instanceof HTMLButtonElement, 'response option renders');
    act(() => {
      option.click();
    });
    assert.equal(selected, 'سعر الطباعة 10 ريال للصفحة.', 'full body passed to onSelect');
  });

  it('filters as you type in the search box', async () => {
    await render(
      el(CannedResponsesPicker, {responses: SAMPLE, onSelect: () => {}, onClose: () => {}}),
    );
    const search = document.querySelector('[data-testid="canned-responses-search"]');
    assert.ok(search instanceof HTMLInputElement, 'search input renders');
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    )?.set;
    assert.ok(setter, 'native input value setter exists');
    act(() => {
      setter.call(search, 'تحية');
      search.dispatchEvent(new window.Event('input', {bubbles: true}));
    });
    await flushTimers();
    const options = document.querySelectorAll('[data-testid^="canned-response-option-"]');
    assert.equal(options.length, 1, 'search filters to the one matching response');
    assert.ok(
      document.querySelector('[data-testid="canned-response-option-1"]') !== null,
      'matching response stays visible',
    );
  });

  it('shows the empty state when there are no responses', async () => {
    await render(
      el(CannedResponsesPicker, {responses: [], onSelect: () => {}, onClose: () => {}}),
    );
    assert.ok(
      document.querySelector('[data-testid="canned-responses-empty"]') !== null,
      'empty state renders',
    );
  });

  it('closes on Escape', async () => {
    let closed = 0;
    await render(
      el(CannedResponsesPicker, {
        responses: SAMPLE,
        onSelect: () => {},
        onClose: () => {
          closed += 1;
        },
      }),
    );
    act(() => {
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}),
      );
    });
    await flushTimers();
    assert.equal(closed, 1, 'onClose fires on Escape');
  });
});

describe('canned responses in the composer', () => {
  interface HarnessState {
    submitted: number;
  }

  function Harness({state}: {state: HarnessState}) {
    const [draft, setDraft] = useState('');
    const inputRef = useRef<HTMLTextAreaElement>(null);
    return el(MessageComposer, {
      inputRef,
      deviceDisplayName: 'Test device',
      isDeviceReady: true,
      canWrite: true,
      canSchedule: false,
      cannedResponses: SAMPLE,
      draft,
      attachment: null,
      replyingTo: null,
      isSending: false,
      onDraftChange: (value: string) => setDraft(value),
      onAttachmentChange: () => {},
      onCancelReply: () => {},
      onOpenSchedule: () => {},
      onSubmit: (event: React.FormEvent) => {
        event.preventDefault();
        state.submitted += 1;
      },
    });
  }

  function typeInto(input: HTMLTextAreaElement, nextValue: string) {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    )?.set;
    assert.ok(setter, 'native input value setter exists');
    act(() => {
      setter.call(input, nextValue);
      input.dispatchEvent(new window.Event('input', {bubbles: true}));
    });
  }

  function openCannedPicker() {
    const toggle = document.querySelector('[aria-label="ردود جاهزة"]');
    assert.ok(toggle instanceof HTMLButtonElement, 'canned toggle button renders');
    act(() => {
      toggle.click();
    });
    const picker = document.querySelector('[data-testid="canned-responses-picker"]');
    assert.ok(picker instanceof HTMLDivElement, 'canned picker opens on button click');
    return picker;
  }

  it('inserts the full response body at the cursor in the middle of the draft', async () => {
    const state: HarnessState = {submitted: 0};
    await render(el(Harness, {state}));
    const input = document.querySelector('textarea');
    assert.ok(input instanceof HTMLTextAreaElement, 'composer textarea renders');
    input.focus();
    typeInto(input, 'ab cd');
    await flushTimers();
    input.setSelectionRange(3, 3);
    act(() => {
      input.click();
    });

    openCannedPicker();
    const option = document.querySelector('[data-testid="canned-response-option-2"]');
    assert.ok(option instanceof HTMLButtonElement, 'response option renders');
    act(() => {
      option.click();
    });
    await flushTimers();

    assert.equal(input.value, 'ab سعر الطباعة 10 ريال للصفحة.cd');
    assert.ok(document.activeElement === input, 'focus returns to the composer input');
    assert.ok(
      document.querySelector('[data-testid="canned-responses-picker"]') === null,
      'picker closes after inserting one response',
    );
  });

  it('closes the canned picker on send without losing the draft', async () => {
    const state: HarnessState = {submitted: 0};
    await render(el(Harness, {state}));
    const input = document.querySelector('textarea');
    assert.ok(input instanceof HTMLTextAreaElement, 'composer textarea renders');
    typeInto(input, 'hello');
    await flushTimers();
    const picker = openCannedPicker();
    const send = document.querySelector('[aria-label="إرسال"]');
    assert.ok(send instanceof HTMLButtonElement, 'send button renders');
    assert.ok(picker.className.includes('bottom-full'), 'picker sits above the composer');
    assert.ok(picker.contains(send) === false, 'picker does not contain the send button');
    assert.equal(send.disabled, false, 'send button stays enabled while the picker is open');

    const form = document.querySelector('form');
    assert.ok(form, 'composer form renders');
    act(() => {
      form.requestSubmit();
    });
    await flushTimers();
    assert.equal(state.submitted, 1, 'message was submitted');
    assert.ok(
      document.querySelector('[data-testid="canned-responses-picker"]') === null,
      'picker closes on send',
    );
  });

  it('opening the canned picker closes the emoji picker and vice versa', async () => {
    const state: HarnessState = {submitted: 0};
    await render(el(Harness, {state}));
    const emojiToggle = document.querySelector('[aria-label="إدراج إيموجي"]');
    assert.ok(emojiToggle instanceof HTMLButtonElement, 'emoji toggle renders');
    act(() => {
      emojiToggle.click();
    });
    assert.ok(
      document.querySelector('[data-testid="emoji-picker"]') !== null,
      'emoji picker opens',
    );
    openCannedPicker();
    assert.ok(
      document.querySelector('[data-testid="emoji-picker"]') === null,
      'emoji picker closes when the canned picker opens',
    );
    act(() => {
      emojiToggle.click();
    });
    assert.ok(
      document.querySelector('[data-testid="canned-responses-picker"]') === null,
      'canned picker closes when the emoji picker opens',
    );
  });
});

describe('CannedResponsesForm in Settings', () => {
  // The form talks to the API through src/lib/http (axios). Stub the
  // instance methods with an in-memory store so the form can be tested
  // without a server; restore the originals after each test.
  let fakeStore: CannedResponse[];
  let getCalls = 0;
  const originals = {
    get: http.get,
    post: http.post,
    put: http.put,
    delete: http.delete,
  };

  function envelope(results: unknown) {
    return {data: {code: 'SUCCESS', message: 'ok', results}} as unknown as AxiosResponse;
  }

  beforeEach(() => {
    fakeStore = SAMPLE.map((row) => ({...row}));
    getCalls = 0;
    http.get = (async () => {
      getCalls += 1;
      return envelope(fakeStore.map((row) => ({...row})));
    }) as unknown as typeof http.get;
    http.post = (async (_url: string, body?: {title?: string; body?: string}) => {
      const nextId = Math.max(0, ...fakeStore.map((row) => row.id)) + 1;
      const created: CannedResponse = {
        id: nextId,
        title: body?.title ?? '',
        body: body?.body ?? '',
        created_by: 1,
        created_by_name: 'المدير',
        created_at: '2026-11-29T08:00:00.000Z',
        updated_at: '2026-11-29T08:00:00.000Z',
      };
      fakeStore.push(created);
      return envelope(created);
    }) as unknown as typeof http.post;
    http.put = (async (url: string, body?: {title?: string; body?: string}) => {
      const id = Number(url.split('/').pop());
      const row = fakeStore.find((item) => item.id === id);
      assert.ok(row, 'updated row exists in the fake store');
      if (body?.title !== undefined) row.title = body.title;
      if (body?.body !== undefined) row.body = body.body;
      return envelope({...row});
    }) as unknown as typeof http.put;
    http.delete = (async (url: string) => {
      const id = Number(url.split('/').pop());
      fakeStore = fakeStore.filter((item) => item.id !== id);
      return envelope({id});
    }) as unknown as typeof http.delete;
  });

  afterEach(() => {
    http.get = originals.get;
    http.post = originals.post;
    http.put = originals.put;
    http.delete = originals.delete;
  });

  async function waitForList() {
    for (let attempt = 0; attempt < 20; attempt++) {
      await flushTimers();
      if (document.querySelector('[data-testid="canned-response-item-1"]')) return;
    }
    assert.fail('settings list did not render');
  }

  function setInputValue(testid: string, value: string) {
    const field = document.querySelector(`[data-testid="${testid}"]`);
    assert.ok(
      field instanceof window.HTMLInputElement || field instanceof window.HTMLTextAreaElement,
      `${testid} renders`,
    );
    const proto =
      field instanceof window.HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    assert.ok(setter, 'native value setter exists');
    act(() => {
      setter.call(field, value);
      field.dispatchEvent(new window.Event('input', {bubbles: true}));
    });
  }

  it('lists responses, adds a new one, and the list refreshes', async () => {
    await render(el(CannedResponsesForm, {canWrite: true}));
    await waitForList();
    assert.equal(
      document.querySelectorAll('[data-testid^="canned-response-item-"]').length,
      3,
      'three responses listed',
    );

    setInputValue('canned-response-title-input', 'عنوان جديد');
    setInputValue('canned-response-body-input', 'نص رد جديد كامل.');
    const addBtn = document.querySelector('[data-testid="canned-response-add-btn"]');
    assert.ok(addBtn instanceof HTMLButtonElement, 'add button renders');
    act(() => {
      addBtn.click();
    });
    await flushTimers();
    await flushTimers();
    assert.ok(
      document.querySelector('[data-testid="canned-response-item-4"]') !== null,
      'new response appears in the list',
    );
    assert.ok(
      (document.querySelector('[data-testid="canned-response-item-4"]')?.textContent ?? '').includes(
        'نص رد جديد كامل.',
      ),
      'new response body shown in full',
    );
  });

  it('edits a response title in place', async () => {
    await render(el(CannedResponsesForm, {canWrite: true}));
    await waitForList();
    const editBtn = document.querySelector('[data-testid="canned-response-edit-2"]');
    assert.ok(editBtn instanceof HTMLButtonElement, 'edit button renders');
    act(() => {
      editBtn.click();
    });
    await flushTimers();
    setInputValue('canned-response-title-input', 'أسعار الطباعة والتصوير');
    const saveBtn = document.querySelector('[data-testid="canned-response-save-btn"]');
    assert.ok(saveBtn instanceof HTMLButtonElement, 'save button renders in edit mode');
    act(() => {
      saveBtn.click();
    });
    await flushTimers();
    await flushTimers();
    assert.ok(
      (document.querySelector('[data-testid="canned-response-item-2"]')?.textContent ?? '').includes(
        'أسعار الطباعة والتصوير',
      ),
      'edited title shown in the list',
    );
  });

  it('deletes a response through the confirm dialog and invalidates the shared query key', async () => {
    await render(el(CannedResponsesForm, {canWrite: true}));
    await waitForList();
    const callsBefore = getCalls;
    const deleteBtn = document.querySelector('[data-testid="canned-response-delete-2"]');
    assert.ok(deleteBtn instanceof HTMLButtonElement, 'delete button renders');
    act(() => {
      deleteBtn.click();
    });
    await flushTimers();
    const confirmBtn = document.querySelector('[data-testid="canned-response-confirm-delete-btn"]');
    assert.ok(confirmBtn instanceof HTMLButtonElement, 'delete confirm dialog renders');
    act(() => {
      confirmBtn.click();
    });
    await flushTimers();
    await flushTimers();
    assert.ok(
      document.querySelector('[data-testid="canned-response-item-2"]') === null,
      'deleted response leaves the list',
    );
    // The delete mutation invalidates ['canned-responses'] — the same key
    // the composer picker reads — so the composer refetches and the deleted
    // response disappears there immediately.
    assert.ok(getCalls > callsBefore, 'list refetched after delete (shared query key invalidated)');
  });

  it('is read-only without settings:write (no add/edit/delete controls)', async () => {
    await render(el(CannedResponsesForm, {canWrite: false}));
    await waitForList();
    assert.equal(
      document.querySelectorAll('[data-testid^="canned-response-item-"]').length,
      3,
      'list still visible read-only',
    );
    assert.ok(
      document.querySelector('[data-testid="canned-response-add-btn"]') === null,
      'no add button without write permission',
    );
    assert.ok(
      document.querySelector('[data-testid="canned-response-edit-1"]') === null,
      'no edit button without write permission',
    );
    assert.ok(
      document.querySelector('[data-testid="canned-response-delete-1"]') === null,
      'no delete button without write permission',
    );
  });
});
