import { useTranslation } from 'react-i18next';
import { ButtonLink } from '../components/ButtonLink';
import { usePageTitle } from '../components/usePageTitle';

export function NotFoundPage() {
  const { t } = useTranslation();
  usePageTitle(t('notFound.title'));

  return (
    <section className="mt-12">
      <h1 className="text-2xl font-semibold">{t('notFound.title')}</h1>
      <p className="mt-2 text-ink-muted">{t('notFound.description')}</p>
      <ButtonLink to="/" variant="secondary" className="mt-4">
        {t('notFound.backHome')}
      </ButtonLink>
    </section>
  );
}
