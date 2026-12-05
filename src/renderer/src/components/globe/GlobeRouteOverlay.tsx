import { memo, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { useTranslations } from '../../i18n'
import type { GlobeRoute } from '../../lib/globe'
import { groupProjectedEndpoints, layoutEndpointLabels, type ProjectedPoint, type ProjectedRoute, type RouteProjectionFrame, type Viewport } from '../../lib/cobe-globe'
import { measureGlobeLabel } from '../../lib/globe-palette'

interface GlobeRouteOverlayProps {
  routes: GlobeRoute[]; projected: ProjectedRoute[]; viewport: Viewport
  routeFrame: RefObject<RouteProjectionFrame>
  activeId: string | null; expandedId: string | null; linkedIds: string[]; family: string
  onPreview: (id: string) => void; onClearPreview: () => void; onToggleEndpoint: (ids: string[]) => void
}

export const GlobeRouteOverlay = memo(function GlobeRouteOverlay({ routes, projected, routeFrame, viewport, activeId, expandedId, linkedIds, family, onPreview, onClearPreview, onToggleEndpoint }: GlobeRouteOverlayProps) {
  const t = useTranslations('dashboard')
  const svgRef = useRef<SVGSVGElement>(null)
  const isGroupActive = linkedIds.length >= 2
  const containsActive = (ids: string[]) => linkedIds.some(id => ids.includes(id))
  const endpoints = useMemo(
    () => groupProjectedEndpoints(projected).sort((a, b) => a.point.depth - b.point.depth || a.id.localeCompare(b.id)),
    [projected]
  )
  const labels = useMemo(
    () => layoutEndpointLabels(endpoints, viewport, activeId, text => measureGlobeLabel(text, family)),
    [endpoints, viewport, activeId, family]
  )

  useLayoutEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const routePaths = Array.from(svg.querySelectorAll<SVGPathElement>('[data-route-path]'), node =>
      ({ node, id: node.dataset.routePath! }))
    const origins = Array.from(svg.querySelectorAll<SVGCircleElement>('[data-route-origin]'), node =>
      ({ node, id: node.dataset.routeOrigin! }))
    const markers = Array.from(svg.querySelectorAll<SVGGElement>('[data-route-endpoint]'), node =>
      ({ node, id: node.dataset.routeEndpoint!, circles: node.querySelectorAll('circle') }))
    const labelPositions = new Map(labels.map(({ endpoint, x, y, width, height }) => [
      endpoint.id, { dx: x - endpoint.point.x, dy: y + height / 2 - endpoint.point.y, width }
    ]))
    const labelNodes = Array.from(svg.querySelectorAll<SVGGElement>('[data-route-label]'), node =>
      ({ node, id: node.dataset.routeLabel!, text: node.querySelector('text')! }))
    const leaders = Array.from(svg.querySelectorAll<SVGPathElement>('[data-route-leader]'), node =>
      ({ node, id: node.dataset.routeLeader! }))

    const paint = (frame: ProjectedRoute[]) => {
      const byRoute = new Map<string, ProjectedRoute>()
      const destinations = new Map<string, ProjectedPoint>()
      for (const route of frame) {
        byRoute.set(route.id, route)
        if (route.endpoint?.visible && !destinations.has(route.locationKey)) {
          destinations.set(route.locationKey, route.endpoint)
        }
      }
      for (const { node, id } of routePaths) node.setAttribute('d', byRoute.get(id)?.path ?? '')
      for (const { node, id } of origins) {
        const point = byRoute.get(id)?.originPoint
        node.style.display = point?.visible ? '' : 'none'
        if (point?.visible) {
          node.setAttribute('cx', String(point.x))
          node.setAttribute('cy', String(point.y))
        }
      }
      for (const { node, id, circles } of markers) {
        const point = destinations.get(id)
        node.style.display = point ? '' : 'none'
        if (!point) continue
        const x = String(point.x), y = String(point.y)
        for (const circle of circles) {
          circle.setAttribute('cx', x)
          circle.setAttribute('cy', y)
        }
      }
      for (const { node, id, text } of labelNodes) {
        const point = destinations.get(id)
        node.style.display = point ? '' : 'none'
        if (!point) continue
        const { dx, dy } = labelPositions.get(id)!
        text.setAttribute('x', String(point.x + dx + 3))
        text.setAttribute('y', String(point.y + dy))
      }
      for (const { node, id } of leaders) {
        const point = destinations.get(id)
        const { dx, dy, width } = labelPositions.get(id)!
        node.setAttribute('d', point ? `M${point.x},${point.y} L${point.x + dx + (dx < 0 ? width : 0)},${point.y + dy}` : '')
      }
    }

    const frame = routeFrame.current
    frame.paint = paint
    // A React commit can use an older snapshot than the most recent canvas frame.
    paint(frame.routes)
    return () => { frame.paint = undefined }
  }, [labels, linkedIds, projected, routeFrame])

  return (
    <svg ref={svgRef} className="globe-route-layer" width="100%" height="100%" aria-label={t('networkMap')}>
      {/* Keep the base path nodes in geographic group order as the camera moves. */}
      {projected.map((route) => {
        return (
          <g key={route.id} className="globe-route-group cursor-pointer">
            {/* Solid curve drawing gracefully from origin to endpoint */}
            <path
              data-route-path={route.id}
              pathLength={100}
              className={`globe-route-track ${route.connecting ? 'is-connecting' : ''}`}
              style={{ stroke: route.color }}
            />
            {/* Flowing dashed path that fades in once route is established */}
            <path
              data-route-path={route.id}
              pathLength={100}
              className={`globe-route-dash ${route.connecting ? 'is-connecting' : ''}`}
              style={{ stroke: route.color }}
            />
            {/* Broad hit line for hovering and click-to-pin */}
            <path
              data-route-path={route.id}
              className="globe-route-hit"
              aria-label={routes.filter((item) => route.routeIds.includes(item.id)).map((item) => item.node).join(', ')}
              onPointerDown={(event) => event.stopPropagation()}
              onPointerEnter={() => onPreview(route.id)}
              onPointerLeave={() => onClearPreview()}
              onClick={(e) => {
                e.stopPropagation()
                onToggleEndpoint(route.routeIds)
              }}
            />
          </g>
        )
      })}
    
      {/* Active / hovered route overlay: drawn on top with fresh animation only for hovered route */}
      {projected
        .filter((route) => containsActive(route.routeIds))
        .map((route) => {
          const strokeColor = isGroupActive ? 'var(--warning)' : route.color
          return (
            <g key={`active-top-${route.id}`} className="globe-route-group pointer-events-none">
              <path
                data-route-path={route.id}
                pathLength={100}
                className={`globe-route-glow ${isGroupActive ? 'is-group-active' : ''}`}
                style={{ stroke: strokeColor }}
              />
              <path
                data-route-path={route.id}
                pathLength={100}
                className="globe-route-track is-active"
                style={{ stroke: strokeColor }}
              />
              <path
                data-route-path={route.id}
                pathLength={100}
                className={`globe-route-dash is-active ${isGroupActive ? 'is-group-active' : ''}`}
                style={{ stroke: strokeColor }}
              />
            </g>
          )
        })}
    
      {/* Shared origins are painted once. */}
      {(() => {
        const seenOrigins = new Set<string>()
        const routeById = new Map(routes.map((item) => [item.id, item]))
        return projected.filter((route) => {
          if (!route.originPoint?.visible) return false
          const key = `${Math.round(route.originPoint.x)},${Math.round(route.originPoint.y)}`
          if (seenOrigins.has(key)) return false
          seenOrigins.add(key)
          return true
        }).map((route) => (
          <circle key={`origin-${route.id}`} data-route-origin={route.id}
            r={2.5} className="globe-route-origin">
            <title>{routeById.get(route.id)?.fromLabel}</title>
          </circle>
        ))
      })()}
    
      {labels.map(({ endpoint, x, y, height }) =>
        (Math.abs(y + height / 2 - endpoint.point.y) > 1 || x < endpoint.point.x) && (
          <path key={`leader-${endpoint.id}`}
            data-route-leader={endpoint.id}
            className="globe-label-leader" style={{ stroke: endpoint.color }} />
        )
      )}
    
      {endpoints.map((endpoint) => {
        const isActive = containsActive(endpoint.routeIds)
        const isPinned = expandedId !== null && endpoint.routeIds.includes(expandedId)
        const markerColor = isActive && isGroupActive ? 'var(--warning)' : endpoint.color
        return (
          <g key={endpoint.id} className="globe-endpoint-group cursor-pointer" data-route-endpoint={endpoint.id}
            onPointerDown={(event) => event.stopPropagation()}
            onPointerEnter={() => onPreview(endpoint.routeIds[0])}
            onPointerLeave={() => onClearPreview()}
            onClick={(event) => { event.stopPropagation(); onToggleEndpoint(endpoint.routeIds) }}>
            <title>{routes.filter((route) => endpoint.routeIds.includes(route.id)).map((route) => route.node).join('\n')}</title>
            {isActive && <circle r={isPinned ? 7.5 : 6.5}
              className="globe-route-pulse" style={{ stroke: markerColor }} />}
            <circle
              r={isActive ? 5 : endpoint.routeIds.length > 1 ? 4.5 : 3.5}
              className="globe-route-endpoint" style={{ fill: markerColor }} />
          </g>
        )
      })}
    
      {/* Labels are the final SVG layer; near and selected locations paint last. */}
      {labels.map(({ endpoint, text }) => {
        const isActive = containsActive(endpoint.routeIds)
        return (
          <g key={`label-${endpoint.id}`} className="globe-endpoint-label" data-route-label={endpoint.id}
            role="button" tabIndex={0} aria-label={text}
            onFocus={() => onPreview(endpoint.routeIds[0])}
            onBlur={() => onClearPreview()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault(); event.stopPropagation(); onToggleEndpoint(endpoint.routeIds)
              }
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onPointerEnter={() => onPreview(endpoint.routeIds[0])}
            onPointerLeave={() => onClearPreview()}
            onClick={(event) => { event.stopPropagation(); onToggleEndpoint(endpoint.routeIds) }}>
            <title>{routes.filter((route) => endpoint.routeIds.includes(route.id)).map((route) => route.node).join('\n')}</title>
            <text dominantBaseline="central"
              className={`globe-endpoint-text ${isActive ? 'is-active' : ''} ${isActive && isGroupActive ? 'is-group-active' : ''}`}
              >{text}</text>
          </g>
        )
      })}
    </svg>
  )
})
