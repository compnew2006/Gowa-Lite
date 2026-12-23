import {useEffect, useRef, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import {useI18n} from '@/lib/i18n';
import {cn} from '@/lib/utils';

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  const {t} = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  // F-20: snapshot of the form fields as the dialog opened. Closing
  // (backdrop / X / Escape) with unsaved edits asks first instead of
  // silently throwing the form away. Programmatic closes (submit
  // success) call onOpenChange directly and never prompt.
  const initialFieldsRef = useRef<string | null>(null);
  const fieldSnapshot = () => {
    const panel = panelRef.current;
    if (!panel) return '';
    return Array.from(
      panel.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
        'input:not([type="file"]):not([type="hidden"]):not([type="search"]), textarea, select',
      ),
    )
      .map((field) =>
        field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')
          ? `${field.checked}`
          : field.value,
      )
      .join('\u0001');
  };
  const requestClose = () => {
    const initial = initialFieldsRef.current;
    if (initial !== null && fieldSnapshot() !== initial && !window.confirm(t.discardChangesConfirm)) {
      return;
    }
    onOpenChangeRef.current(false);
  };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  // Keep the latest onOpenChange without re-running the focus effect: callers
  // pass a fresh inline callback on every render (e.g. the user dialogs), and
  // re-running the effect would yank focus out of the field being typed in.
  // The effect below therefore depends only on `open`, and the Escape handler
  // always calls through this ref so it never goes stale.
  const onOpenChangeRef = useRef(onOpenChange);
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  });

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusTimer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      initialFieldsRef.current = fieldSnapshot();
      const autoFocused = panel.querySelector<HTMLElement>('[autofocus]');
      if (autoFocused) {
        autoFocused.focus();
      } else if (!panel.contains(document.activeElement)) {
        panel.focus();
      }
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        requestCloseRef.current();
        return;
      }
      // F-20 focus trap: Tab cycles inside the dialog (aria-modal
      // promises the page behind is inert; focus must agree).
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]):not([type="file"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true');
      if (focusables.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      initialFieldsRef.current = null;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={requestClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className={cn(
          'surface-pop relative w-full max-w-md rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-pop focus:outline-none',
          className,
        )}
        onClick={(event) => event.stopPropagation()}
      >
        {/* VIS-SEP-01: the header is separated from the body by a hairline
            on every dialog, like the card headers elsewhere. */}
        <div className="mb-4 flex items-start justify-between gap-4 border-b border-border pb-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold leading-snug text-foreground">{title}</h2>
            {description && (
              <p className="mt-1 text-sm text-muted-foreground">{description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label={t.close}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground motion-control hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
