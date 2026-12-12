// jsdom global setup for the PR21 misc-unavailable tests.
//
// Imported FIRST by misc-unavailable.test.ts so a DOM exists before any
// component module is evaluated (ES imports run before the importing
// module's body). Same setup as
// tests/create-device-dialog-embedded-dom.ts, including the
// ResizeObserver stub and the React act environment flag. The
// WebSocket stub keeps wsClient.sync() (called by SetupPage after a
// successful setup) from throwing in jsdom, where the mock server
// 404s the /auth/ws-ticket call before any socket is constructed;
// wsClient.stop() in the test teardown clears the reconnect timer.
import {JSDOM} from 'jsdom';

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

const {window} = dom;
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = window;
globals.document = window.document;
// Node 21+ ships a getter-only global `navigator`; define it explicitly.
Object.defineProperty(globalThis, 'navigator', {
  value: window.navigator,
  configurable: true,
  writable: true,
});
for (const key of [
  'HTMLElement',
  'Element',
  'Node',
  'DocumentFragment',
  'Text',
  'HTMLInputElement',
  'HTMLButtonElement',
  'HTMLDivElement',
  'HTMLSelectElement',
  'Event',
  'CustomEvent',
  'KeyboardEvent',
  'MouseEvent',
  'FocusEvent',
  'PointerEvent',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'MutationObserver',
] as const) {
  globals[key] = (window as unknown as Record<string, unknown>)[key];
}
// jsdom has no ResizeObserver; a no-op stub keeps page renders working.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globals.ResizeObserver = ResizeObserverStub;
// jsdom has no WebSocket; SetupPage calls wsClient.sync() after a
// successful setup, and the mock server 404s the ticket call before a
// socket is constructed — but the stub keeps the reference safe.
class WebSocketStub {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly readyState = 0;
  constructor(
    public readonly url: string | URL,
    public readonly protocols?: string | string[],
  ) {}
  send(): void {}
  close(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}
globals.WebSocket = WebSocketStub;
(globalThis as unknown as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

export {dom};
