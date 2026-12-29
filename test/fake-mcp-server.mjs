// 测试用最小 AgentMemHub stdio MCP 服务器：逐行 JSON-RPC，模拟 memory_save 的成功/失败/挂起/崩溃。
import readline from 'node:readline'
import fs from 'node:fs'

const recordPath = process.env.FAKE_MCP_RECORD
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

rl.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  if (message.id === undefined || message.id === null) return

  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-agentmemhub', version: '0.0.0' },
      },
    })
    return
  }

  if (message.method === 'tools/call') {
    const name = message.params?.name
    const args = message.params?.arguments ?? {}
    if (recordPath) fs.appendFileSync(recordPath, `${JSON.stringify({ name, args })}\n`, 'utf8')
    if (name === 'memory_stats') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: '记忆索引可用（测试）：episodes=1, traces=2' }] },
      })
      return
    }
    if (name === 'memory_search') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              query: args.query,
              topK: args.topK,
              origin: args.origin ?? null,
              has_note: Object.hasOwn(args, 'note'),
            }),
          }],
        },
      })
      return
    }
    if (name !== 'memory_save') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unknown tool: ${name}` } })
      return
    }
    if (args.content === 'FAIL') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: '写入未生效：相同内容已存在' }], isError: true },
      })
      return
    }
    if (args.content === 'HANG') return
    if (args.content === 'CRASH') {
      process.stderr.write('fake server crashed\n')
      process.exit(3)
    }
    const delay = args.content === 'SLOW' ? 150 : 0
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              source_session_id: args.source_session_id,
              content: args.content,
              importance: args.importance,
              has_source_project: Object.hasOwn(args, 'source_project'),
              source_project: args.source_project,
            }),
          }],
        },
      })
    }, delay)
    return
  }

  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unknown method: ${message.method}` } })
})
