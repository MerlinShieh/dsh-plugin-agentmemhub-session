import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apply,
  handleAgentMemHubWebApi,
  runAgentMemHubUiAction,
} from '../index.js'

const FAKE_SERVER = fileURLToPath(new URL('./fake-mcp-server.mjs', import.meta.url))

function makeConfig(overrides = {}) {
  return {
    mode: 'both',
    mcpCommand: process.execPath,
    mcpArgs: [FAKE_SERVER],
    mcpCwd: process.cwd(),
    mcpCallTimeoutMs: 5000,
    ...overrides,
  }
}

function makeRequest(body, { method = 'POST', headers = {} } = {}) {
  const req = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  req.method = method
  req.headers = { host: '127.0.0.1:52150', 'content-type': 'application/json', ...headers }
  return req
}

function makeResponse() {
  return {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
    },
    end(chunk) {
      this.body += chunk ?? ''
      this.writableEnded = true
    },
    on() {},
    removeListener() {},
    setHeader() {},
  }
}

test('UI status 通过 stdio MCP 调用 memory_stats', async () => {
  const result = await runAgentMemHubUiAction(makeConfig(), 'status', {})
  assert.match(result.text, /记忆索引可用（测试）/)
})

test('UI search 透传 query/topK/origin/note，不发送未提供的字段', async () => {
  const config = makeConfig()
  const result = await runAgentMemHubUiAction(config, 'search', {
    query: '插件设计',
    topK: 5,
    origin: 'native',
    note: '面板搜索',
  })
  const echoed = JSON.parse(result.text)
  assert.equal(echoed.query, '插件设计')
  assert.equal(echoed.topK, 5)
  assert.equal(echoed.origin, 'native')
  assert.equal(echoed.has_note, true)

  const withoutOptional = JSON.parse((await runAgentMemHubUiAction(config, 'search', { query: 'x' })).text)
  assert.equal(withoutOptional.topK, 8)
  assert.equal(withoutOptional.origin, null)
  assert.equal(withoutOptional.has_note, false)
})

test('UI search 参数校验', async () => {
  const config = makeConfig()
  await assert.rejects(runAgentMemHubUiAction(config, 'search', { query: '   ' }), /请输入要搜索/)
  await assert.rejects(runAgentMemHubUiAction(config, 'search', { query: 'x', topK: 31 }), /topK/)
  await assert.rejects(runAgentMemHubUiAction(config, 'search', { query: 'x', origin: 'bad' }), /origin/)
  await assert.rejects(runAgentMemHubUiAction(config, 'search', { query: 'x'.repeat(2001) }), /不能超过 2000/)
})

test('UI save 透传表单字段且不发送 source_session_id / 未知字段', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agentmemhub-ui-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const recordPath = join(dir, 'record.jsonl')
  const config = makeConfig({ mcpEnv: { FAKE_MCP_RECORD: recordPath } })
  const result = await runAgentMemHubUiAction(config, 'save', {
    action: 'save',
    content: '面板写入的一条结论',
    importance: 'low',
    type: 'lesson',
    topic: '测试主题',
    source_project: 'D:\\data\\vibeCoding\\some-project',
    tags: ['ui', 'test'],
    ttl_days: 3,
    note: 'UI 写入验收',
    source_session_id: 'dsh:must-not-forward',
    unknown_field: 'drop-me',
  })
  assert.match(result.text, /面板写入的一条结论/)

  const record = JSON.parse(readFileSync(recordPath, 'utf8').trim().split('\n').at(-1))
  assert.equal(record.name, 'memory_save')
  assert.equal(record.args.content, '面板写入的一条结论')
  assert.equal(record.args.importance, 'low')
  assert.equal(record.args.type, 'lesson')
  assert.equal(record.args.topic, '测试主题')
  assert.equal(record.args.source_project, 'D:\\data\\vibeCoding\\some-project')
  assert.deepEqual(record.args.tags, ['ui', 'test'])
  assert.equal(record.args.ttl_days, 3)
  assert.equal(record.args.note, 'UI 写入验收')
  assert.equal('source_session_id' in record.args, false)
  assert.equal('unknown_field' in record.args, false)
})

test('Host API 处理同源校验、方法校验、非法 JSON 与正常请求', async () => {
  const config = makeConfig()

  const crossSite = makeResponse()
  await handleAgentMemHubWebApi(config, makeRequest({ action: 'status' }, { headers: { 'sec-fetch-site': 'cross-site' } }), crossSite)
  assert.equal(crossSite.statusCode, 403)

  const crossOrigin = makeResponse()
  await handleAgentMemHubWebApi(config, makeRequest({ action: 'status' }, { headers: { origin: 'http://evil.example' } }), crossOrigin)
  assert.equal(crossOrigin.statusCode, 403)

  const wrongMethod = makeResponse()
  await handleAgentMemHubWebApi(config, makeRequest({ action: 'status' }, { method: 'GET' }), wrongMethod)
  assert.equal(wrongMethod.statusCode, 405)

  const badJson = makeResponse()
  await handleAgentMemHubWebApi(config, makeRequest('{not json'), badJson)
  assert.equal(badJson.statusCode, 400)
  assert.equal(JSON.parse(badJson.body).ok, false)

  const wrongAction = makeResponse()
  await handleAgentMemHubWebApi(config, makeRequest({ action: 'nope' }), wrongAction)
  assert.equal(wrongAction.statusCode, 400)

  const ok = makeResponse()
  await handleAgentMemHubWebApi(config, makeRequest(
    { action: 'status' },
    { headers: { origin: 'http://127.0.0.1:52150' } },
  ), ok)
  assert.equal(ok.statusCode, 200)
  const payload = JSON.parse(ok.body)
  assert.equal(payload.ok, true)
  assert.match(payload.text, /记忆索引可用（测试）/)
})

test('apply 将 Web API 注册为 prefix 路由并随 ctx 释放', () => {
  const routes = []
  const sections = []
  const tools = []
  const ctx = {
    systemPrompt: {
      section(definition) {
        sections.push(definition)
        return () => {}
      },
    },
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {}
      },
    },
    get(name) {
      if (name !== 'webServer') return undefined
      return {
        register(route) {
          routes.push(route)
          return () => {}
        },
      }
    },
    effect(fn) {
      fn()
    },
  }
  apply(ctx, makeConfig())
  assert.equal(sections.length, 1)
  assert.equal(tools.length, 1)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/dsh-plugin-agentmemhub-session/api')
  assert.equal(typeof routes[0].handler, 'function')
})
