// HTML/CSS-drawn mockup of the real product inbox (landing PR4,
// spec D-L2): NO images — chat list, assignment states, and the
// conversation pane are divs/text mirroring the actual UI identity
// (sidebar tokens, bubble-in/out, chat canvas wallpaper). Renders
// correctly in dark+light (theme tokens) and AR RTL / EN LTR
// (logical layout via flex + dir inherited from <html>).
import {CheckCheck, MessageSquare, Paperclip, Search, Send, Smile, StickyNote} from 'lucide-react';
import type {LandingCopy} from './landing-copy';
import {cn} from '@/lib/utils';
import {PRODUCT} from '@/lib/product';

const avatarTones = [
  'bg-emerald-600/80 text-white',
  'bg-sky-600/80 text-white',
  'bg-amber-600/80 text-white',
  'bg-rose-600/80 text-white',
];

const stateTones: Record<string, string> = {
  mine: 'bg-accent text-accent-foreground',
  waiting: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  open: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  closed: 'bg-muted text-muted-foreground',
};

function initials(name: string): string {
  return name.trim().slice(0, 1).toUpperCase();
}

export function InboxMockup({mock}: {mock: LandingCopy['mock']}) {
  return (
    <div
      aria-hidden="true"
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-2xl shadow-black/20 select-none"
    >
      {/* Window chrome */}
      <div className="flex items-center gap-2 border-b border-border bg-sidebar px-4 py-2.5">
        <span className="size-2.5 rounded-full bg-destructive/70" />
        <span className="size-2.5 rounded-full bg-amber-400/80" />
        <span className="size-2.5 rounded-full bg-emerald-500/80" />
        <span className="ms-3 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <MessageSquare className="size-3.5 text-primary" />
          {PRODUCT.nameEn} · {PRODUCT.nameAr}
        </span>
      </div>

      <div className="flex flex-col sm:flex-row">
        {/* Chat list */}
        <div className="w-full shrink-0 border-b border-border bg-sidebar sm:w-[46%] sm:border-b-0 sm:border-e">
          <div className="px-3 pt-3">
            <div className="flex items-center gap-2 rounded-full bg-muted px-3 py-1.5 text-xs text-muted-foreground">
              <Search className="size-3.5 shrink-0" />
              <span className="truncate">{mock.search}</span>
            </div>
            <div className="mt-3 flex gap-1 text-[11px] font-medium">
              {mock.tabs.map((tab, i) => (
                <span
                  key={tab}
                  className={cn(
                    'rounded-full px-2.5 py-1 whitespace-nowrap',
                    i === 1 ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
                  )}
                >
                  {tab}
                  {i === 0 && <span className="ms-1 rounded-full bg-destructive px-1 text-[10px] text-white">1</span>}
                </span>
              ))}
            </div>
          </div>
          <ul className="mt-2 pb-2">
            {mock.chats.map((chat, i) => (
              <li
                key={chat.name}
                className={cn('flex items-start gap-2.5 px-3 py-2.5', i === 0 && 'bg-sidebar-accent')}
              >
                <span
                  className={cn(
                    'flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-bold',
                    avatarTones[i % avatarTones.length],
                  )}
                >
                  {initials(chat.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[13px] font-semibold text-foreground">{chat.name}</span>
                    <span className={cn('shrink-0 text-[11px]', chat.unread ? 'font-bold text-primary' : 'text-muted-foreground')}>
                      {chat.time}
                    </span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-muted-foreground">{chat.snippet}</span>
                    {chat.unread ? (
                      <span className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
                        {chat.unread}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      'mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold',
                      stateTones[chat.stateKind],
                    )}
                  >
                    {chat.state}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        {/* Conversation */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2.5 border-b border-border bg-sidebar px-3 py-2.5">
            <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-bold', avatarTones[0])}>
              {initials(mock.headerName)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold text-foreground">{mock.headerName}</span>
              <span className="block truncate text-[11px] text-muted-foreground">{mock.headerSub}</span>
            </span>
            <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold', stateTones.mine)}>
              {mock.assignedTo}
            </span>
          </div>

          <div className="wa-wallpaper flex flex-1 flex-col gap-2 px-3 py-3">
            {mock.bubbles.map((bubble, i) =>
              bubble.from === 'note' ? (
                <div
                  key={i}
                  className="mx-auto flex max-w-[92%] items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200"
                >
                  <StickyNote className="mt-0.5 size-3 shrink-0" />
                  <span>{bubble.text}</span>
                </div>
              ) : (
                <div
                  key={i}
                  className={cn(
                    'max-w-[85%] rounded-lg px-2.5 py-1.5 text-[12.5px] leading-relaxed shadow-sm',
                    bubble.from === 'out'
                      ? 'self-end rounded-ee-none bg-bubble-out text-foreground'
                      : 'self-start rounded-es-none bg-bubble-in text-foreground',
                  )}
                >
                  <span>{bubble.text}</span>
                  <span className="ms-2 inline-flex translate-y-0.5 items-center gap-0.5 text-[10px] text-muted-foreground">
                    {bubble.time}
                    {bubble.from === 'out' && <CheckCheck className="size-3.5 text-sky-500" />}
                  </span>
                </div>
              ),
            )}
          </div>

          <div className="flex items-center gap-2 bg-sidebar px-3 py-2.5">
            <Smile className="size-5 shrink-0 text-muted-foreground" />
            <Paperclip className="size-4.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate rounded-full bg-muted px-3 py-2 text-xs text-muted-foreground">
              {mock.composer}
            </span>
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Send className="size-4 rtl:-scale-x-100" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
