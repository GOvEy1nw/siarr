import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { serverInput } from '../src/useServerAddress.ts'
import { probeServer, signIn, revokeSession, SignInError, quickConnectApproval } from '../src/authentication.ts'

const noop = () => {}
const password = 'fixture-private-password'
const token = 'fixture-returned-token'
const savedToken = 'fixture-saved-token'
const quickSecret = 'fixture-quick-secret'

function reason(expected) {
  return error => {
    assert.ok(error instanceof SignInError)
    assert.equal(error.reason, expected)
    assert.equal(error.name, 'SignInError')
    assert.doesNotMatch(error.message, /fixture-|127\.0\.0\.1|raw-provider-error/)
    assert.equal(error.cause, undefined)
    assert.equal(error.config, undefined)
    return true
  }
}

async function fixture(t, options = {}) {
  const events = []
  const prefix = '/reverse/proxy/jf'
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    let body = ''
    for await (const chunk of request) body += chunk
    const endpoint = url.pathname.startsWith(prefix + '/') ? url.pathname.slice(prefix.length) : url.pathname
    const event = { endpoint, path: url.pathname, method: request.method,
      auth: request.headers.authorization, query: url.searchParams, body: body ? JSON.parse(body) : undefined }
    events.push(event)
    const send = (data, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(data))
    }
    if (options.routes?.[endpoint]) return options.routes[endpoint]({ request, response, event, send })
    const routes = {
      '/System/Info/Public': { Id: options.serverId ?? 'server-1', ServerName: 'Living room server' },
      '/Users/AuthenticateByName': { ServerId: 'server-1', User: { Id: 'user-1', Configuration: options.authenticationConfiguration }, AccessToken: token },
      '/Users/AuthenticateWithQuickConnect': { ServerId: 'server-1', User: { Id: 'user-1' }, AccessToken: token },
      '/Users/Me': { Id: options.userId ?? 'user-1', Name: 'Viewer', Configuration: options.configuration, Policy: {
        EnableMediaPlayback: true, EnableAudioPlaybackTranscoding: true, ...options.policy
      } },
      '/QuickConnect/Enabled': options.quickEnabled ?? true,
      '/QuickConnect/Initiate': { Code: '123456', Secret: quickSecret, Authenticated: false },
      '/QuickConnect/Connect': { Authenticated: true, Secret: quickSecret }
    }
    if (endpoint === '/Sessions/Logout') return response.writeHead(204).end()
    if (Object.hasOwn(routes, endpoint)) return send(routes[endpoint])
    response.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = 'http://127.0.0.1:' + server.address().port + prefix
  const record = Object.freeze({ server: base, serverId: 'server-1', serverName: 'Old server name',
    userId: 'user-1', username: 'Old name', deviceId: 'saved-device-1', token: savedToken })
  return { base, events, record, server }
}

const fresh = (f, signal = new AbortController().signal, onServer = noop) =>
  signIn({ server: ' ' + f.base + '/// ', username: ' Viewer ', password }, 'Living Room TV', signal, onServer, noop)

test('server entry keeps ports and paths and honours a pasted or selected protocol', () => {
  const host = 'media.local:8096/base'
  assert.equal(serverInput(host).server, 'https://' + host)
  assert.equal(serverInput(host, 'http').server, 'http://' + host)
  assert.deepEqual(serverInput(' HTTP://' + host + ' '), { protocol: 'http', address: host, server: 'http://' + host })
  assert.equal(serverInput('https://[::1]:8920/jf', 'http').server, 'https://[::1]:8920/jf')
  for (const text of ['', 'http://', 'ftp://server', 'https://http://media', '//host']) {
    assert.equal(serverInput(text).server, '')
  }
})

