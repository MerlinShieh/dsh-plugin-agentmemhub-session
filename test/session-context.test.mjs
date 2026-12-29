import test from 'node:test'
import assert from 'node:assert/strict'

import {
  apply,
  normalizeSessionId,
  renderPrompt,
  resolveConfig,
} from '../index.js'

function makeCtx() {
  const sections = new Map()
  const tools = new Map()
  const disposers = []
  const ctx = {
    systemPrompt: {
      section(definition) {
        sections.set(definition.name, definition)
        return () => {
          if (sections.get(definition.name) === definition) sections.delete(definition.name)
        }
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {
          if (tools.get(definition.name) === definition) tools.delete(definition.name)
        }
      },
      execute() {
        throw new Error('包装工具不应在内层 MCP 未就绪时被调用')
      },
      restrict() {
        throw new Error('C1 不得隐藏原生 memory_save 工具')
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }
  return {
    ctx,
    sections,
    tools,
    disposeAll() {
      for (const dispose of disposers.splice(0).reverse()) dispose()
    },
  }
}

test('A-1 按本次组装的会话渲染各自的 ID', () => {
  const config = { mode: 'prompt', memoryToolName: 'mcp__agentmemhub__memory_save' }
  const a = renderPrompt({ session: { id: 'session-aaa' } }, config)
  const b = renderPrompt({ session: { id: 'session-bbb' } }, config)

  assert.match(a, /dsh:session-aaa/)
  assert.doesNotMatch(a, /session-bbb/)
  assert.match(b, /dsh:session-bbb/)
  assert.doesNotMatch(b, /session-aaa/)
  assert.match(a, /mcp__agentmemhub__memory_save/)
  assert.match(a, /source_session_id/)
  assert.match(a, /source_project/)
  assert.match(a, /不要为此运行 shell/)
})

test('A-2 无会话或非法会话 ID 时返回空串', () => {
  const config = { mode: 'both' }
  assert.equal(renderPrompt({}, config), '')
  assert.equal(renderPrompt({ session: {} }, config), '')
  assert.equal(renderPrompt({ session: { id: '' } }, config), '')
  assert.equal(renderPrompt({ session: { id: 'session-a\n## 注入' } }, config), '')
  assert.equal(renderPrompt({ session: { id: 'session-`x`' } }, config), '')
  assert.equal(renderPrompt({ session: { id: 'x'.repeat(201) } }, config), '')
})

test('会话 ID 只保留合法标识字符', () => {
  assert.equal(normalizeSessionId(' session-123_abc.def:ghi '), 'session-123_abc.def:ghi')
  assert.equal(normalizeSessionId('session-123 abc'), '')
  assert.equal(normalizeSessionId(null), '')
  assert.equal(normalizeSessionId(123), '')
})

test('both 模式提示首选包装工具，原生工具作为显式带 ID 的回退', () => {
  const text = renderPrompt({ session: { id: 'session-abc' } }, { mode: 'both' })
  assert.match(text, /优先调用 `agentmemhub_memory_save`/)
  assert.match(text, /不要传 `source_session_id`/)
  assert.match(text, /mcp__agentmemhub__memory_save/)
  assert.match(text, /dsh:session-abc/)
  assert.equal(renderPrompt({ session: { id: 'session-abc' } }, { mode: 'wrapper' }), '')
})

test('配置默认值与非法值校验', () => {
  const config = resolveConfig(undefined)
  assert.equal(config.mode, 'both')
  assert.equal(config.memoryToolName, 'mcp__agentmemhub__memory_save')
  assert.equal(config.wrapperToolName, 'agentmemhub_memory_save')
  assert.equal(config.sectionOrder, 3150)
  assert.equal(config.mcpCommand, '')
  assert.deepEqual([...config.mcpArgs], ['-m', 'agentmemhub', 'mcp'])
  assert.throws(() => resolveConfig({ mode: 'nope' }), /mode/)
  assert.throws(() => resolveConfig({ memoryToolName: 'bad name' }), /memoryToolName/)
  assert.throws(() => resolveConfig({ wrapperToolName: 'bad name' }), /wrapperToolName/)
  assert.throws(
    () => resolveConfig({ memoryToolName: 'same_tool', wrapperToolName: 'same_tool' }),
    /不能与 memoryToolName 相同/,
  )
  assert.throws(() => resolveConfig({ sectionOrder: Number.NaN }), /sectionOrder/)
})

test('apply(both) 注册动态 section 与包装工具，interpolate=false 且可卸载', () => {
  const { ctx, sections, tools, disposeAll } = makeCtx()
  apply(ctx, {
    mode: 'both',
    memoryToolName: 'mcp__agentmemhub__memory_save',
    wrapperToolName: 'agentmemhub_memory_save',
    sectionOrder: 3150,
  })

  assert.equal(sections.size, 1)
  assert.equal(tools.size, 1)
  const section = sections.get('agentmemhub:session-context')
  assert.ok(section)
  assert.equal(section.order, 3150)
  assert.equal(section.interpolate, false)
  assert.equal(typeof section.text, 'function')
  assert.match(section.text({ session: { id: 'session-first' } }), /dsh:session-first/)
  assert.match(section.text({ session: { id: 'session-second' } }), /dsh:session-second/)
  assert.equal(section.text({}), '')
  assert.ok(tools.has('agentmemhub_memory_save'))

  disposeAll()
  assert.equal(sections.size, 0)
  assert.equal(tools.size, 0)
  // 卸载后注册表已清空，不会再把旧注册的提示交给新装配。
  assert.equal(sections.has('agentmemhub:session-context'), false)
})

test('apply(prompt) 只注册提示段；apply(wrapper) 只注册包装工具', () => {
  const prompt = makeCtx()
  apply(prompt.ctx, { mode: 'prompt' })
  assert.equal(prompt.sections.size, 1)
  assert.equal(prompt.tools.size, 0)

  const wrapper = makeCtx()
  apply(wrapper.ctx, { mode: 'wrapper' })
  assert.equal(wrapper.sections.size, 0)
  assert.equal(wrapper.tools.size, 1)
})

test('两个会话并发装配互不串值', async () => {
  const config = resolveConfig({ mode: 'both' })
  const sessions = ['session-one', 'session-two', 'session-three']
  const outputs = await Promise.all(sessions.map(async id => {
    await Promise.resolve()
    return renderPrompt({ session: { id } }, config)
  }))
  outputs.forEach((text, index) => {
    assert.match(text, new RegExp(`dsh:${sessions[index]}`))
    for (const other of sessions) {
      if (other !== sessions[index]) assert.doesNotMatch(text, new RegExp(other))
    }
  })
})
