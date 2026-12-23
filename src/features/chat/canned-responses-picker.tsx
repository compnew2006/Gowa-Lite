import {useEffect, useRef, useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import type {CannedResponse} from '@/api/types';
import {listCannedResponses} from '@/api/client';

import {useI18n} from '@/lib/i18n';

/**
 * Track A2: canned responses picker in the composer.
 *
 * The picker itself is presentational: it receives the responses and filters
 * them locally by title or body. The query lives in `useCannedResponses`
 * (shared key below) so the composer (via message-view) and the Settings
 * form read the same cache — deleting a response in Settings invalidates
 * this key, so it disappears from the composer immediately.
 */
export const CANNED_RESPONSES_QUERY_KEY = ['canned-responses'] as const;

export function useCannedResponses(options?: {enabled?: boolean}) {
  return useQuery({
    queryKey: CANNED_RESPONSES_QUERY_KEY,
    queryFn: listCannedResponses,
    enabled: options?.enabled ?? true,
  });
}

/**
 * Case-insensitive substring match against title or body. An empty query
 * returns everything, in list order. Pure, so it is unit-tested directly.
 */
export function filterCannedResponses(
  responses: CannedResponse[],
  query: string,
): CannedResponse[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return responses;
  return responses.filter(
    (response) =>
      response.title.toLowerCase().includes(needle) ||
      response.body.toLowerCase().includes(needle),
  );
}

export function CannedResponsesPicker({
  responses,
  onSelect,
  onClose,
}: {
  responses: CannedResponse[];
  onSelect: (body: string) => void;
  onClose: () => void;
}) {
  const {t} = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const filtered = filterCannedResponses(responses, query);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      // The toggle button owns its own open/close; a mousedown on it must not
      // also fire onClose, or the toggle's click would re-open the picker.
      if (target instanceof Element && target.closest('[data-canned-toggle]')) {
        return;
      }
      if (ref.current && target && !ref.current.contains(target)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      data-testid="canned-responses-picker"
      role="dialog"
      aria-label={t.chats.cannedResponsesTitle}
      className="surface-pop surface-pop-start absolute bottom-full start-0 mb-2 max-h-72 w-[320px] max-w-full overflow-y-auto rounded-2xl border border-border bg-card p-2 shadow-pop"
    >
      <input
        type="text"
        data-testid="canned-responses-search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onMouseDown={(event) => event.stopPropagation()}
        placeholder={t.chats.cannedResponsesSearchPlaceholder}
        aria-label={t.chats.cannedResponsesSearchPlaceholder}
        className="mb-1 h-9 w-full rounded-lg border border-border bg-transparent px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
      />
      {filtered.length === 0 ? (
        <p
          data-testid="canned-responses-empty"
          className="px-2 py-3 text-center text-xs text-muted-foreground"
        >
          {t.chats.cannedResponsesEmpty}
        </p>
      ) : (
        <ul className="stagger-children flex flex-col divide-y divide-border/60">
          {filtered.map((response) => (
            <li key={response.id}>
              <button
                type="button"
                data-testid={`canned-response-option-${response.id}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(response.body)}
                className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-start motion-control hover:bg-secondary"
              >
                <span className="text-xs font-semibold text-foreground">{response.title}</span>
                <span className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                  {response.body}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
