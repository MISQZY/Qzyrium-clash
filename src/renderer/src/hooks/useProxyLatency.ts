import { useEffect, useRef, useState } from 'react'
import { isProxyGroup, type ProxyNode } from '@shared/mihomo'
import { createLatencyTestPool, runLatencyTests } from '../lib/latency-tests'

const idleTesting = () => ({ groups: new Set<string>(), all: false, nodes: new Set<string>(), resultRevisions: new Map<string, number>() })

type TestSession = {
  controller: AbortController
  test: (name: string) => Promise<number>
  jobs: Map<string | null, Set<string>>
}

function lostTestTarget(
  jobs: TestSession['jobs'],
  proxies: Record<string, ProxyNode>
): boolean {
  const missingNodes = new Set<string>()
  for (const [group, nodes] of jobs) {
    if (group !== null && !Object.hasOwn(proxies, group)) return true
    for (const node of nodes) {
      if (!Object.hasOwn(proxies, node)) missingNodes.add(node)
    }
  }
  if (!missingNodes.size) return false
  // Live Mihomo groups can reference provider nodes that aren't top-level entries.
  for (const proxy of Object.values(proxies)) {
    if (isProxyGroup(proxy)) {
      for (const node of proxy.all) missingNodes.delete(node)
      if (!missingNodes.size) return false
    }
  }
  return true
}

export function useProxyLatency(options: {
  running: boolean
  profileId?: string
  proxies: Record<string, ProxyNode>
  delays?: Record<string, number>
  onUpdateDelays?: (delays: Record<string, number>) => void
  concurrency: number
}) {
  const [localDelays, setLocalDelays] = useState<Record<string, number>>({})
  const [testing, setTesting] = useState(idleTesting)
  const pending = useRef<TestSession | null>(null)
  const publish = useRef(options.onUpdateDelays)
  publish.current = options.onUpdateDelays
  const concurrencyRef = useRef(options.concurrency)
  concurrencyRef.current = options.concurrency
  const profileRef = useRef(options.profileId)

  useEffect(() => {
    if (!options.running) {
      pending.current?.controller.abort()
      pending.current = null
      setTesting(idleTesting())
    }
  }, [options.running])

  useEffect(() => {
    const profileChanged = profileRef.current !== options.profileId
    profileRef.current = options.profileId
    const session = pending.current
    // Starting the idle core replaces the cached catalog with live metadata.
    // Keep the first probe when its targets still exist in the same profile.
    if (profileChanged || (session && lostTestTarget(session.jobs, options.proxies))) {
      session?.controller.abort()
      pending.current = null
      setTesting(idleTesting())
    }
  }, [options.profileId, options.proxies])

  useEffect(() => {
    return () => {
      pending.current?.controller.abort()
      pending.current = null
    }
  }, [])

  const actionsRef = useRef<{
    testGroup: (group: string, nodes: string[]) => Promise<void>
    testAll: (nodes: string[]) => Promise<void>
  } | null>(null)

  if (!actionsRef.current) {
    const updateTesting = (session: TestSession, completedNodes?: string[]) => {
      const groups = new Set<string>()
      for (const group of session.jobs.keys()) {
        if (group !== null) groups.add(group)
      }
      const nodes = new Set<string>()
      for (const jobNodes of session.jobs.values()) {
        for (const node of jobNodes) nodes.add(node)
      }
      const all = session.jobs.has(null)
      setTesting(previous => {
        const resultRevisions = completedNodes ? new Map(previous.resultRevisions) : previous.resultRevisions
        for (const node of completedNodes ?? []) resultRevisions.set(node, (resultRevisions.get(node) ?? 0) + 1)
        return { groups, all, nodes, resultRevisions }
      })
    }

    const test = async (nodes: string[], group: string | null) => {
      if (!window.api || !nodes.length) return
      const concurrency = concurrencyRef.current
      if (!pending.current) {
        const controller = new AbortController()
        pending.current = {
          controller, jobs: new Map(),
          test: createLatencyTestPool({ concurrency, signal: controller.signal,
            test: name => window.api.mihomo.testDelay(name) })
        }
      }
      const session = pending.current
      if (session.jobs.has(group) || session.jobs.has(null) || (group === null && session.jobs.size)) return
      const remaining = new Set(nodes)
      session.jobs.set(group, remaining)
      updateTesting(session)
      try {
        await runLatencyTests(nodes, {
          concurrency, signal: session.controller.signal,
          test: session.test,
          publish: updates => {
            if (publish.current) publish.current(updates)
            else setLocalDelays(previous => ({ ...previous, ...updates }))
            const completedNodes = Object.keys(updates)
            for (const name of completedNodes) remaining.delete(name)
            updateTesting(session, completedNodes)
          }
        })
      } finally {
        if (pending.current === session) {
          session.jobs.delete(group)
          updateTesting(session)
          if (!session.jobs.size) pending.current = null
        }
      }
    }

    actionsRef.current = {
      testGroup: (group: string, nodes: string[]) => test(nodes, group),
      testAll: (nodes: string[]) => test(nodes, null)
    }
  }

  return { delays: options.delays ?? localDelays, testingNodes: testing.nodes, testingGroups: testing.groups, testingAll: testing.all,
    resultRevisions: testing.resultRevisions, testGroup: actionsRef.current.testGroup, testAll: actionsRef.current.testAll }
}