test('rejects unsafe or noncanonical server input before any request', async () => {
  for (const server of ['file:///private', 'ftp://host/jf', 'ws://host/jf',
    'http://user:password@host/jf', 'https://host/jf?token=private', 'https://host/jf?',
    'https://host/jf#private', 'https://host/jf#', 'https://host\\private', 'https://host/\nprivate']) {
    await assert.rejects(signIn({ server, username: 'Viewer', password }, 'TV',
      new AbortController().signal, noop, noop), reason('invalid'))
  }
  await assert.rejects(signIn({ restore: { server: 'https://host' } }, 'TV',
    new AbortController().signal, noop, noop), reason('invalid'))
})

test('password sign-in preserves reverse-proxy prefix, SDK headers, permissions and secret-free record fields', async t => {
  const options = { policy: { EnableAudioPlaybackTranscoding: false },
    configuration: { HidePlayedInLatest: true }, authenticationConfiguration: { HidePlayedInLatest: false } }
  const f = await fixture(t, options)
  const names = []
  const { api, session, audioConversionDenied, hidePlayedInLatest } = await fresh(f, undefined, name => names.push(name))
  assert.deepEqual(names, ['Living room server'])
  assert.equal(session.server, f.base)
  assert.equal(session.serverId, 'server-1')
  assert.equal(session.userId, 'user-1')
  assert.equal(session.username, 'Viewer')
  assert.equal(session.token, token)
  assert.equal(api.accessToken, token)
  assert.equal(audioConversionDenied, true)
  assert.equal(hidePlayedInLatest, true)
  assert.deepEqual(Object.keys(session).sort(), ['server', 'serverId', 'serverName', 'userId', 'username', 'deviceId', 'token'].sort())
  assert.equal(JSON.stringify(session).includes(password), false)
  assert.ok(session.deviceId.startsWith('siarr-'))
  assert.deepEqual(f.events.map(e => e.endpoint), ['/System/Info/Public', '/Users/AuthenticateByName', '/Users/Me'])
  assert.ok(f.events.every(e => e.path.startsWith('/reverse/proxy/jf/')))
  for (const event of f.events) {
    assert.match(event.auth, /MediaBrowser Client="Siarr"/)
    assert.match(event.auth, /Device="Living%20Room%20TV"/)
    assert.ok(event.auth.includes('DeviceId="' + encodeURIComponent(session.deviceId) + '"'))
    assert.equal(event.query.has('api_key'), false)
  }
  assert.match(f.events[0].auth, /Token=""/)
  assert.match(f.events[1].auth, /Token=""/)
  assert.deepEqual(f.events[1].body, { Username: 'Viewer', Pw: password })
  assert.ok(f.events[2].auth.includes(token))
  options.authenticationConfiguration.HidePlayedInLatest = true
  for (const configuration of [{ HidePlayedInLatest: false }, {}, undefined, { HidePlayedInLatest: 'true' }, { HidePlayedInLatest: 1 }]) {
    options.configuration = configuration
    assert.equal((await fresh(f)).hidePlayedInLatest, false, 'Use only the verified current user boolean: ' + JSON.stringify(configuration))
  }
})

test('returned Api does not retain the sign-in AbortSignal', async t => {
  const f = await fixture(t)
  const controller = new AbortController()
  const { api } = await fresh(f, controller.signal)
  controller.abort()
  const response = await api.axiosInstance.get(api.getUri('System/Info/Public'))
  assert.equal(response.status, 200)
})

test('restore validates public server identity before exposing saved token', async t => {
  const f = await fixture(t, { serverId: 'different-server' })
  const before = JSON.stringify(f.record)
  await assert.rejects(signIn({ restore: f.record }, 'TV', new AbortController().signal, noop, noop), reason('identity'))
  assert.deepEqual(f.events.map(e => e.endpoint), ['/System/Info/Public'])
  assert.equal(f.events[0].auth.includes(savedToken), false)
  assert.equal(JSON.stringify(f.record), before)
})

