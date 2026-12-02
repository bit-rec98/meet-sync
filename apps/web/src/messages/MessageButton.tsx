import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/Alert';
import { Button } from '../components/Button';
import { ButtonLink } from '../components/ButtonLink';
import { ConfirmPanel } from '../components/ConfirmPanel';
import type { MessagePerson } from '../api/messagesApi';
import { useOptionalMessages } from './context';
import { describeRequestFailure, type MessageErrorKey } from './errors';

/** Write to a contact, answer their request, or ask (after explaining what that means). */
export function MessageButton({ person }: { person: MessagePerson }) {
  const { t } = useTranslation();
  const messages = useOptionalMessages();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<MessageErrorKey | null>(null);
  if (!messages?.requests) return null;
  const { requests, ask } = messages;
  const name = person.displayName;
  const includes = (people: MessagePerson[]) => people.some((item) => item.id === person.id);

  if (includes(requests.contacts)) {
    return (
      <ButtonLink
        to={`/messages/${encodeURIComponent(person.id)}`}
        variant="secondary"
        aria-label={t('messages.writeLabel', { name })}
      >
        {t('messages.write')}
      </ButtonLink>
    );
  }
  if (includes(requests.incoming)) {
    return (
      <ButtonLink
        to="/messages"
        variant="secondary"
        aria-label={t('messages.answerLabel', { name })}
      >
        {t('messages.answer')}
      </ButtonLink>
    );
  }
  if (includes(requests.outgoing)) {
    return <span className="self-center text-sm text-ink-muted">{t('messages.asked')}</span>;
  }

  async function confirm(): Promise<void> {
    setPending(true);
    setError(null);
    try {
      await ask(person.id);
      setConfirming(false);
    } catch (failure) {
      setError(describeRequestFailure(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-end gap-2">
      <Button
        variant="secondary"
        aria-label={t('messages.writeLabel', { name })}
        aria-expanded={confirming}
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        {t('messages.write')}
      </Button>
      {confirming ? (
        <ConfirmPanel
          title={t('messages.confirm.title', { name })}
          body={`${t('messages.confirm.body')} ${t('messages.ipNote')}`}
          confirmLabel={t('messages.confirm.yes')}
          cancelLabel={t('messages.confirm.no')}
          pending={pending}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirming(false)}
        >
          {error ? <Alert variant="error">{t(`messages.errors.${error}`)}</Alert> : null}
        </ConfirmPanel>
      ) : null}
    </span>
  );
}
