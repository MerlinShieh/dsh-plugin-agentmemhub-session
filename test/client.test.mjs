import test from 'node:test'
import assert from 'node:assert/strict'

test('客户端模块注册左侧导航入口与同名 main 面板', async () => {
  let loaded
  globalThis.window = {
    __ModuleLoader__: {
      load(spec) {
        loaded = spec
      },
    },
  }
  await import('../client.js')
  assert.ok(loaded)
  assert.equal(loaded.id, 'dsh-plugin-agentmemhub-session')

  const fakeReact = {
    createElement() {
      return {}
    },
    useState() {
      return [undefined, () => {}]
    },
    useEffect() {},
    useRef() {
      return { current: undefined }
    },
  }
  const client = loaded.factory((name) => {
    if (name === 'react') return fakeReact
    throw new Error(`unexpected require: ${name}`)
  })
  assert.deepEqual(client.inject, ['slots', 'locale'])

  const registrations = []
  const disposers = []
  let dictionaries
  const ctx = {
    locale: {
      register(namespace, dicts) {
        dictionaries = { namespace, dicts }
        return () => {}
      },
      bind() {
        return (key) => key
      },
    },
    slots: {
      inject(name, callback) {
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }

  client.apply(ctx)

  const sidebar = registrations.find(item => item.options.name === 'sidebar.panellist')
  const main = registrations.find(item => item.options.name === 'main')
  assert.ok(sidebar)
  assert.ok(main)
  assert.equal(sidebar.options.id, 'agentmemhub')
  assert.equal(main.options.key, 'agentmemhub')
  assert.equal(typeof sidebar.component, 'function')
  assert.equal(typeof main.component, 'function')
  assert.equal(sidebar.options.label(), 'entry.label')
  assert.equal(dictionaries.namespace, 'dsh-plugin-agentmemhub-session')
  assert.equal(typeof dictionaries.dicts.zh['panel.title'], 'string')
  assert.equal(typeof dictionaries.dicts.en['panel.title'], 'string')

  for (const dispose of disposers.reverse()) dispose()
})
