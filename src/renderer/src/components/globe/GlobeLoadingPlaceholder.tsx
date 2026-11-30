import { useTranslations } from '../../i18n'

export function GlobeLoadingPlaceholder({ standalone = false }: { standalone?: boolean }) {
  const t = useTranslations('dashboard')
  const content = (
    <div className="globe-loading-shell" role="status" aria-label={t('globeLoading')}>
      <div className="globe-loading-sphere">
        <span className="globe-loading-orbit" />
        <span className="globe-loading-orbit is-secondary" />
      </div>
    </div>
  )

  if (!standalone) return content

  return (
    <div className="connection-globe">
      {content}
    </div>
  )
}
