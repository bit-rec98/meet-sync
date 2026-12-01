import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { BlockToggle } from '../blocks/BlockToggle';
import { useBlocks } from '../blocks/useBlocks';
import { Alert } from '../components/Alert';
import { Button } from '../components/Button';
import { usePageTitle } from '../components/usePageTitle';
import { describeLoadFailure } from '../meetings/meetingErrors';
import { useMeetingText } from '../meetings/useMeetingText';

/** The people the user blocked, with a way to unblock each. */
export function BlockedPage() {
  const { t } = useTranslation();
  const text = useMeetingText();
  const { state, reload, unblock } = useBlocks();
  const [notice, setNotice] = useState<string | null>(null);
  usePageTitle(t('blocks.title'));

  return (
    <section aria-labelledby="blocked-title" className="mt-6">
      <Link to="/" className="text-sm font-medium text-link underline">
        {t('meeting.back')}
      </Link>
      <h1 id="blocked-title" className="mt-3 text-2xl font-semibold">
        {t('blocks.title')}
      </h1>
      <p className="mt-2 max-w-2xl text-ink-muted">{t('blocks.intro')}</p>
      {notice ? <Alert variant="info">{notice}</Alert> : null}

      {state.status === 'loading' ? (
        <p role="status" className="mt-6 text-ink-muted">
          {t('common.loading')}
        </p>
      ) : state.status === 'error' ? (
        <div className="mt-6">
          <Alert variant="error">{t(`errors.${describeLoadFailure(state.error)}`)}</Alert>
          <Button variant="secondary" className="mt-3" onClick={reload}>
            {t('common.retry')}
          </Button>
        </div>
      ) : state.data.length === 0 ? (
        <p className="mt-6">{t('blocks.none')}</p>
      ) : (
        <ul className="mt-6 divide-y divide-edge rounded-xl border border-edge bg-surface/90">
          {state.data.map((person) => (
            <li
              key={person.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <span>
                <span className="block font-medium">{person.displayName}</span>
                <span className="block text-sm text-ink-muted">
                  {t('blocks.blockedOn', { date: text.dateTime(person.blockedAt, 'short') })}
                </span>
              </span>
              <BlockToggle
                name={person.displayName}
                blocked
                onBlock={() => undefined}
                onUnblock={async () => {
                  await unblock(person.id);
                  setNotice(t('blocks.notices.unblocked', { name: person.displayName }));
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
