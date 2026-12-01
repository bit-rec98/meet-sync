import { CHAT_MAX_LENGTH } from '@meet-sync/signaling-protocol';
import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button';
import type { ChatEntry, ChatSendResult } from './types';

type ChatPanelProps = {
  entries: ChatEntry[];
  onSend(text: string): ChatSendResult;
};

type Problem = Exclude<ChatSendResult, 'sent'> | null;

/**
 * The chat of a call. Messages go straight to the other browsers (end-to-end) and are never saved; the
 * panel says so. New messages are announced politely through the log.
 */
export function ChatPanel({ entries, onSend }: ChatPanelProps) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<Problem>(null);
  const inputId = useId();
  const noteId = useId();
  const problemId = useId();

  const time = (date: Date) =>
    new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' }).format(date);

  function send(): void {
    const result = onSend(draft);
    if (result === 'sent') {
      setDraft('');
      setProblem(null);
    } else {
      setProblem(result);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    send();
  }

  // Enter sends; Shift+Enter starts a new line, as in most chat applications.
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  }

  return (
    <section
      aria-labelledby="chat-title"
      className="mt-6 rounded-xl border border-control-edge p-4"
    >
      <h2 id="chat-title" className="text-lg font-semibold">
        {t('call.chat.title')}
      </h2>
      <p id={noteId} className="mt-1 text-sm text-ink-muted">
        {t('call.chat.notSaved')}
      </p>

      <ol
        role="log"
        aria-live="polite"
        aria-label={t('call.chat.messages')}
        className="mt-3 max-h-72 space-y-3 overflow-y-auto"
        tabIndex={0}
      >
        {entries.length === 0 ? (
          <li className="text-sm text-ink-muted">{t('call.chat.empty')}</li>
        ) : null}
        {entries.map((entry) => (
          <li key={entry.id}>
            <p className="text-sm">
              <span className="font-semibold">
                {entry.self ? t('call.chat.you') : entry.author}
              </span>{' '}
              <time dateTime={entry.at.toISOString()} className="text-ink-muted">
                {time(entry.at)}
              </time>
            </p>
            <p className="whitespace-pre-wrap break-words">{entry.text}</p>
            {entry.missedBy.length > 0 ? (
              <p className="text-sm text-ink-muted">
                {t('call.chat.notDelivered', { names: entry.missedBy.join(', ') })}
              </p>
            ) : null}
          </li>
        ))}
      </ol>

      <form onSubmit={handleSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1">
          <label htmlFor={inputId} className="text-sm font-medium">
            {t('call.chat.label')}
          </label>
          <textarea
            id={inputId}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            maxLength={CHAT_MAX_LENGTH}
            rows={2}
            aria-describedby={problem ? `${noteId} ${problemId}` : noteId}
            aria-invalid={problem === 'invalid' || undefined}
            className="mt-1 w-full resize-y rounded-lg border border-control-edge bg-field px-3 py-2"
          />
        </div>
        <Button type="submit">{t('call.chat.send')}</Button>
      </form>
      <p id={problemId} role="status" className="mt-1 min-h-5 text-sm text-danger-ink">
        {problem ? t(`call.chat.problems.${problem}`) : ''}
      </p>
    </section>
  );
}
