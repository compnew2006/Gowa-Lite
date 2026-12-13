import './dialog-focus-dom.ts';
import assert from 'node:assert/strict';
import {afterEach, beforeEach, describe, it} from 'node:test';
import React, {act, createElement as el} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {
  DatePicker,
  parseISODate,
  toISODate,
} from '../src/components/ui/date-picker.tsx';

/**
 * Regression cover for the platform-admin expiry field.
 *
 * The field used to be a native `<input type="date">`, whose picker is a
 * browser-chrome popup that only opens from the calendar indicator on the
 * edge of the field — clicking the field itself did nothing visible. The
 * in-app DatePicker opens its calendar on a click anywhere in the field.
 *
 * No JSX here: tsx does not parse JSX in .ts test files, and the `npm
 * test` glob only matches `*.test.ts`.
 */

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function render(element: React.ReactElement) {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    container?.remove();
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
  });
}

function flushTimers() {
  return act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

function trigger(): HTMLButtonElement {
  const node = document.querySelector('[data-testid="date-picker-trigger"]');
  assert.ok(node instanceof HTMLButtonElement, 'trigger renders');
  return node;
}

function panel(): HTMLElement | null {
  return document.querySelector('[data-testid="date-picker-panel"]');
}

function dayButton(day: number): HTMLButtonElement {
  const buttons = Array.from(
    document.querySelectorAll('[data-testid="date-picker-day"]'),
  ) as HTMLButtonElement[];
  const found = buttons.find((button) => button.textContent === String(day));
  assert.ok(found, `day ${day} renders`);
  return found;
}

beforeEach(() => {
  document.body.innerHTML = '';
  root = null;
  container = null;
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
});

describe('parseISODate / toISODate', () => {
  it('round-trips a date without a timezone shift', () => {
    const date = parseISODate('2026-12-31');
    assert.ok(date instanceof Date, 'parses');
    assert.equal(date.getFullYear(), 2026);
    assert.equal(date.getMonth(), 11);
    assert.equal(date.getDate(), 31);
    assert.equal(toISODate(date), '2026-12-31');
  });

  it('rejects empty and malformed values', () => {
    assert.equal(parseISODate(''), null);
    assert.equal(parseISODate('2026/12/31'), null);
    assert.equal(parseISODate('2026-13-01'), null);
    assert.equal(parseISODate('2026-02-31'), null);
  });
});

describe('DatePicker', () => {
  it('shows the placeholder and no calendar until the field is clicked', async () => {
    await render(el(DatePicker, {value: '', onChange: () => {}}));
    assert.equal(panel(), null, 'calendar is closed initially');
    assert.match(trigger().textContent ?? '', /اختر التاريخ/);

    act(() => {
      trigger().click();
    });
    await flushTimers();
    assert.ok(panel(), 'calendar opens on click');
  });

  it('shows the selected date on the trigger', async () => {
    await render(el(DatePicker, {value: '2026-12-31', onChange: () => {}}));
    assert.match(trigger().textContent ?? '', /2026/);
  });

  it('reports the picked day as YYYY-MM-DD and closes', async () => {
    let value: string | null = null;
    await render(
      el(DatePicker, {
        value: '2026-12-31',
        onChange: (next: string) => {
          value = next;
        },
      }),
    );
    act(() => {
      trigger().click();
    });
    await flushTimers();
    act(() => {
      dayButton(15).click();
    });
    await flushTimers();
    assert.equal(value, '2026-12-15', 'onChange carries the ISO date');
    assert.equal(panel(), null, 'calendar closes after picking');
  });

  it('clears the value', async () => {
    let value: string | null = '2026-12-31';
    await render(
      el(DatePicker, {
        value: '2026-12-31',
        onChange: (next: string) => {
          value = next;
        },
      }),
    );
    act(() => {
      trigger().click();
    });
    await flushTimers();
    const clear = document.querySelector('[data-testid="date-picker-clear"]');
    assert.ok(clear instanceof HTMLButtonElement, 'clear button renders');
    act(() => {
      clear.click();
    });
    await flushTimers();
    assert.equal(value, '', 'clear empties the value');
  });

  it('moves between months and closes on Escape', async () => {
    await render(el(DatePicker, {value: '2026-12-15', onChange: () => {}}));
    act(() => {
      trigger().click();
    });
    await flushTimers();
    const monthLabel = () => panel()?.querySelector('span')?.textContent ?? '';
    assert.match(monthLabel(), /2026/);

    const next = document.querySelector('[data-testid="date-picker-next-month"]');
    assert.ok(next instanceof HTMLButtonElement, 'next month button renders');
    act(() => {
      next.click();
    });
    await flushTimers();
    assert.notEqual(monthLabel(), '', 'still shows a month');

    act(() => {
      document.dispatchEvent(
        new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}),
      );
    });
    await flushTimers();
    assert.equal(panel(), null, 'Escape closes the calendar');
  });
});
