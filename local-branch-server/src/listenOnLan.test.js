import { EventEmitter } from 'node:events'
import http from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { listenOnLan } from './listenOnLan.js'

const get = (host, port) =>
  new Promise((resolve, reject) => {
    http.get({ host, port }, (response) => resolve(response.resume().statusCode)).on('error', reject)
  })

describe('listenOnLan', () => {
  it('answers on both IPv4 and IPv6 when opened to the LAN', async () => {
    const server = http.createServer((_request, response) => response.end('ok'))
    await new Promise((resolve) => listenOnLan(server, 0, '0.0.0.0', resolve))
    const { port, family } = server.address()
    expect(await get('127.0.0.1', port)).toBe(200)
    if (family === 'IPv6') expect(await get('::1', port)).toBe(200)
    await new Promise((resolve) => server.close(resolve))
  })

  it('keeps a local-only server local', () => {
    const server = { listen: vi.fn() }
    const ready = () => {}
    listenOnLan(server, 4780, '127.0.0.1', ready)
    expect(server.listen).toHaveBeenCalledWith(4780, '127.0.0.1', ready)
  })

  it('falls back to IPv4 when the computer has no IPv6', () => {
    const server = Object.assign(new EventEmitter(), { listen: vi.fn() })
    const ready = vi.fn()
    listenOnLan(server, 4780, '0.0.0.0', ready)
    server.emit('error', Object.assign(new Error('no ipv6'), { code: 'EAFNOSUPPORT' }))
    expect(server.listen).toHaveBeenLastCalledWith(4780, '0.0.0.0', ready)
    listenOnLan(server, 4780, '0.0.0.0', ready)
    expect(() => server.emit('error', Object.assign(new Error('busy'), { code: 'EADDRINUSE' }))).toThrow('busy')
  })
})
