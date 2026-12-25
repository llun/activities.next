import type { Duplex } from 'node:stream'

/**
 * Answers an HTTP upgrade request with a plain HTTP response and closes the
 * socket. An upgraded socket has no `ServerResponse`, and node drops its
 * timeouts, so the socket is destroyed once the answer is flushed: a peer that
 * never closes its side would otherwise hold the connection open.
 */
export const rejectUpgrade = (
  socket: Duplex,
  statusCode: number,
  reasonPhrase: string,
  body = `${reasonPhrase}\n`,
  extraHeaders: string[] = [],
  contentType = 'text/plain; charset=utf-8'
): void => {
  if (socket.destroyed) return
  const response = [
    `HTTP/1.1 ${statusCode} ${reasonPhrase}`,
    `Content-Type: ${contentType}`,
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    'Cache-Control: no-store',
    ...extraHeaders,
    '',
    body
  ].join('\r\n')
  socket.once('error', () => {
    socket.destroy()
  })
  socket.end(response, () => {
    socket.destroy()
  })
}