test('restore reuses device ID, verifies current user and refreshes display names', async t => {
  const options = { policy: { EnableAudioPlaybackTranscoding: false }, configuration: { HidePlayedInLatest: true } }
  const f = await fixture(t, options)
  const { session, audioConversionDenied, hidePlayedInLatest } = await signIn({ restore: f.record }, 'TV', new AbortController().signal, noop, noop)
  assert.equal(session.deviceId, f.record.deviceId)
  assert.equal(session.serverName, 'Living room server')
  assert.equal(session.username, 'Viewer')
  assert.equal(session.token, savedToken)
  assert.equal(audioConversionDenied, true)
  assert.equal(hidePlayedInLatest, true)
  assert.deepEqual(f.events.map(e => e.endpoint), ['/System/Info/Public', '/Users/Me'])
  assert.equal(f.events[0].auth.includes(savedToken), false)
  assert.ok(f.events[1].auth.includes(savedToken))
  for (const configuration of [{ HidePlayedInLatest: false }, {}, undefined, { HidePlayedInLatest: 'true' }, { HidePlayedInLatest: 1 }]) {
    options.configuration = configuration
    const current = await signIn({ restore: f.record }, 'TV', new AbortController().signal, noop, noop)
    assert.equal(current.hidePlayedInLatest, false, 'Refresh the current user boolean on restore: ' + JSON.stringify(configuration))
  }
})

test('restore rejects a different current user', async t => {
  const f = await fixture(t, { userId: 'different-user' })
  await assert.rejects(signIn({ restore: f.record }, 'TV', new AbortController().signal, noop, noop), reason('identity'))
})

for (const status of [401, 403]) {
  test('restore classifies explicit ' + status + ' as expired without modifying saved data', async t => {
    const f = await fixture(t, { routes: { '/Users/Me': ({ send }) => send({ error: 'raw-provider-error' }, status) } })
    const before = JSON.stringify(f.record)
    await assert.rejects(signIn({ restore: f.record }, 'TV', new AbortController().signal, noop, noop), reason('expired'))
    assert.equal(JSON.stringify(f.record), before)
  })
  test('password rejection ' + status + ' is sanitized credentials failure', async t => {
    const f = await fixture(t, { routes: { '/Users/AuthenticateByName': ({ send }) => send({ error: password }, status) } })
    await assert.rejects(fresh(f), reason('credentials'))
  })
}

test('offline restoration remains unavailable and leaves the saved token intact', async t => {
  const f = await fixture(t)
  await new Promise(resolve => f.server.close(resolve))
  const before = JSON.stringify(f.record)
  await assert.rejects(signIn({ restore: f.record }, 'TV', new AbortController().signal, noop, noop), reason('unavailable'))
  assert.equal(JSON.stringify(f.record), before)
})

for (const policy of [{ IsDisabled: true }, { EnableMediaPlayback: false }]) {
  test('authenticated playback permission denial is disabled', async t => {
    const f = await fixture(t, { policy })
    await assert.rejects(fresh(f), reason('disabled'))
  })
}

test('malformed public server data is rejected before credentials', async t => {
  const f = await fixture(t, { routes: { '/System/Info/Public': ({ send }) => send({ ServerName: 'Missing identity' }) } })
  await assert.rejects(fresh(f), reason('invalid'))
  assert.equal(f.events.length, 1)
})

test('authentication result cannot change the validated server identity', async t => {
  const f = await fixture(t, { routes: { '/Users/AuthenticateByName': ({ send }) =>
    send({ ServerId: 'wrong-server', User: { Id: 'user-1' }, AccessToken: token }) } })
  await assert.rejects(fresh(f), reason('identity'))
  assert.equal(f.events.some(e => e.endpoint === '/Users/Me'), false)
})

for (const endpoint of ['/System/Info/Public', '/Users/AuthenticateByName', '/Users/Me']) {
  test('does not follow cross-authority redirects at ' + endpoint, async t => {
    const sink = await fixture(t)
    const source = await fixture(t, { routes: { [endpoint]: ({ response }) =>
      response.writeHead(307, { Location: sink.base + endpoint }).end() } })
    await assert.rejects(fresh(source), reason('unavailable'))
    assert.equal(sink.events.length, 0)
  })
}

