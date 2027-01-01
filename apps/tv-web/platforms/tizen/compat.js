// Classic script, deferred before React, Axios and the player initialise.
// Shared compatibility layer for Samsung Tizen (Chromium 63+) and LG WebOS (Chromium 53+/68+).
;(function () {
  if (!Object.fromEntries) {
    Object.fromEntries = function (entries) {
      const out = {}
      for (const pair of entries) {
        if (pair && pair.length >= 2) out[pair[0]] = pair[1]
      }
      return out
    }
  }
  if (!Array.prototype.flat) {
    Object.defineProperty(Array.prototype, 'flat', {
      configurable: true, writable: true,
      value(depth) {
        const max = depth === undefined ? 1 : Number(depth)
        const flatten = (arr, d) => arr.reduce((acc, val) => (
          Array.isArray(val) && d > 0 ? acc.concat(flatten(val, d - 1)) : acc.concat([val])
        ), [])
        return flatten(this, max)
      }
    })
  }
  if (!Array.prototype.flatMap) {
    Object.defineProperty(Array.prototype, 'flatMap', {
      configurable: true, writable: true,
      value(mapper, context) {
        const result = []
        this.forEach((item, index) => {
          const part = mapper.call(context, item, index, this)
          if (Array.isArray(part)) part.forEach(value => result.push(value))
          else result.push(part)
        })
        return result
      }
    })
  }
  if (!Promise.prototype.finally) {
    Object.defineProperty(Promise.prototype, 'finally', {
      configurable: true, writable: true,
      value(cleanup) {
        if (typeof cleanup !== 'function') return this.then()
        return this.then(
          value => Promise.resolve(cleanup()).then(() => value),
          reason => Promise.resolve(cleanup()).then(() => { throw reason })
        )
      }
    })
  }
  if (!Promise.allSettled) {
    Promise.allSettled = values => Promise.all(Array.from(values, value => Promise.resolve(value).then(
      value => ({ status: 'fulfilled', value }),
      reason => ({ status: 'rejected', reason })
    )))
  }

  if (!window.AbortController) {
    // A detached EventTarget provides once/removeEventListener without a DOM mount.
    window.AbortController = class {
      constructor() {
        this.signal = document.createDocumentFragment()
        this.signal.aborted = false
      }
      abort(reason = new DOMException('Aborted', 'AbortError')) {
        const signal = this.signal
        if (signal.aborted) return
        signal.aborted = true
        signal.reason = reason
        signal.dispatchEvent(new Event('abort'))
      }
    }

    // Axios passes its timeout signal to new Request(), then fetches that
    // Request with a second options object. Keep native Fetch redirect rules.
    const NativeRequest = window.Request
    const nativeFetch = window.fetch.bind(window)
    const signals = new WeakMap()
    window.Request = class extends NativeRequest {
      constructor(input, options = {}) {
        const { signal = signals.get(input), ...init } = options
        super(input, init)
        if (signal) signals.set(this, signal)
      }
    }

    // M63 cannot abort the transport. Stop waiting for headers or the
    // response body and discard late results, including after Axios timeout.
    function cancellable(signal, start) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason)
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        Promise.resolve().then(() => {
          if (!signal.aborted) return start()
        }).then(resolve, reject).then(() => signal.removeEventListener('abort', abort))
      })
    }
    window.fetch = (input, options = {}) => {
      const { signal = signals.get(input), ...init } = options
      if (!signal) return nativeFetch(input, init)
      return cancellable(signal, () => nativeFetch(input, init)).then(response => {
        for (const name of ['text', 'json', 'arrayBuffer', 'blob']) {
          const read = response[name].bind(response)
          response[name] = () => cancellable(signal, read)
        }
        return response
      })
    }
  }

  // Grid gap support predates flex gap. Measure the actual flex layout.
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;display:flex;flex-direction:column;row-gap:1px'
  probe.appendChild(document.createElement('div'))
  probe.appendChild(document.createElement('div'))
  document.body.appendChild(probe)
  if (probe.scrollHeight !== 1) document.documentElement.classList.add('no-flex-gap')
  probe.remove()

  // Normalize Samsung Tizen (10009, 412-417, 427-428, 457) and LG WebOS (461, media keys)
  // so React handlers receive standard event.key names everywhere.
  const keys = {
    13: 'Enter',
    65376: 'Enter',
    37: 'ArrowLeft',
    38: 'ArrowUp',
    39: 'ArrowRight',
    40: 'ArrowDown',
    461: 'Escape',
    10009: 'Escape',
    65385: 'Escape',
    412: 'MediaRewind',
    413: 'MediaStop',
    415: 'MediaPlay',
    19: 'MediaPause',
    417: 'MediaFastForward',
    10252: 'MediaPlayPause',
    427: 'ChannelUp',
    428: 'ChannelDown',
    457: 'Info'
  }
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(type, event => {
      const key = keys[event.keyCode]
      if (key && event.key !== key) {
        try { Object.defineProperty(event, 'key', { value: key }) } catch (e) { /* ignore */ }
      }
    }, true)
  }

  if (window.tizen && window.tizen.tvinputdevice) {
    const tizenKeys = [
      'Info', 'Tools', 'Caption', 'Exit',
      'ChannelUp', 'ChannelDown',
      'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue',
      'MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop',
      'MediaRewind', 'MediaFastForward', 'MediaTrackPrevious', 'MediaTrackNext'
    ]
    for (const key of tizenKeys) {
      try {
        window.tizen.tvinputdevice.registerKey(key)
      } catch (error) {
        console.warn('Cannot register TV key', key, error && error.name)
      }
    }
  }
})()
