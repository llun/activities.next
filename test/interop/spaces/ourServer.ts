import { NextRequest } from 'next/server'
import { execFile } from 'node:child_process'
import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'

import { GET as xrpcGet, POST as xrpcPost } from '@/app/xrpc/[[...nsid]]/route'

// What lets the reference PDS, in its container, call our XRPC route and a
// stand-in sync service over HTTP, and lets the suite run code in that
// container. Test code only: the server itself has no setting that lets it
// call, or be called at, a private address.

const PDS_CONTAINER = 'activities-spaces-interop-pds-1'
// The host's name inside the container (`extra_hosts` in `compose.yml`).
const HOST = 'host.docker.internal'

export type ServedCall = {
  nsid: string
  status: number
  body: string
}

// Not the synchronous call: what runs there calls the server in this process.
const inReferenceContainer = (
  options: string[],
  command: string[],
  input = ''
) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(
      'docker',
      ['exec', '-i', ...options, PDS_CONTAINER, ...command],
      { timeout: 60_000 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr || error.message)) : resolve(stdout)
    )
    child.stdin?.end(input)
  })

/**
 * Runs an ES module in the reference PDS's container, where it imports what
 * the PDS does, and returns the JSON it prints. `INPUT` in
 * it stands for `input`.
 */
export const runInReferenceContainer = async <T>(
  source: string,
  input: object
): Promise<T> =>
  JSON.parse(
    await inReferenceContainer(
      ['-w', '/app/node_modules/@atproto/pds'],
      ['node', '--input-type=module'],
      `${source}\n`.replace('INPUT', () => JSON.stringify(input))
    )
  ) as T

const listen = async (server: Server, address: string) => {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, address, resolve)
  })
  return (server.address() as AddressInfo).port
}

const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })

// Serves on the address the container knows the host by. On Linux that is the
// address of Docker's own bridge, which nothing outside this machine reaches;
// Docker Desktop passes it on to loopback.
const listenForContainer = async (server: Server) => {
  const address =
    process.platform === 'linux'
      ? (await inReferenceContainer([], ['getent', 'hosts', HOST])).split(
          /\s+/
        )[0]
      : '127.0.0.1'
  return {
    /** The origin, as the container reaches it. */
    origin: `http://${HOST}:${await listen(server, address)}`,
    close: () => close(server)
  }
}

/**
 * A sync service: it confirms every registration, takes every other call, and
 * keeps what it was sent.
 */
export const startSyncer = async () => {
  const calls: { nsid: string; body: Record<string, unknown> }[] = []
  const answer = async (
    incoming: IncomingMessage,
    outgoing: ServerResponse
  ) => {
    const chunks: Buffer[] = []
    for await (const chunk of incoming) chunks.push(chunk as Buffer)
    const nsid = (incoming.url ?? '').replace(/^\/xrpc\//, '')
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    calls.push({ nsid, body })
    if (nsid !== 'com.atproto.space.confirmRegistration') {
      outgoing.writeHead(200).end()
      return
    }
    outgoing.writeHead(200, { 'content-type': 'application/json' })
    outgoing.end(JSON.stringify({ challenge: body.challenge }))
  }
  // The test process may connect to loopback alone (`blockOutboundNetwork`).
  const local = createServer(answer)
  const localOrigin = `http://127.0.0.1:${await listen(local, '127.0.0.1')}`
  const served = await listenForContainer(createServer(answer))
  return {
    origin: served.origin,
    /** The origin, as this process reaches it. */
    localOrigin,
    calls,
    close: async () => {
      await Promise.all([served.close(), close(local)])
    }
  }
}

/**
 * Serves our XRPC route on the address the container knows the host by, with
 * the PDS's own name as the Host, as the gateway passes it on.
 */
export const startOurServer = async (pdsHostname: string) => {
  const calls: ServedCall[] = []
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? '/', `https://${pdsHostname}`)
      const nsid = url.pathname.replace(/^\/xrpc\//, '')
      const method = incoming.method ?? 'GET'
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(name, String(value))
      }
      headers.set('host', pdsHostname)
      const chunks: Buffer[] = []
      for await (const chunk of incoming) chunks.push(chunk as Buffer)
      const response = await (method === 'POST' ? xrpcPost : xrpcGet)(
        new NextRequest(url, {
          method,
          headers,
          body: method === 'POST' ? Buffer.concat(chunks) : undefined
        }),
        { params: Promise.resolve({ nsid: [nsid] }) }
      )
      const body = Buffer.from(await response.arrayBuffer())
      calls.push({ nsid, status: response.status, body: body.toString('utf8') })
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      Readable.from([body]).pipe(outgoing)
    } catch {
      outgoing.writeHead(500).end()
    }
  })
  return {
    ...(await listenForContainer(server)),
    /** Every call answered, oldest first. */
    calls
  }
}