test('signed-in Quick Connect binds the exact six digits to the authenticated user and server', async t => {
  const f = await fixture(t, { routes: {
    '/QuickConnect/Authorize': ({ send, event }) => send(event.query.get('code') === '001234')
  } })
  const { api, session } = await fresh(f)
  const approval = quickConnectApproval(api, session.userId)
  const controller = new AbortController()
  assert.equal(await approval.check(controller.signal), 'ready')
  for (const code of ['12345', '1234567', '12345a', ' 12345']) {
    assert.equal(await approval.approve(code, controller.signal), 'invalid')
  }
  assert.equal(await approval.approve('001234', controller.signal), 'approved')
  const send = f.events.at(-1)
  assert.equal(send.path, '/reverse/proxy/jf/QuickConnect/Authorize')
  assert.equal(send.method, 'POST')
  assert.equal(send.query.get('userId'), 'user-1')
  assert.equal(send.query.get('code'), '001234')
  assert.ok(send.auth.includes(token))
  assert.equal(await approval.approve('444444', controller.signal), 'invalid')
  controller.abort()
  assert.equal(await approval.approve('001234', controller.signal), 'denied')
  assert.equal(f.events.filter(e => e.endpoint === '/QuickConnect/Authorize').length, 2)
})

test('Quick Connect approval only accepts explicit success and hides raw server failures', async t => {
  const f = await fixture(t, { quickEnabled: false, routes: {
    '/QuickConnect/Authorize': ({ send, event }) => send('raw-provider-error', Number(event.query.get('code')))
  } })
  const { api, session } = await fresh(f)
  const approval = quickConnectApproval(api, session.userId)
  const { signal } = new AbortController()
  assert.equal(await approval.check(signal), 'disabled')
  assert.equal(await approval.approve('000403', signal), 'denied')
  assert.equal(await approval.approve('000500', signal), 'unknown')
  assert.equal(await approval.approve('000200', signal), 'unknown')
})

test('Quick Connect validates enabled state before requesting or showing a code', async t => {
  const f = await fixture(t, { quickEnabled: false })
  const codes = []
  await assert.rejects(signIn({ server: f.base, quick: true }, 'TV', new AbortController().signal, noop,
    code => codes.push(code)), reason('disabled'))
  assert.deepEqual(codes, [])
  assert.deepEqual(f.events.map(e => e.endpoint), ['/System/Info/Public', '/QuickConnect/Enabled'])
})

test('Quick Connect completes using SDK state/secret exchange and verified current user', async t => {
  const f = await fixture(t)
  const codes = []
  const { session } = await signIn({ server: f.base, quick: true }, 'TV', new AbortController().signal,
    noop, code => codes.push(code))
  assert.deepEqual(codes, ['123456'])
  assert.equal(session.token, token)
  assert.equal(JSON.stringify(session).includes(quickSecret), false)
  assert.equal(f.events.find(e => e.endpoint === '/QuickConnect/Connect').query.get('secret'), quickSecret)
  const auth = f.events.find(e => e.endpoint === '/Users/AuthenticateWithQuickConnect')
  assert.equal(auth.method, 'POST')
  assert.deepEqual(auth.body, { Secret: quickSecret })
  assert.deepEqual(f.events.map(e => e.endpoint), ['/System/Info/Public', '/QuickConnect/Enabled',
    '/QuickConnect/Initiate', '/QuickConnect/Connect', '/Users/AuthenticateWithQuickConnect', '/Users/Me'])
})

test('Quick Connect cancellation aborts an in-flight check without authentication', { timeout: 5000 }, async t => {
  let entered
  const checking = new Promise(resolve => { entered = resolve })
  const f = await fixture(t, { routes: { '/QuickConnect/Connect': ({ response }) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.write('{"Authenticated":')
    entered()
  } } })
  const controller = new AbortController()
  const pending = signIn({ server: f.base, quick: true }, 'TV', controller.signal, noop, noop)
  await checking
  controller.abort(new Error('fixture-private-abort-reason'))
  await assert.rejects(pending, error => {
    assert.equal(error.name, 'AbortError')
    assert.doesNotMatch(error.message, /fixture-/)
    return true
  })
  assert.equal(f.events.some(e => e.endpoint === '/Users/AuthenticateWithQuickConnect'), false)
})

