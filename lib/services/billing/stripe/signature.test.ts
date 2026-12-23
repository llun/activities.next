import crypto from 'node:crypto'

import { isStripeSignatureValid } from './signature'

const SECRET = 'whsec_test'
const NOW = 1_800_000_000_000
const PAYLOAD = '{"id":"evt_1","name":"Zoë"}'

const sign = (time: number, payload = PAYLOAD, secret = SECRET) =>
  crypto.createHmac('sha256', secret).update(`${time}.${payload}`).digest('hex')

describe('isStripeSignatureValid', () => {
  const time = NOW / 1000
  const valid = `t=${time},v1=${sign(time)}`

  it.each([
    ['what Stripe signed', valid],
    ['either secret while one is replaced', `t=${time},v1=00,v1=${sign(time)}`],
    [
      'one four minutes old',
      `t=${time - 240},v0=junk,v1=${sign(time - 240)}`
    ]
  ])('accepts %s', (_, header) => {
    expect(isStripeSignatureValid(PAYLOAD, header, SECRET, NOW)).toBe(true)
  })

  it.each([
    ['nothing', null],
    ['an empty header', ''],
    ['no signature', `t=${time}`],
    ['no time', `v1=${sign(time)}`],
    ['a time that is no number', `t=1e9,v1=${sign(time)}`],
    ['another secret', `t=${time},v1=${sign(time, PAYLOAD, 'other')}`],
    ['another body', `t=${time},v1=${sign(time, '{}')}`],
    ['a time that was not signed', `t=${time - 1},v1=${sign(time)}`],
    ['the test scheme only', `t=${time},v0=${sign(time)}`],
    ['one six minutes old', `t=${time - 360},v1=${sign(time - 360)}`],
    ['one from the future', `t=${time + 360},v1=${sign(time + 360)}`]
  ])('refuses %s', (_, header) => {
    expect(isStripeSignatureValid(PAYLOAD, header, SECRET, NOW)).toBe(false)
  })
})
