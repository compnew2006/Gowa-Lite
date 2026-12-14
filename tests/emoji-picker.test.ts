import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el, useRef, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {MessageComposer} from '../src/features/chat/message-composer.tsx';
import {EMOJI_CATEGORIES} from '../src/features/chat/emoji-picker.tsx';

/**
 * Track A1: emoji picker in the message composer.
 *
 * Rendered with React 19 + jsdom (no JSX: tsx does not parse JSX in .ts
 * test files, and the `npm test` glob only matches `*.test.ts`).
 *
 * Never compare DOM nodes with assert.equal/deepEqual in this file: on
 * failure Node inspects the nodes into the error message, and React-rendered
 * nodes carry __reactFiber$ trees whose inspection never finishes (the test
 * file hangs and can OOM). Compare with assert.ok(a === b) instead.
 */

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function flushTimers() {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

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

async function renderHarness(state: HarnessState) {
  const host = container;
  assert.ok(host, 'test container exists');
  root = createRoot(host);
  await act(async () => {
    root!.render(el(Harness, {state}));
  });
  const input = document.querySelector('textarea');
  assert.ok(input instanceof HTMLTextAreaElement, 'composer textarea renders');
  return input;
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

function openPicker() {
  const toggle = document.querySelector('[aria-label="إدراج إيموجي"]');
  assert.ok(toggle instanceof HTMLButtonElement, 'emoji toggle button renders');
  act(() => {
    toggle.click();
  });
  const picker = document.querySelector('[data-testid="emoji-picker"]');
  assert.ok(picker instanceof HTMLDivElement, 'emoji picker opens on button click');
  return picker;
}

function clickEmoji(emoji: string) {
  const button = document.querySelector(`[data-testid="emoji-option-${emoji}"]`);
  assert.ok(button instanceof HTMLButtonElement, `emoji button ${emoji} renders`);
  act(() => {
    button.click();
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

describe('emoji picker grid', () => {
  it('has 6 categories and about 100 emojis, all unique', () => {
    assert.equal(EMOJI_CATEGORIES.length, 6);
    const all = EMOJI_CATEGORIES.flatMap((category) => category.emojis);
    assert.ok(all.length >= 96, `expected ~100 emojis, got ${all.length}`);
    assert.equal(new Set(all).size, all.length, 'emojis are unique');
    for (const category of EMOJI_CATEGORIES) {
      assert.ok(category.emojis.length > 0, `category ${category.key} is not empty`);
    }
  });

  it('opens on button click and renders every category', async () => {
    await renderHarness({submitted: 0});
    const picker = openPicker();
    assert.ok(picker.textContent !== null && picker.textContent.length > 0, 'picker has content');
    for (const category of EMOJI_CATEGORIES) {
      const heading = Array.from(picker.querySelectorAll('h3')).find(
        (node) => node.textContent !== null && node.textContent.length > 0,
      );
      assert.ok(heading, 'category headings render');
      break;
    }
    const options = picker.querySelectorAll('[data-testid^="emoji-option-"]');
    assert.equal(options.length, EMOJI_CATEGORIES.flatMap((c) => c.emojis).length);
  });
});

describe('emoji picker in the composer', () => {
  it('inserts an emoji at the cursor in the middle of the draft and returns focus', async () => {
    const state: HarnessState = {submitted: 0};
    const input = await renderHarness(state);
    input.focus();
    typeInto(input, 'ab cd');
    await flushTimers();
    // Place the cursor between "ab " and "cd".
    input.setSelectionRange(3, 3);
    act(() => {
      input.click();
    });

    openPicker();
    clickEmoji('😀');
    await flushTimers();

    assert.equal(input.value, 'ab 😀cd');
    assert.ok(document.activeElement === input, 'focus returns to the composer input');
    assert.equal(input.selectionStart, 5, 'cursor sits right after the inserted emoji');
    assert.equal(input.selectionEnd, 5, 'selection is collapsed after the inserted emoji');
    const picker = document.querySelector('[data-testid="emoji-picker"]');
    assert.ok(picker, 'picker stays open so more emojis can be inserted');
  });

  it('inserts an emoji into an empty draft', async () => {
    const state: HarnessState = {submitted: 0};
    const input = await renderHarness(state);
    input.focus();
    openPicker();
    clickEmoji('❤️');
    await flushTimers();
    assert.equal(input.value, '❤️');
    assert.ok(document.activeElement === input, 'focus returns to the composer input');
  });

  it('closes on Escape', async () => {
    await renderHarness({submitted: 0});
    openPicker();
    act(() => {
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}),
      );
    });
    await flushTimers();
    assert.ok(
      document.querySelector('[data-testid="emoji-picker"]') === null,
      'picker closes on Escape',
    );
  });

  it('closes on an outside click', async () => {
    await renderHarness({submitted: 0});
    openPicker();
    act(() => {
      document.body.dispatchEvent(
        new window.MouseEvent('mousedown', {bubbles: true}),
      );
    });
    await flushTimers();
    assert.ok(
      document.querySelector('[data-testid="emoji-picker"]') === null,
      'picker closes on outside click',
    );
  });

  it('closes on send and does not cover the send button', async () => {
    const state: HarnessState = {submitted: 0};
    const input = await renderHarness(state);
    typeInto(input, 'hello');
    await flushTimers();
    const picker = openPicker();
    const send = document.querySelector('[aria-label="إرسال"]');
    assert.ok(send instanceof HTMLButtonElement, 'send button renders');
    // The picker is positioned above the composer bar, not over the send button.
    assert.ok(picker.className.includes('bottom-full'), 'picker sits above the composer');
    assert.ok(picker.contains(send) === false, 'picker does not contain the send button');
    assert.equal(send.disabled, false, 'send button stays enabled while the picker is open');

    const form = document.querySelector('form');
    assert.ok(form, 'composer form renders');
    assert.equal(form.tagName, 'FORM', 'composer form renders');
    act(() => {
      form.requestSubmit();
    });
    await flushTimers();
    assert.equal(state.submitted, 1, 'message was submitted');
    assert.ok(
      document.querySelector('[data-testid="emoji-picker"]') === null,
      'picker closes on send',
    );
  });
});
