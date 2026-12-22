import { once } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { createServer } from '../../..'

async function createProxiedServer() {
  const target = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  onTestFinished(() => {
    for (const client of target.clients) client.terminate()
    target.close()
  })
  await once(target, 'listening')

  const parent = http.createServer((_req, res) => res.end('parent'))
  onTestFinished(() => {
    parent.closeAllConnections()
    parent.close()
  })
  parent.listen(0, '127.0.0.1')
  await once(parent, 'listening')

  const rewrite = vi.fn((path: string) => path)
  const server = await createServer({
    configFile: false,
    root: import.meta.dirname,
    logLevel: 'silent',
    server: {
      middlewareMode: { server: parent },
      ws: false,
      watch: null,
      proxy: {
        '/socket': {
          target: `ws://127.0.0.1:${(target.address() as AddressInfo).port}`,
          ws: true,
          rewrite,
        },
      },
    },
  })
  onTestFinished(() => server.close())

  const url = `ws://127.0.0.1:${(parent.address() as AddressInfo).port}/socket`
  return { server, rewrite, url }
}

describe('websocket proxy on the HTTP server of middleware mode', () => {
  test('proxies a connection once after restarts', async () => {
    const { server, rewrite, url } = await createProxiedServer()
    await server.restart()
    await server.restart()

    const socket = new WebSocket(url)
    await once(socket, 'open')
    socket.terminate()

    // `rewrite` is called for each proxy that handles the connection
    expect(rewrite).toHaveBeenCalledTimes(1)
  })

  test('does not proxy connections after close', async () => {
    const { server, rewrite, url } = await createProxiedServer()
    await server.close()

    const socket = new WebSocket(url)
    const outcome = await new Promise((resolve) => {
      socket.on('open', () => resolve('open'))
      socket.on('error', (error) => resolve(error.message))
    })
    socket.terminate()

    expect(outcome).toBe('Unexpected server response: 200')
    expect(rewrite).not.toHaveBeenCalled()
  })
})
