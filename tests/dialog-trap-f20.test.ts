import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {Dialog} from '../src/components/ui/dialog.tsx';

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let confirmAnswer = false;
let confirmCalls = 0;

function Harness() {
  const [open, setOpen] = useState(false);
  return el(
    'div',
    {},
    el('button', {id: 'open-btn', type: 'button', onClick: () => setOpen(true)}, 'Open'),
    el(Dialog, {
      open,
      onOpenChange: setOpen,
      title: 'Test dialog',
      children: [
        el('input', {key: 'f', id: 'field', defaultValue: ''}),
        el('button', {key: 's', id: 'save-btn', type: 'button'}, 'Save'),
      ],
    }),
  );
}

async function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(el(Harness)));
  const opener = document.querySelector<HTMLButtonElement>('#open-btn')!;
  opener.focus();
  await act(async () => opener.click());
  await act(async () => new Promise((r) => setTimeout(r, 10)));
}

function keydown(key: string, shiftKey = false) {
  return act(async () => {
    window.dispatchEvent(new window.KeyboardEvent('keydown', {key, shiftKey, bubbles: true, cancelable: true}));
  });
}

beforeEach(() => {
  confirmAnswer = false;
  confirmCalls = 0;
  window.confirm = () => {
    confirmCalls += 1;
    return confirmAnswer;
  };
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('F-20 dialog focus trap + dirty confirm', () => {
  it('Tab wraps from last to first and Shift+Tab from first to last', async () => {
    await render();
    const field = document.querySelector<HTMLInputElement>('#field')!;
    const save = document.querySelector<HTMLButtonElement>('#save-btn')!;
    save.focus();
    await keydown('Tab');
    // First focusable is the header close button; focus must stay inside.
    const panel = document.querySelector('[role="dialog"]')!;
    assert.ok(panel.contains(document.activeElement), 'focus trapped inside dialog');
    assert.ok(document.activeElement !== save, 'wrapped past the last element');
    const first = document.activeElement as HTMLElement;
    await keydown('Tab', true);
    assert.ok(document.activeElement === save, 'Shift+Tab from first wraps to last');
    assert.ok(first !== save);
    assert.ok(field);
  });

  it('backdrop click with unsaved edits asks; declining keeps the dialog', async () => {
    await render();
    const field = document.querySelector<HTMLInputElement>('#field')!;
    await act(async () => {
      field.focus();
      field.value = 'typed';
      field.dispatchEvent(new window.Event('input', {bubbles: true}));
    });
    const backdrop = document.querySelector('[role="dialog"]')!;
    await act(async () => backdrop.dispatchEvent(new window.MouseEvent('click', {bubbles: true})));
    assert.equal(confirmCalls, 1);
    assert.ok(document.querySelector('#field'), 'dialog stays open when discard declined');
    confirmAnswer = true;
    await act(async () => backdrop.dispatchEvent(new window.MouseEvent('click', {bubbles: true})));
    assert.equal(document.querySelector('#field'), null, 'dialog closes when discard confirmed');
  });

  it('clean dialog closes on Escape without asking, focus returns to opener', async () => {
    await render();
    await keydown('Escape');
    assert.equal(confirmCalls, 0);
    assert.equal(document.querySelector('#field'), null);
    assert.ok(document.activeElement === document.querySelector('#open-btn'), 'focus returns');
  });
});
