import { CHAT_MAX_LENGTH } from '@meet-sync/signaling-protocol';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { MessagePerson } from '../api/messagesApi';
import { Button } from '../components/Button';
import { useMessages, useMessagingState } from './context';

/** The messages with one person. Kept only in memory, and the page says so. */
export function Conversation({ person, blocked }: { person: MessagePerson; blocked: boolean }) {
  const { t, i18n } = useTranslation();
  const { session } = useMessages();
  const { conversations, connection, typing } = useMessagingState(session);
  const entries = conversations[person.id] ?? [];
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<'invalid' | 'too_fast' | null>(null);
  const inputId = useId();
  const logRef = useRef<HTMLOListElement>(null);
  const time = new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' });

  useEffect(() => {
    session.setActive(person.id);
    return () => session.setActive(null);
  }, [session, person.id]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [entries.length]);

  function send(): void {
    const result = session.send(person.id, draft);
    if (result === 'sent') setDraft('');
    setProblem(result === 'sent' ? null : result);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  }

  return (
    <section
      aria-labelledby="conversation-title"
      className="mt-4 rounded-xl border border-control-edge p-4"
    >
      <h2 id="conversation-title" className="text-lg font-semibold">
        {person.displayName}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{t('messages.notSaved')}</p>
      <ol
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label={t('messages.log', { name: person.displayName })}
        tabIndex={0}
        className="mt-3 max-h-96 space-y-3 overflow-y-auto"
      >
        {entries.length === 0 ? (
          <li className="text-sm text-ink-muted">{t('messages.empty')}</li>
        ) : null}
        {entries.map((entry) => (
          <li key={entry.id}>
            <p className="text-sm">
              <span className="font-semibold">
                {entry.self ? t('messages.you') : person.displayName}
              </span>{' '}
              <time dateTime={entry.at.toISOString()} className="text-ink-muted">
                {time.format(entry.at)}
              </time>
            </p>
            <p className="whitespace-pre-wrap break-words">{entry.text}</p>
            {entry.self ? (
              <p className="text-sm text-ink-muted">
                {t(`messages.status.${entry.status}`)}
                {entry.status === 'failed' ? (
                  <button
                    type="button"
                    className="ml-2 font-medium text-link underline"
                    onClick={() => session.resend(person.id, entry.id)}
                  >
                    {t('messages.resend')}
                  </button>
                ) : null}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      <p role="status" className="mt-2 min-h-5 text-sm text-ink-muted">
        {typing[person.id] ? t('messages.typing', { name: person.displayName }) : ''}
      </p>
      {blocked ? (
        <p className="mt-3 text-sm">{t('messages.blocked')}</p>
      ) : (
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <div className="flex-1">
            <label htmlFor={inputId} className="text-sm font-medium">
              {t('messages.label')}
            </label>
            <textarea
              id={inputId}
              value={draft}
              maxLength={CHAT_MAX_LENGTH}
              rows={2}
              onChange={(event) => {
                setDraft(event.target.value);
                if (event.target.value.trim() !== '') session.typing(person.id);
              }}
              onKeyDown={handleKeyDown}
              aria-describedby={`${inputId}-problem`}
              className="mt-1 w-full resize-y rounded-lg border border-control-edge bg-field px-3 py-2"
            />
          </div>
          <Button type="submit" disabled={connection !== 'online'}>
            {t('messages.send')}
          </Button>
        </form>
      )}
      <p id={`${inputId}-problem`} role="status" className="mt-1 min-h-5 text-sm text-danger-ink">
        {problem ? t(`messages.problems.${problem}`) : ''}
      </p>
    </section>
  );
}
