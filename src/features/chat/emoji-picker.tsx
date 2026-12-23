import {useEffect, useRef} from 'react';
import {useI18n} from '@/lib/i18n';

export type EmojiCategoryKey = 'faces' | 'hands' | 'hearts' | 'work' | 'food' | 'symbols';

export interface EmojiCategory {
  key: EmojiCategoryKey;
  emojis: string[];
}

/**
 * Built-in mini emoji grid (track A1 v1): ~100 common emojis in 6
 * categories. No search, no skin tones, zero new dependencies — the full
 * picker (search + emoji-mart, lazy-loaded) is a v2 decision if agents ask
 * for it. Exported so tests can assert the grid's shape.
 */
export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    key: 'faces',
    emojis: [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😍',
      '😘', '😎', '🤩', '🥳', '😢', '😭', '😡', '🤔', '🙄', '😴',
    ],
  },
  {
    key: 'hands',
    emojis: [
      '👍', '👎', '👏', '🙌', '🙏', '🤝', '✌️', '🤞', '👌', '💪',
      '👊', '✋', '🤚', '👋', '🖐️', '👇',
    ],
  },
  {
    key: 'hearts',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔',
      '💕', '💖',
    ],
  },
  {
    key: 'work',
    emojis: [
      '💼', '📋', '📅', '📞', '📧', '💻', '📱', '🖥️', '⌨️', '🖨️',
      '📊', '📈', '📉', '🗂️', '📁', '✏️',
    ],
  },
  {
    key: 'food',
    emojis: [
      '🍕', '🍔', '🍟', '🌭', '🍿', '🍩', '🍪', '🎂', '🍰', '☕',
      '🧃', '🥤', '🍎', '🍇', '🍓', '🥑',
    ],
  },
  {
    key: 'symbols',
    emojis: [
      '✅', '❌', '⭐', '🌟', '✨', '🔥', '💡', '🎉', '🎊', '🎁',
      '📣', '🔔', '⚠️', '❓', '❗', '💯', '🔴', '🟢', '🔵', '➡️',
    ],
  },
];

export function EmojiPicker({
  onSelect,
  onClose,
}: {
  onSelect: (emoji: string) => void;
  onClose: () => void;
}) {
  const {t} = useI18n();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      // The toggle button owns its own open/close; a mousedown on it must not
      // also fire onClose, or the toggle's click would re-open the picker.
      if (
        target instanceof Element &&
        target.closest('[data-emoji-toggle]')
      ) {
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

  const labels = t.chats.emojiPickerCategories;

  return (
    <div
      ref={ref}
      data-testid="emoji-picker"
      role="dialog"
      aria-label={t.chats.emojiPickerTitle}
      className="surface-pop surface-pop-start absolute bottom-full start-0 mb-2 max-h-72 w-[320px] max-w-full overflow-y-auto rounded-2xl border border-border bg-card p-2 shadow-pop"
    >
      {EMOJI_CATEGORIES.map((category) => (
        <section key={category.key} aria-label={labels[category.key]}>
          <h3 className="px-1 pb-1 pt-1.5 text-xs font-semibold text-muted-foreground">
            {labels[category.key]}
          </h3>
          <div className="stagger-children grid grid-cols-8 gap-0.5">
            {category.emojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                data-testid={`emoji-option-${emoji}`}
                aria-label={emoji}
                title={emoji}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(emoji)}
                className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-lg motion-control hover:scale-110 hover:bg-secondary"
              >
                {emoji}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