test('Quick Connect code callback can cancel before a poll begins', async t => {
  const f = await fixture(t)
  const controller = new AbortController()
  await assert.rejects(signIn({ server: f.base, quick: true }, 'TV', controller.signal, noop,
    () => controller.abort()), error => error.name === 'AbortError')
  assert.equal(f.events.some(e => e.endpoint === '/QuickConnect/Connect'), false)
})

test('Quick Connect rejects authorization after its finite deadline', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const f = await fixture(t, { routes: { '/QuickConnect/Connect': ({ send }) => {
    now += 6 * 60_000
    send({ Authenticated: true, Secret: quickSecret })
  } } })
  await assert.rejects(signIn({ server: f.base, quick: true }, 'TV', new AbortController().signal, noop, noop), reason('timeout'))
  assert.equal(f.events.some(e => e.endpoint === '/Users/AuthenticateWithQuickConnect'), false)
})

test('revoke verifies identity without a token, then uses SDK logout headers', async t => {
  const f = await fixture(t)
  await revokeSession(f.record, 'Living Room TV')
  assert.deepEqual(f.events.map(e => e.endpoint), ['/System/Info/Public', '/Sessions/Logout'])
  assert.equal(f.events[0].auth.includes(savedToken), false)
  assert.ok(f.events[1].auth.includes(savedToken))
  assert.ok(f.events[1].auth.includes('DeviceId="saved-device-1"'))
  assert.equal(f.events[1].method, 'POST')
})

test('revoke refuses a changed server without sending its saved token', async t => {
  const f = await fixture(t, { serverId: 'different-server' })
  await assert.rejects(revokeSession(f.record, 'TV'), reason('identity'))
  assert.equal(f.events.length, 1)
  assert.equal(f.events[0].auth.includes(savedToken), false)
})

test('revoke never follows a logout redirect with a saved token', async t => {
  const sink = await fixture(t)
  const f = await fixture(t, { routes: { '/Sessions/Logout': ({ response }) =>
    response.writeHead(307, { Location: sink.base + '/Sessions/Logout' }).end() } })
  await assert.rejects(revokeSession(f.record, 'TV'), reason('unavailable'))
  assert.equal(sink.events.length, 0)
})

test('probeServer validates public server info and detects Quick Connect availability', async t => {
  const enabled = await fixture(t, { quickEnabled: true })
  const info = await probeServer(' ' + enabled.base + '/// ', 'Living Room TV', new AbortController().signal)
  assert.deepEqual(info, {
    server: enabled.base,
    serverId: 'server-1',
    serverName: 'Living room server',
    quickConnect: true
  })
  assert.deepEqual(enabled.events.map(e => e.endpoint), ['/System/Info/Public', '/QuickConnect/Enabled'])

  const disabled = await fixture(t, { quickEnabled: false })
  const infoDisabled = await probeServer(disabled.base, 'Living Room TV', new AbortController().signal)
  assert.equal(infoDisabled.quickConnect, false)

  const missingQc = await fixture(t, { routes: { '/QuickConnect/Enabled': ({ send }) => send('raw-provider-error', 500) } })
  const infoMissingQc = await probeServer(missingQc.base, 'Living Room TV', new AbortController().signal)
  assert.equal(infoMissingQc.serverId, 'server-1')
  assert.equal(infoMissingQc.quickConnect, false)

  await assert.rejects(probeServer('ftp://bad/server', 'TV', new AbortController().signal), reason('invalid'))

  const offline = await fixture(t)
  await new Promise(resolve => offline.server.close(resolve))
  await assert.rejects(probeServer(offline.base, 'TV', new AbortController().signal), reason('unavailable'))

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(probeServer(enabled.base, 'TV', controller.signal), error => error.name === 'AbortError')
})
