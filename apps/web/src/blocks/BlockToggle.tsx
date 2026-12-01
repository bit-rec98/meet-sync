import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/Alert';
import { Button } from '../components/Button';
import { ConfirmPanel } from '../components/ConfirmPanel';
import type { ErrorTextKey } from '../forms/failure';
import { describeActionFailure } from '../meetings/meetingErrors';

type BlockToggleProps = {
  name: string;
  blocked: boolean;
  onBlock: () => Promise<void> | void;
  onUnblock: () => Promise<void> | void;
  /** In a call, the confirmation also says that only chat is hidden. */
  inCall?: boolean;
  /** Show "Blocked" next to Unblock; off where the state is already shown (a call tile). */
  showBadge?: boolean;
};

/**
 * Block someone (after confirming) or unblock them. The blocked person is never told, and the
 * texts say so. Unblocking needs no confirmation: it is undone just as easily.
 */
export function BlockToggle({
  name,
  blocked,
  onBlock,
  onUnblock,
  inCall = false,
  showBadge = true,
}: BlockToggleProps) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ErrorTextKey | null>(null);

  async function run(action: () => Promise<void> | void): Promise<void> {
    setPending(true);
    setError(null);
    try {
      await action();
      setConfirming(false);
    } catch (failure) {
      setError(describeActionFailure(failure));
    } finally {
      setPending(false);
    }
  }

  if (blocked) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {showBadge ? (
          <span className="text-sm text-ink-muted">{t('blocks.blockedBadge')}</span>
        ) : null}
        <Button
          variant="secondary"
          pending={pending}
          aria-label={t('blocks.unblockLabel', { name })}
          onClick={() => void run(onUnblock)}
        >
          {t('blocks.unblock')}
        </Button>
        {error ? <Alert variant="error">{t(`errors.${error}`)}</Alert> : null}
      </span>
    );
  }

  return (
    <span className="inline-flex flex-col items-end gap-2">
      <Button
        variant="secondary"
        aria-label={t('blocks.blockLabel', { name })}
        aria-expanded={confirming}
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        {t('blocks.block')}
      </Button>
      {confirming ? (
        <ConfirmPanel
          title={t('blocks.confirm.title', { name })}
          body={
            inCall
              ? `${t('blocks.confirm.body')} ${t('blocks.confirm.inCall')}`
              : t('blocks.confirm.body')
          }
          confirmLabel={t('blocks.confirm.yes')}
          cancelLabel={t('blocks.confirm.no')}
          pending={pending}
          onConfirm={() => void run(onBlock)}
          onCancel={() => setConfirming(false)}
        >
          {error ? <Alert variant="error">{t(`errors.${error}`)}</Alert> : null}
        </ConfirmPanel>
      ) : null}
    </span>
  );
}
