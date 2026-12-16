import axios, { AxiosInstance } from 'axios'
import WebSocket from 'ws'
import { EventEmitter } from 'events'
import {
  ConnectionsSnapshot,
  MihomoRule,
  ProxyNode
} from '@shared/mihomo'
import type { ProviderKind, ProviderSummary } from '@shared/mihomo'
import { LogEntry, MihomoVersion, TrafficStats } from '@shared/types'
import { logger } from '../utils/logger'
import { checkProxyServices } from './checkProxyServices'
import type { ServiceCheckTarget } from '@shared/service-check'

class ReconnectingStream {
  private ws: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private active = false

  constructor(
    private label: string,
    private buildUrl: () => string,
    private onMessage: (raw: WebSocket.RawData) => void
  ) {}

  start(): void {
    this.active = true
    if (this.ws) return

    const socket = new WebSocket(this.buildUrl())
    this.ws = socket

    socket.on('open', () => {
      if (this.ws !== socket) return
      this.reconnectAttempts = 0
    })

    socket.on('message', (data: WebSocket.RawData) => {
      if (this.ws !== socket || !this.active) return
      this.reconnectAttempts = 0
      this.onMessage(data)
    })

    socket.on('error', (err) => {
      logger.debug(`${this.label} WS error: ${err.message}`)
    })

    socket.on('close', () => {
      if (this.ws !== socket) return
      this.ws = null
      if (this.active) {
        if (this.timer) clearTimeout(this.timer)
        const backoffMs = Math.min(6000, 1000 * Math.pow(2, this.reconnectAttempts))
        this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 4)
        this.timer = setTimeout(() => {
          this.timer = null
          if (this.active) this.start()
        }, backoffMs)
        this.timer.unref?.()
      }
    })
  }

  private reconnectAttempts = 0

  stop(): void {
    this.active = false
    this.reconnectAttempts = 0
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.ws) {
      this.ws.terminate()
      this.ws = null
    }
  }
}

export class MihomoApiClient extends EventEmitter {
  private axiosInstance: AxiosInstance | null = null
  private providerProxyIndex?: { expiresAt: number; request: Promise<Map<string, string>> }
  private host: string
  private port: number
  private secret: string
  private currentLogLevel = 'info'

  private trafficStream = new ReconnectingStream(
    'Traffic',
    () => `ws://${this.host}:${this.port}/traffic${this.secret ? `?${new URLSearchParams({ token: this.secret })}` : ''}`,
    (data) => {
      try {
        const stats: TrafficStats = JSON.parse(data.toString())
        this.emit('traffic', stats)
      } catch {
        // ignore parse errors
      }
    }
  )

  private logsStream = new ReconnectingStream(
    'Logs',
    () => {
      const params = new URLSearchParams({ level: this.currentLogLevel })
      if (this.secret) params.set('token', this.secret)
      return `ws://${this.host}:${this.port}/logs?${params}`
    },
    (data) => {
      try {
        const parsed = JSON.parse(data.toString())
        const entry: LogEntry = {
          type: parsed.type || 'info',
          payload: parsed.payload || '',
          time: new Date().toISOString()
        }
        this.emit('log', entry)
      } catch {
        // ignore parse errors
      }
    }
  )

  constructor(host = '127.0.0.1', port = 9090, secret = '') {
    super()
    this.host = host
    this.port = port
    this.secret = secret
    this.reconfigure(host, port, secret)
  }

  reconfigure(host: string, port: number, secret: string): void {
    this.stopAllStreams()
    this.providerProxyIndex = undefined
    this.host = host
    this.port = port
    this.secret = secret

    this.axiosInstance = axios.create({
      baseURL: `http://${host}:${port}`,
      timeout: 10000,
      proxy: false,
      headers: {
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
        'Content-Type': 'application/json'
      }
    })
  }

  private get client(): AxiosInstance {
    if (!this.axiosInstance) {
      throw new Error('MihomoApiClient not initialized')
    }
    return this.axiosInstance
  }

  // --- REST Endpoints ---

  async getVersion(): Promise<MihomoVersion> {
    const res = await this.client.get<MihomoVersion>('/version')
    return res.data
  }

  async getConfigs(): Promise<Record<string, unknown>> {
    const res = await this.client.get<Record<string, unknown>>('/configs')
    return res.data
  }

  async patchConfigs(patch: Record<string, unknown>): Promise<void> {
    await this.client.patch('/configs', patch)
  }

  async reloadConfig(configPath: string, force = true): Promise<void> {
    await this.client.put(`/configs?force=${force}`, { path: configPath })
    this.providerProxyIndex = undefined
  }

  async getProxies(): Promise<Record<string, ProxyNode>> {
    const res = await this.client.get<{ proxies: Record<string, ProxyNode> }>('/proxies')
    return res.data.proxies || {}
  }

