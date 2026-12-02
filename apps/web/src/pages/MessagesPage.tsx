import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import type { IncomingRequest } from '../api/messagesApi';
import { BlockToggle } from '../blocks/BlockToggle';
import { useBlocks } from '../blocks/useBlocks';
import { Alert } from '../components/Alert';
import { Button } from '../components/Button';
import { ButtonLink } from '../components/ButtonLink';
import { usePageTitle } from '../components/usePageTitle';
import { Conversation } from '../messages/Conversation';
import { useMessages, useMessagingState } from '../messages/context';
import { describeRequestFailure, type MessageErrorKey } from '../messages/errors';

const LIST = 'mt-3 divide-y divide-edge rounded-xl border border-edge bg-surface/90';
const ROW = 'flex flex-wrap items-center justify-between gap-3 px-4 py-3';

/** Requests to answer, contacts, and the conversation with one of them (`/messages/:userId`). */
export function MessagesPage() {
  const { t } = useTranslation();
  const { userId } = useParams();
  const { session, requests, loadError, reload } = useMessages();
  const { connection, unread } = useMessagingState(session);
  const blocks = useBlocks();
  usePageTitle(t('messages.title'));
  const contact = requests?.contacts.find((person) => person.id === userId);

  return (
    <div className="mt-6">
      <ButtonLink to="/" variant="secondary">
        {t('meeting.back')}
      </ButtonLink>
      <h1 className="mt-4 text-2xl font-semibold">{t('messages.title')}</h1>

      {connection === 'elsewhere' ? (
        <Alert variant="info">
          {t('messages.elsewhere')}{' '}
          <button
            type="button"
            className="font-medium text-link underline"
            onClick={session.useHere}
          >
            {t('messages.useHere')}
          </button>
        </Alert>
      ) : connection === 'connecting' ? (
        <p role="status" className="mt-3 text-sm text-ink-muted">
          {t('messages.connecting')}
        </p>
      ) : null}

      {!requests ? (
        loadError ? (
          <>
            <Alert variant="error">{t('errors.loadFailed')}</Alert>
            <Button variant="secondary" className="mt-3" onClick={reload}>
              {t('common.retry')}
            </Button>
          </>
        ) : (
          <p role="status" className="mt-6 text-ink-muted">
            {t('common.loading')}
          </p>
        )
      ) : (
        <>
          {requests.incoming.length > 0 ? (
            <section aria-labelledby="incoming-title" className="mt-6">
              <h2 id="incoming-title" className="text-lg font-semibold">
                {t('messages.incoming')}
              </h2>
              <p className="mt-1 text-sm text-ink-muted">{t('messages.ipNote')}</p>
              <ul className={LIST}>
                {requests.incoming.map((person) => (
                  <RequestRow
                    key={person.id}
                    person={person}
                    onBlock={async () => {
                      await blocks.block(person.id);
                      reload();
                    }}
                  />
                ))}
              </ul>
            </section>
          ) : null}

          <section aria-labelledby="contacts-title" className="mt-6">
            <h2 id="contacts-title" className="text-lg font-semibold">
              {t('messages.contacts')}
            </h2>
            {requests.contacts.length === 0 ? (
              <p className="mt-2 text-ink-muted">{t('messages.noContacts')}</p>
            ) : (
              <ul className={LIST}>
                {requests.contacts.map((person) => (
                  <li key={person.id} className={ROW}>
                    <Link
                      to={`/messages/${encodeURIComponent(person.id)}`}
                      aria-current={person.id === userId ? 'page' : undefined}
                      className="font-medium text-link underline"
                    >
                      {person.displayName}
                      {unread[person.id]
                        ? ` (${t('messages.unread', { count: unread[person.id] })})`
                        : ''}
                    </Link>
                    {blocks.state.status === 'success' ? (
                      <BlockToggle
                        name={person.displayName}
                        blocked={blocks.blockedIds.has(person.id)}
                        onBlock={() => blocks.block(person.id)}
                        onUnblock={() => blocks.unblock(person.id)}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {contact ? (
            <Conversation
              key={contact.id}
              person={contact}
              blocked={blocks.blockedIds.has(contact.id)}
            />
          ) : userId ? (
            <p className="mt-6">{t('messages.notContact')}</p>
          ) : null}

          {requests.outgoing.length > 0 ? (
            <section aria-labelledby="outgoing-title" className="mt-6">
              <h2 id="outgoing-title" className="text-lg font-semibold">
                {t('messages.outgoing')}
              </h2>
              <p className="mt-1 text-sm text-ink-muted">{t('messages.outgoingNote')}</p>
              <ul className={LIST}>
                {requests.outgoing.map((person) => (
                  <li key={person.id} className={ROW}>
                    {person.displayName}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}

function RequestRow({
  person,
  onBlock,
}: {
  person: IncomingRequest;
  onBlock: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { accept, decline } = useMessages();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<MessageErrorKey | null>(null);
  const name = person.displayName;

  async function run(action: (id: string) => Promise<void>): Promise<void> {
    setPending(true);
    setError(null);
    try {
      await action(person.id);
    } catch (failure) {
      setError(describeRequestFailure(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <li className={ROW}>
      <span>
        <span className="block font-medium">{name}</span>
        {person.sharedMeetings.length > 0 ? (
          <span className="block text-sm text-ink-muted">
            {t('messages.shared', { titles: person.sharedMeetings.join(', ') })}
          </span>
        ) : null}
      </span>
      <span className="flex flex-wrap items-start gap-2">
        <Button
          pending={pending}
          aria-label={t('messages.acceptLabel', { name })}
          onClick={() => void run(accept)}
        >
          {t('messages.accept')}
        </Button>
        <Button
          variant="secondary"
          pending={pending}
          aria-label={t('messages.declineLabel', { name })}
          onClick={() => void run(decline)}
        >
          {t('messages.decline')}
        </Button>
        <BlockToggle name={name} blocked={false} onBlock={onBlock} onUnblock={() => undefined} />
      </span>
      {error ? <Alert variant="error">{t(`messages.errors.${error}`)}</Alert> : null}
    </li>
  );
}
