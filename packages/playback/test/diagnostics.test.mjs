import assert from 'node:assert/strict'
import test from 'node:test'
import { diagnostics } from '../src/diagnostics.ts'

test('navigation timings preserve a queued press, bound exports and clear with debug or account changes', () => {
  const log = diagnostics({})
  log.record('session')
  const key = { id: 1, key: 'down', start: 1000, time: 1004, js: 1021, repeat: false }
  assert.equal(log.press(key), undefined)
  log.setDebug(true)
  log.press({ ...key, key: 'private input' })
  log.press({ ...key, key: 'left' })
  for (let id = 2; id <= 80; id++) log.press({ ...key, id })
  const move = log.press({ ...key, id: 81 })
  Object.assign(move, { action: 'row', queued: 1023, accepted: 1195, animation: 1210, title: 'private title' })
  log.mark(81, 'frame', 1239)
  log.mark(81, 'private input', 1240)
  const snapshot = log.preview(1, 34).body
  assert.equal(snapshot.split('\n').filter(line => line.includes(' app=')).length, 80)
  assert.match(snapshot, /down row  app=4 js=21 queued=23 action=195 animation=210 frame=239/)
  assert.doesNotMatch(snapshot, /left|private|end=/)
  move.end = 1300
  assert.match(log.preview(1, 34).body, /end=300/)
  assert.doesNotMatch(log.preview(1, 34, 'native').body, /Navigation|frame=/)
  log.setDebug(false)
  log.setDebug(true)
  assert.doesNotMatch(log.preview(1, 34).body, /Navigation/)
  log.press(key)
  log.stop()
  assert.doesNotMatch(log.preview(1, 34).body, /Navigation/)
})

test('guide phases are opt-in numbers only and never expose provider details', () => {
  const log = diagnostics({})
  log.record('session')
  const stats = { connect: 8, read: 57, parse: 202, insert: 90, publish: 15, total: 400,
    restore: 'password', window: Infinity, source: 'provider', catalogue: 'secret' }
  log.guide(stats)
  assert.doesNotMatch(log.preview(1, 34).body, /Live TV ms/)
  log.setDebug(true)
  log.guide(stats)
  const body = log.preview(1, 34).body
  assert.match(body, /connect=8 read=57 parse=202 insert=90 publish=15 total=400/)
  assert.doesNotMatch(body, /password|provider|secret|Infinity/)
  log.setDebug(false)
  assert.doesNotMatch(log.preview(1, 34).body, /Live TV ms/)
})

test('a report is a bounded, explicit snapshot of this client and never includes raw inputs', async () => {
  const requests = []
  const secret = 'guest:token@provider.invalid'
  const api = {
    getUri: path => '/jf/' + path, authorizationHeader: secret,
    axiosInstance: { post: async (...args) => { requests.push(args); return { data: { FileName: 'client.log' } } } }
  }
  const a = diagnostics(api)
  a.record('session')
  a.record('guide')
  assert.doesNotMatch(a.preview(1, 36).body, /Guide/)
  a.setDebug(true)
  for (let n = 0; n < 40; n++) a.record('guide')
  a.record('https://' + secret)
  a.record('__proto__')
  const report = a.preview(1, 36)
  a.record('failure')
  assert.equal(report.body.split('\n').length, 26)
  assert.doesNotMatch(report.body, /guest|token|provider|Player error|__proto__/)
  assert.doesNotMatch(diagnostics(api).preview(1, 36).body, /Guide/)
  assert.doesNotMatch(a.preview(1, 36, 'native').body, /Guide|Player error/)
  assert.match(a.preview(1, 36, 'native').body, /Native crash/)
  assert.equal(requests.length, 0)
  const signal = new AbortController().signal
  assert.equal(await report.send(signal), 'sent')
  const [[url, body, config]] = requests
  assert.equal(url, '/jf/ClientLog/Document')
  assert.equal(body, report.body)
  assert.equal(config.headers.Authorization, secret)
  assert.equal(config.headers['Content-Type'], 'text/plain')
  assert.equal(config.signal, signal)
  a.setDebug(false)
  assert.doesNotMatch(a.preview(1, 36).body, /Guide/)
  a.record('playback')
  a.stop()
  a.record('failure')
  assert.doesNotMatch(a.preview(1, 36).body, /Playback requested|Player error/)
  api.axiosInstance.post = async () => ({ status: 403 })
  assert.equal(await report.send(signal), 'forbidden')
  api.axiosInstance.post = async () => ({ data: '<html>Sign in</html>' })
  await assert.rejects(report.send(signal), /not confirmed/)
})