  async resolveHost(name: string): Promise<string[]> {
    try {
      const [aRes, aaaaRes] = await Promise.all([
        this.client.get<{ Answer?: { type: number; data: string }[] }>('/dns/query', { params: { name, type: 'A' } }).catch(() => null),
        this.client.get<{ Answer?: { type: number; data: string }[] }>('/dns/query', { params: { name, type: 'AAAA' } }).catch(() => null)
      ])
      const answers = [...(aRes?.data?.Answer ?? []), ...(aaaaRes?.data?.Answer ?? [])]
      return answers.filter((answer) => answer.type === 1 || answer.type === 28).map((answer) => answer.data)
    } catch {
      return []
    }
  }

  async getProviders(kind: ProviderKind, signal?: AbortSignal): Promise<ProviderSummary[]> {
    const { data } = await this.client.get<{ providers?: Record<string, {
      vehicleType?: string; updatedAt?: string; ruleCount?: number; proxies?: unknown[]
    }> }>(`/providers/${kind}`, signal ? { signal } : undefined)
    // Only metadata crosses IPC: provider payloads can be large and contain private configuration.
    return Object.entries(data.providers ?? {}).map(([name, provider]) => ({
      name, vehicleType: provider.vehicleType ?? 'Unknown', updatedAt: provider.updatedAt,
      itemCount: kind === 'rules' ? provider.ruleCount ?? 0 : provider.proxies?.length ?? 0
    }))
  }

  async updateProvider(kind: ProviderKind, name: string, signal?: AbortSignal): Promise<void> {
    await this.client.put(`/providers/${kind}/${encodeURIComponent(name)}`, undefined, {
      timeout: 60_000,
      ...(signal ? { signal } : {})
    })
    if (kind === 'proxies') this.providerProxyIndex = undefined
  }

  private getProviderProxyIndex(client: AxiosInstance): Promise<Map<string, string>> {
    const now = Date.now()
    const cached = this.providerProxyIndex
    if (cached && cached.expiresAt > now) return cached.request

    // Share one lookup across a burst of node tests. Retain only names.
    const request = client.get<{ providers?: Record<string, { proxies?: Array<{ name: string }> }> }>('/providers/proxies')
      .then(({ data }) => {
        const names = new Map<string, string>()
        for (const [providerName, provider] of Object.entries(data.providers ?? {})) {
          for (const proxy of provider.proxies ?? []) {
            if (!names.has(proxy.name)) names.set(proxy.name, providerName)
          }
        }
        return names
      }).catch(error => {
        if (this.providerProxyIndex?.request === request) this.providerProxyIndex = undefined
        throw error
      })
    this.providerProxyIndex = { expiresAt: now + 10_000, request }
    return request
  }

  async selectProxy(groupName: string, proxyName: string): Promise<void> {
    await this.client.put(`/proxies/${encodeURIComponent(groupName)}`, {
      name: proxyName
    })
  }

  async testProxyDelay(
    proxyName: string,
    url = 'https://www.gstatic.com/generate_204',
    timeout = 5000
  ): Promise<number> {
    const client = this.client
    const name = encodeURIComponent(proxyName)
    const options = { params: { url, timeout }, timeout: timeout + 1000 }
    try {
      const { data } = await client.get<{ delay: number }>(`/proxies/${name}/delay`, options)
      return data.delay
    } catch (error) {
      if (!axios.isAxiosError(error) || error.response?.status !== 404 || client !== this.client) throw error
      const provider = (await this.getProviderProxyIndex(client)).get(proxyName)
      if (provider === undefined) throw error
      const { data } = await client.get<{ delay: number }>(
        `/providers/proxies/${encodeURIComponent(provider)}/${name}/healthcheck`, options)
      return data.delay
    }
  }

  async getRules(): Promise<MihomoRule[]> {
    const res = await this.client.get<{ rules: MihomoRule[] }>('/rules')
    return res.data.rules || []
  }

  checkProxyServices(name: string, targets: ServiceCheckTarget[], concurrency?: number) {
    return checkProxyServices(this.client, name, targets, undefined, concurrency)
  }

  async getConnections(): Promise<ConnectionsSnapshot> {
    const res = await this.client.get<Omit<ConnectionsSnapshot, 'connections'> & {
      connections: ConnectionsSnapshot['connections'] | null
    }>('/connections')
    // The core can return null when there are no active connections.
    return { ...res.data, connections: res.data.connections ?? [] }
  }

  async closeConnection(id: string): Promise<void> {
    await this.client.delete(`/connections/${encodeURIComponent(id)}`)
  }

  async closeAllConnections(): Promise<void> {
    await this.client.delete('/connections')
  }

  // --- WebSocket Streaming ---

  startTrafficStream(): void {
    this.trafficStream.start()
  }

  stopTrafficStream(): void {
    this.trafficStream.stop()
  }

  startLogStream(level = 'info'): void {
    this.currentLogLevel = level
    this.logsStream.start()
  }

  stopLogStream(): void {
    this.logsStream.stop()
  }

  stopAllStreams(): void {
    this.stopTrafficStream()
    this.stopLogStream()
  }
}
