/**
 * Production server entry: Nitro's own Bun entry (nitropack
 * dist/presets/bun/runtime/bun.mjs) plus `maxRequestBodySize`. Nitro reads the
 * whole body before any handler runs, so a route can only refuse an upload once
 * it is in memory, and Content-Length is absent from chunked requests. Bun
 * counts the bytes as they arrive and answers 413 past the limit.
 *
 * WebSockets and scheduled tasks, which this app does not use, are left out.
 * Compare with Nitro's file when upgrading it.
 */
import '#nitro-internal-pollyfills'
import { useNitroApp } from 'nitropack/runtime'
import { LIMITS } from '@piston/shared'

const nitroApp = useNitroApp()

const server = Bun.serve({
  port: process.env.NITRO_PORT || process.env.PORT || 3000,
  hostname: process.env.NITRO_HOST || process.env.HOST,
  idleTimeout: Number.parseInt(process.env.NITRO_BUN_IDLE_TIMEOUT ?? '') || undefined,
  maxRequestBodySize: LIMITS.maxRequestBytes,
  async fetch(req) {
    const url = new URL(req.url)
    return nitroApp.localFetch(url.pathname + url.search, {
      host: url.hostname,
      protocol: url.protocol,
      headers: req.headers,
      method: req.method,
      redirect: req.redirect,
      body: req.body ? await req.arrayBuffer() : undefined,
    })
  },
})

console.log(`Listening on ${server.url}...`)
