import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apply,
  callAgentMemHubMcpSave,
  createWrapperTool,
  resolveConfig,
} from '../index.js'

const FAKE_SERVER = fileURLToPath(new URL('./fake-mcp-server.mjs', import.meta.url))

function makeAgent(sessionId, extra = {}) {
  return {
    id: sessionId,
    session: {
      id: sessionId,
      header: { cwd: extra.cwd ?? 'D:\\workspace-root', id: sessionId },
    },
  }
}

function makeConfig(overrides = {}) {
  return {
    mode: 'wrapper',
    mcpCommand: process.execPath,
    mcpArgs: [FAKE_SERVER],
    mcpCwd: process.cwd(),
    mcpCallTimeoutMs: 5000,
    ...overrides,
  }
}

function makeExec(agent, overrides = {}) {
  const controller = new AbortController()
  return {
    agent,
    signal: controller.signal,
    ...overrides,
  }
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agentmemhub-session-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeCtxForApply() {
  const registered = []
  const sections = []
  const ctx = {
    systemPrompt: {
      section(definition) {
        sections.push(definition)
        return () => {}
      },
    },
    tools: {
      register(definition) {
        registered.push(definition)
        return () => {}
      },
      restrict() {
        throw new Error('不得调用 tools.restrict 隐藏原生 memory_save')
      },
    },
    effect(fn) {
      fn()
    },
  }
  return { ctx, registered, sections }
}

test('配置默认值与非法值校验', () => {
  const config = resolveConfig(undefined)
  assert.equal(config.mode, 'both')
  assert.equal(config.memoryToolName, 'mcp__agentmemhub__memory_save')
  assert.equal(config.wrapperToolName, 'agentmemhub_memory_save')
  assert.equal(config.sectionOrder, 3150)
  assert.equal(config.mcpCommand, '')
  assert.deepEqual([...config.mcpArgs], ['-m', 'agentmemhub', 'mcp'])
  assert.equal(config.mcpRawToolName, 'memory_save')
  assert.equal(config.mcpCallTimeoutMs, 120000)
  assert.deepEqual({ ...config.mcpEnv }, {})

  assert.throws(() => resolveConfig({ mode: 'nope' }), /mode/)
  assert.throws(() => resolveConfig({ mcpCommand: 1 }), /mcpCommand/)
  assert.throws(() => resolveConfig({ mcpArgs: '-m agentmemhub' }), /mcpArgs/)
  assert.throws(() => resolveConfig({ mcpEnv: { A: 1 } }), /mcpEnv/)
  assert.throws(() => resolveConfig({ mcpRawToolName: 'bad name' }), /mcpRawToolName/)
  assert.throws(() => resolveConfig({ mcpCallTimeoutMs: 0 }), /mcpCallTimeoutMs/)
})

test('C-1/C-2 schema 不含 source_session_id；执行时强制写入当前会话 ID', async t => {
  const dir = makeTempDir(t)
  const recordPath = join(dir, 'record.jsonl')
  const tool = createWrapperTool(makeConfig({ mcpEnv: { FAKE_MCP_RECORD: recordPath } }))

  assert.equal(tool.name, 'agentmemhub_memory_save')
  assert.equal('source_session_id' in tool.parameters.properties, false)
  assert.equal(tool.parameters.additionalProperties, false)
  assert.doesNotMatch(JSON.stringify(tool.parameters), /source_session_id/)

  const agent = makeAgent('session-current')
  const value = await tool.execute(
    {
      content: '一条结论',
      importance: 'high',
      tags: ['a', 'b'],
      type: 'fact',
      topic: '主题',
      source_project: 'D:\\data\\proj',
      ttl_days: 7,
      note: '记录',
      source_session_id: 'dsh:session-spoofed',
      unknown_field: 'drop-me',
    },
    makeExec(agent),
  )

  const recorded = JSON.parse(readFileSync(recordPath, 'utf8').trim().split('\n')[0])
  assert.equal(recorded.name, 'memory_save')
  assert.equal(recorded.args.source_session_id, 'dsh:session-current')
  assert.equal(recorded.args.content, '一条结论')
  assert.equal(recorded.args.importance, 'high')
  assert.deepEqual(recorded.args.tags, ['a', 'b'])
  assert.equal(recorded.args.type, 'fact')
  assert.equal(recorded.args.topic, '主题')
  assert.equal(recorded.args.source_project, 'D:\\data\\proj')
  assert.equal(recorded.args.ttl_days, 7)
  assert.equal(recorded.args.note, '记录')
  assert.equal('unknown_field' in recorded.args, false)

  assert.equal(value.content[0].type, 'text')
  const returned = JSON.parse(value.content[0].text)
  assert.equal(returned.ok, true)
  assert.equal(returned.source_session_id, 'dsh:session-current')
  assert.deepEqual(tool.output.render({}, value), [{ type: 'text', text: value.content[0].text }])
  assert.deepEqual(tool.output.schema.required, ['content'])
})

test('C-5 source_project 原样透传，缺省时不用 header.cwd 自动填充', async t => {
  const dir = makeTempDir(t)
  const recordPath = join(dir, 'record.jsonl')
  const tool = createWrapperTool(makeConfig({ mcpEnv: { FAKE_MCP_RECORD: recordPath } }))
  const agent = makeAgent('session-a', { cwd: 'D:\\workspace-root' })

  await tool.execute({ content: '带项目', source_project: 'D:\\workspace-root\\project-x' }, makeExec(agent))
  await tool.execute({ content: '不带项目' }, makeExec(agent))

  const recorded = readFileSync(recordPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(recorded[0].args.source_project, 'D:\\workspace-root\\project-x')
  assert.equal('source_project' in recorded[1].args, false)
  assert.equal(recorded[1].args.source_session_id, 'dsh:session-a')
})

test('C-3 无 agent 或无合法会话 ID 时直接拒绝，不启动 MCP 子进程', async () => {
  const tool = createWrapperTool(makeConfig({ mcpCommand: 'Z:\\definitely-not-existing\\python.exe' }))
  await assert.rejects(tool.execute({ content: 'x' }, makeExec(undefined)), /无法取得当前 DSH 会话 ID/)
  await assert.rejects(
    tool.execute({ content: 'x' }, makeExec({ session: { id: 'session-bad\nid' } })),
    /无法取得当前 DSH 会话 ID/,
  )
  await assert.rejects(tool.execute({ content: 'x' }, makeExec({ session: {} })), /无法取得当前 DSH 会话 ID/)
})

test('未配置 mcpCommand 时给出可诊断错误，而不是会话 ID 问题', async () => {
  const tool = createWrapperTool({ mode: 'wrapper' })
  await assert.rejects(
    tool.execute({ content: 'x' }, makeExec(makeAgent('session-a'))),
    error => error instanceof Error && /MCP 通道未配置/.test(error.message) && /mcpCommand/.test(error.message),
  )
})

test('C-6 内层 MCP 业务错误（isError）原样透传为包装工具失败', async () => {
  const tool = createWrapperTool(makeConfig())
  await assert.rejects(
    tool.execute({ content: 'FAIL' }, makeExec(makeAgent('session-a'))),
    error => error instanceof Error && error.message === '写入未生效：相同内容已存在',
  )
})

test('C-7 MCP 工具未知时提示未就绪，JSON-RPC 其他错误带工具名', async () => {
  const missing = createWrapperTool(makeConfig({ mcpRawToolName: 'missing_tool' }))
  await assert.rejects(
    missing.execute({ content: 'x' }, makeExec(makeAgent('session-a'))),
    /AgentMemHub MCP 工具 "missing_tool" 未就绪/,
  )
  const wrongName = createWrapperTool(makeConfig({ mcpRawToolName: 'other_tool' }))
  // fake server 只认识 memory_save，因此 other_tool 也会返回 unknown tool。
  await assert.rejects(
    wrongName.execute({ content: 'x' }, makeExec(makeAgent('session-a'))),
    /未就绪/,
  )
})

test('MCP 子进程启动失败/返回前退出时给出明确诊断', async () => {
  const missingCommand = createWrapperTool(makeConfig({ mcpCommand: 'Z:\\no-such-dir\\python.exe' }))
  await assert.rejects(
    missingCommand.execute({ content: 'x' }, makeExec(makeAgent('session-a'))),
    error => error instanceof Error && /子进程启动失败|子进程在返回结果前退出/.test(error.message),
  )

  const crashing = createWrapperTool(makeConfig())
  await assert.rejects(
    crashing.execute({ content: 'CRASH' }, makeExec(makeAgent('session-a'))),
    /子进程在返回结果前退出/,
  )
})

test('C-6 取消信号中断调用并回收子进程', async () => {
  const tool = createWrapperTool(makeConfig({ mcpCallTimeoutMs: 10000 }))
  const controller = new AbortController()
  const promise = tool.execute(
    { content: 'HANG' },
    makeExec(makeAgent('session-a'), { signal: controller.signal }),
  )
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(promise, error => error?.name === 'AbortError')

  const alreadyAborted = new AbortController()
  alreadyAborted.abort()
  await assert.rejects(
    tool.execute({ content: 'x' }, makeExec(makeAgent('session-a'), { signal: alreadyAborted.signal })),
    error => error?.name === 'AbortError',
  )
})

test('MCP 调用超时会失败并回收子进程', async () => {
  const tool = createWrapperTool(makeConfig({ mcpCallTimeoutMs: 300 }))
  const started = Date.now()
  await assert.rejects(
    tool.execute({ content: 'HANG' }, makeExec(makeAgent('session-a'))),
    /AgentMemHub MCP 调用超时（300ms）/,
  )
  assert.ok(Date.now() - started < 5000)
})

test('C-4 两个并发调用分别使用各自会话 ID', async () => {
  const tool = createWrapperTool(makeConfig())
  const [a, b] = await Promise.all([
    tool.execute({ content: 'SLOW', note: 'a' }, makeExec(makeAgent('session-a'))),
    tool.execute({ content: 'SLOW', note: 'b' }, makeExec(makeAgent('session-b'))),
  ])
  const resultA = JSON.parse(a.content[0].text)
  const resultB = JSON.parse(b.content[0].text)
  assert.equal(resultA.source_session_id, 'dsh:session-a')
  assert.equal(resultB.source_session_id, 'dsh:session-b')
})

test('参数校验在启动 MCP 前生效；source_session_id 伪造字段被覆盖而不报错', async t => {
  const dir = makeTempDir(t)
  const recordPath = join(dir, 'record.jsonl')
  const tool = createWrapperTool(makeConfig({ mcpEnv: { FAKE_MCP_RECORD: recordPath } }))
  const exec = makeExec(makeAgent('session-a'))

  await assert.rejects(tool.execute({}, exec), /content 必须是非空字符串/)
  await assert.rejects(tool.execute({ content: '   ' }, exec), /content 必须是非空字符串/)
  await assert.rejects(tool.execute({ content: 'x', importance: 'urgent' }, exec), /importance/)
  await assert.rejects(tool.execute({ content: 'x', tags: 'a,b' }, exec), /tags/)
  await assert.rejects(tool.execute({ content: 'x', ttl_days: 3651 }, exec), /ttl_days/)

  const value = await tool.execute({ content: 'x', source_session_id: 'dsh:evil' }, exec)
  assert.equal(JSON.parse(value.content[0].text).source_session_id, 'dsh:session-a')
  const recorded = readFileSync(recordPath, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].args.source_session_id, 'dsh:session-a')
})

test('apply(both) 不隐藏原生工具，只注册包装工具与提示段', () => {
  const { ctx, registered, sections } = makeCtxForApply()
  apply(ctx, resolveConfig(makeConfig({ mode: 'both' })))
  assert.equal(sections.length, 1)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'agentmemhub_memory_save')
})

test('callAgentMemHubMcpSave 可直接调用并返回规范 MCP 结果', async () => {
  const result = await callAgentMemHubMcpSave(
    makeConfig({ mode: 'wrapper' }),
    { content: '直接调用', source_session_id: 'dsh:session-direct' },
    new AbortController().signal,
  )
  assert.equal(result.content[0].type, 'text')
  assert.equal(JSON.parse(result.content[0].text).source_session_id, 'dsh:session-direct')
})
