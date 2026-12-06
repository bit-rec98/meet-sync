import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMessages, useMessagingState } from './context';

/** The header link, with how many things wait: unread messages and requests to answer. */
export function MessagesLink() {
  const { t } = useTranslation();
  const { session, requests } = useMessages();
  const { unread } = useMessagingState(session);
  const waiting =
    Object.values(unread).reduce((sum, count) => sum + count, 0) + (requests?.incoming.length ?? 0);
  return (
    <Link to="/messages" className="text-sm font-medium text-link underline">
      {waiting > 0 ? t('nav.messagesWaiting', { count: waiting }) : t('nav.messages')}
    </Link>
  );
}
