export function GlobeLoadingPlaceholder({ standalone = false }: { standalone?: boolean }) {
  const content = (
    <div className="globe-loading-shell" role="status" aria-label="Loading globe">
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
