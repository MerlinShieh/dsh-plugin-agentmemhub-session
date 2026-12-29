/**
 * AgentMemHub 会话上下文插件（DSH Host-only）。
 *
 * A：在系统提示里动态给出当前会话 ID，供模型调用原生 memory_save 时显式传参。
 * C：注册 agentmemhub_memory_save 包装工具，调用时只从 exec.agent.session.id 取会话 ID，
 *    自动覆盖 source_session_id，不依赖模型记忆或模型传入的值；通过插件自有的
 *    AgentMemHub stdio MCP 通道写入（C2）。
 *
 * 约束：
 * - 不自动填写 source_project（session.header.cwd 是工作区根，不等于项目根）。
 * - 不隐藏原生 memory_save（C1），原生回退仍可用。
 * - 不使用模块级“最近会话”缓存，不读会话日志，不扫描 ~/.dsh/sessions。
 * - C2 原因：把内层调用注册表工具（C1）放在 DSH Auto 权限预设下时，auto-review 要求
 *   内层调用也出现在 session 的 tool/call 日志里；不写日志会失败，写日志又会在会话
 *   表面多出无对应 assistant tool-call 的 tool/result。因此改走独立 MCP 通道，
 *   外层包装工具仍完整接受 DSH 的权限与审查。
 */
import { spawn } from 'node:child_process'

export const name = 'dsh-plugin-agentmemhub-session'
export const inject = ['systemPrompt', 'tools']

const DEFAULT_MODE = 'both'
const DEFAULT_MEMORY_TOOL_NAME = 'mcp__agentmemhub__memory_save'
const DEFAULT_WRAPPER_TOOL_NAME = 'agentmemhub_memory_save'
const DEFAULT_SECTION_ORDER = 3150
const DEFAULT_MCP_ARGS = Object.freeze(['-m', 'agentmemhub', 'mcp'])
const DEFAULT_MCP_RAW_TOOL_NAME = 'memory_save'
const DEFAULT_MCP_CALL_TIMEOUT_MS = 120000
const WEB_API_PATH = '/dsh-plugin-agentmemhub-session/api'
const MAX_WEB_BODY_BYTES = 1024 * 1024
const SECTION_NAME = 'agentmemhub:session-context'
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]+$/
const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]+$/
const MAX_SESSION_ID_LENGTH = 200
const MODES = new Set(['prompt', 'wrapper', 'both'])

/** 包装工具允许模型传入、且会原样透传给 memory_save 的字段（source_session_id 由代码强制写入）。 */
const PAYLOAD_FIELDS = [
  'content',
  'importance',
  'tags',
  'type',
  'topic',
  'supersedes',
  'source_project',
  'ttl_days',
  'note',
]

/** 包装工具的参数 schema：刻意不包含 source_session_id。 */
const WRAPPER_PARAMETERS = {
  type: 'object',
  properties: {
    content: {
      type: 'string',
      description: '要保存的记忆内容（一句话结论或事实，可含少量上下文）',
    },
    importance: {
      type: 'string',
      enum: ['high', 'normal', 'low'],
      description: '重要度档位（可选，不传=normal），决定记忆的初始价值分。high=技术沉淀/踩坑解法/架构决策/关键配置变更，或用户明确要求记住的；normal=一般结论；low=临时性、局部细节。',
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: '可选标签（如项目名、领域、技术栈），存库供面板筛选与溯源；引擎不解释标签语义，纯透传。',
    },
    type: {
      type: 'string',
      enum: ['decision', 'fact', 'preference', 'lesson'],
      description: '（可选）记忆类型，不传=fact。decision=做出的决策/选型；fact=事实/结论/技术沉淀；preference=偏好/约定；lesson=踩坑/教训。',
    },
    topic: {
      type: 'string',
      description: '（可选）主题标签，落到蒸馏表的 topic 列（面板分组与 wiki 正文前缀都用它）。',
    },
    supersedes: {
      type: 'integer',
      description: '（可选）被这条记忆取代的旧记忆数字 id；仅在确定旧结论已过时时传。传错会归档无关旧记忆。',
    },
    source_project: {
      type: 'string',
      description: '（可选）项目标识，决定记忆归入哪个项目桶（wiki L1 的编译单位）。知道正在修改的项目根目录时传绝对路径，或服务端编码/逻辑名；不知道就不要传，不会用会话工作区目录自动填充。',
    },
    ttl_days: {
      type: 'integer',
      minimum: 0,
      maximum: 3650,
      description: '（可选）显式过期天数；缺省或 0 表示永不过期。仅用于确属短期的结论。',
    },
    note: {
      type: 'string',
      description: '（可选）写给 AgentMemHub 审计日志的一句话意图；不参与检索与存储。',
    },
  },
  required: ['content'],
  additionalProperties: false,
}

/** 包装工具的规范输出 schema，与 MCP 结果结构对齐。 */
const WRAPPER_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    content: {
      type: 'array',
      items: {},
      description: 'MCP content blocks in order.',
    },
    structuredContent: {},
  },
  required: ['content'],
  additionalProperties: false,
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 会话 ID 只允许常见标识字符，禁止换行、反引号、模板注入字符。
 * 非法或缺失时返回空串，由调用方决定不渲染/拒绝写入。
 */
export function normalizeSessionId(raw) {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (!id || id.length > MAX_SESSION_ID_LENGTH) return ''
  return SESSION_ID_PATTERN.test(id) ? id : ''
}

function readToolName(value, fallback, field) {
  const name = value === undefined ? fallback : value
  if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name)) {
    throw new Error(`dsh-plugin-agentmemhub-session: 配置项 ${field} 必须是合法的工具名（[A-Za-z0-9_-]+）`)
  }
  return name
}

/** 校验并补全插件配置，返回冻结后的配置对象。 */
export function resolveConfig(raw) {
  const input = isRecord(raw) ? raw : {}
  const mode = input.mode === undefined ? DEFAULT_MODE : input.mode
  if (!MODES.has(mode)) {
    throw new Error(`dsh-plugin-agentmemhub-session: 配置项 mode 必须是 prompt、wrapper 或 both，收到 ${JSON.stringify(mode)}`)
  }
  const memoryToolName = readToolName(input.memoryToolName, DEFAULT_MEMORY_TOOL_NAME, 'memoryToolName')
  const wrapperToolName = readToolName(input.wrapperToolName, DEFAULT_WRAPPER_TOOL_NAME, 'wrapperToolName')
  if (wrapperToolName === memoryToolName) {
    throw new Error('dsh-plugin-agentmemhub-session: wrapperToolName 不能与 memoryToolName 相同')
  }
  const sectionOrder = input.sectionOrder === undefined ? DEFAULT_SECTION_ORDER : input.sectionOrder
  if (typeof sectionOrder !== 'number' || !Number.isFinite(sectionOrder)) {
    throw new Error('dsh-plugin-agentmemhub-session: 配置项 sectionOrder 必须是有限数字')
  }

  const mcpCommand = input.mcpCommand === undefined ? '' : input.mcpCommand
  if (typeof mcpCommand !== 'string') {
    throw new Error('dsh-plugin-agentmemhub-session: 配置项 mcpCommand 必须是字符串')
  }
  const mcpArgs = input.mcpArgs === undefined ? [...DEFAULT_MCP_ARGS] : input.mcpArgs
  if (!Array.isArray(mcpArgs) || mcpArgs.some(arg => typeof arg !== 'string')) {
    throw new Error('dsh-plugin-agentmemhub-session: 配置项 mcpArgs 必须是字符串数组')
  }
  const mcpCwd = input.mcpCwd === undefined ? '' : input.mcpCwd
  if (typeof mcpCwd !== 'string') {
    throw new Error('dsh-plugin-agentmemhub-session: 配置项 mcpCwd 必须是字符串')
  }
  const mcpEnv = input.mcpEnv === undefined ? {} : input.mcpEnv
  if (!isRecord(mcpEnv) || Object.values(mcpEnv).some(value => typeof value !== 'string')) {
    throw new Error('dsh-plugin-agentmemhub-session: 配置项 mcpEnv 必须是字符串到字符串的映射')
  }
  const mcpRawToolName = readToolName(input.mcpRawToolName, DEFAULT_MCP_RAW_TOOL_NAME, 'mcpRawToolName')
  const mcpCallTimeoutMs = input.mcpCallTimeoutMs === undefined
    ? DEFAULT_MCP_CALL_TIMEOUT_MS
    : input.mcpCallTimeoutMs
  if (!Number.isInteger(mcpCallTimeoutMs) || mcpCallTimeoutMs <= 0 || mcpCallTimeoutMs > 600000) {
    throw new Error('dsh-plugin-agentmemhub-session: 配置项 mcpCallTimeoutMs 必须是 1 到 600000 之间的整数')
  }

  return Object.freeze({
    mode,
    memoryToolName,
    wrapperToolName,
    sectionOrder,
    mcpCommand: mcpCommand.trim(),
    mcpArgs: Object.freeze([...mcpArgs]),
    mcpCwd: mcpCwd.trim(),
    mcpEnv: Object.freeze({ ...mcpEnv }),
    mcpRawToolName,
    mcpCallTimeoutMs,
  })
}

/** 按本次组装传入的 session 动态渲染提示段；无合法 ID 时返回空串。 */
export function renderPrompt(assembly, rawConfig) {
  const config = resolveConfig(rawConfig)
  if (config.mode === 'wrapper') return ''
  const id = normalizeSessionId(assembly?.session?.id)
  if (!id) return ''

  const current = `dsh:${id}`
  const lines = ['## AgentMemHub 记忆写入', '']
  if (config.mode === 'both') {
    lines.push(`写入 AgentMemHub 记忆时，优先调用 \`${config.wrapperToolName}\`；它会自动绑定当前 DSH 会话，不要传 \`source_session_id\`。`)
    lines.push(`如果改用 \`${config.memoryToolName}\`，必须把 \`source_session_id\` 设为 \`${current}\`；不要用最近活跃会话、父会话或猜测值替代，也不要为此运行 shell。`)
  } else {
    lines.push(`当前 DSH 会话 ID 是 \`${current}\`。`)
    lines.push(`调用 \`${config.memoryToolName}\` 时，必须把 \`source_session_id\` 设为这个值。不要用最近活跃会话、父会话或猜测值替代，也不要为此运行 shell。`)
  }
  lines.push('知道正在修改的项目根目录时，再显式传 `source_project`（绝对路径）；会话的 cwd 是工作区根，不等于项目根。')
  return lines.join('\n')
}

function validateWrapperArgs(args) {
  if (!isRecord(args)) throw new Error('参数必须是一个对象')
  if (typeof args.content !== 'string' || args.content.trim() === '') {
    throw new Error('content 必须是非空字符串')
  }
  if (args.importance !== undefined && !['high', 'normal', 'low'].includes(args.importance)) {
    throw new Error('importance 必须是 high、normal 或 low')
  }
  if (args.tags !== undefined && (!Array.isArray(args.tags) || args.tags.some(tag => typeof tag !== 'string'))) {
    throw new Error('tags 必须是字符串数组')
  }
  if (args.type !== undefined && !['decision', 'fact', 'preference', 'lesson'].includes(args.type)) {
    throw new Error('type 必须是 decision、fact、preference 或 lesson')
  }
  if (args.topic !== undefined && typeof args.topic !== 'string') {
    throw new Error('topic 必须是字符串')
  }
  if (args.supersedes !== undefined && !Number.isInteger(args.supersedes)) {
    throw new Error('supersedes 必须是整数')
  }
  if (args.source_project !== undefined && typeof args.source_project !== 'string') {
    throw new Error('source_project 必须是字符串')
  }
  if (args.ttl_days !== undefined
    && (!Number.isInteger(args.ttl_days) || args.ttl_days < 0 || args.ttl_days > 3650)) {
    throw new Error('ttl_days 必须是 0 到 3650 之间的整数')
  }
  if (args.note !== undefined && typeof args.note !== 'string') {
    throw new Error('note 必须是字符串')
  }
}

/** 只拷贝白名单字段；source_session_id 与未知字段会被丢弃，随后由调用方写入当前会话 ID。 */
function buildMemoryPayload(args) {
  const payload = {}
  for (const field of PAYLOAD_FIELDS) {
    if (args[field] !== undefined) payload[field] = args[field]
  }
  return payload
}

function extractTextBlocks(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else if (isRecord(block) && block.type === 'image') {
      parts.push('[image result omitted from text rendering]')
    } else if (isRecord(block) && block.type === 'resource_link') {
      parts.push(`Resource link: ${block.name ?? ''} (${block.uri ?? ''})`)
    } else if (block !== undefined) {
      parts.push(JSON.stringify(block))
    }
  }
  return parts.join('\n')
}

function describeError(error, depth = 0) {
  if (depth > 4) return String(error)
  if (error instanceof AggregateError) {
    return error.errors.map(inner => describeError(inner, depth + 1)).join('; ')
  }
  if (error instanceof Error) {
    const code = typeof error.code === 'string' ? `${error.code}: ` : ''
    const head = `${code}${error.message}`.trim()
    const cause = error.cause !== undefined ? ` | cause: ${describeError(error.cause, depth + 1)}` : ''
    return `${head || error.name}${cause}`
  }
  if (isRecord(error)) {
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return String(error)
}

function normalizeInnerValue(value) {
  if (isRecord(value) && Array.isArray(value.content)) {
    const normalized = { content: value.content }
    if (Object.hasOwn(value, 'structuredContent')) normalized.structuredContent = value.structuredContent
    return normalized
  }
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return { content: [{ type: 'text', text: text ?? 'null' }] }
}

/**
 * 通过插件自有的 AgentMemHub stdio MCP 通道调用一次 MCP 工具。
 * 每次调用启动一个子进程，逐行 JSON-RPC（initialize → notifications/initialized → tools/call），
 * 取得结果或失败/取消/超时后立即回收子进程，不保留常驻连接。
 */
export function callAgentMemHubMcp(rawConfig, toolName, toolArgs, signal) {
  const config = resolveConfig(rawConfig)
  if (typeof toolName !== 'string' || !TOOL_NAME_PATTERN.test(toolName)) {
    return Promise.reject(new Error(`AgentMemHub MCP 工具名无效：${String(toolName)}`))
  }
  if (!config.mcpCommand) {
    return Promise.reject(new Error('AgentMemHub MCP 通道未配置：请在插件配置中设置 mcpCommand（AgentMemHub 的 Python 可执行文件）。'))
  }
  if (signal?.aborted) {
    try {
      signal.throwIfAborted()
    } catch (error) {
      return Promise.reject(error)
    }
  }

  return new Promise((resolve, reject) => {
    let settled = false
    let child
    let timer
    let buffer = ''
    let stderr = ''
    let stray = ''

    const finish = (error, result) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      try { child?.stdin?.end() } catch {}
      try { child?.kill() } catch {}
      if (error) reject(error)
      else resolve(result)
    }

    const onAbort = () => {
      try {
        signal.throwIfAborted()
      } catch (error) {
        finish(error)
      }
    }

    try {
      child = spawn(config.mcpCommand, config.mcpArgs, {
        cwd: config.mcpCwd || undefined,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...config.mcpEnv },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      finish(new Error(`AgentMemHub MCP 子进程启动失败：${describeError(error)}`, { cause: error }))
      return
    }

    const send = (message) => {
      child.stdin.write(`${JSON.stringify(message)}\n`, 'utf8')
    }

    const handleLine = (line) => {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        stray = `${stray}\n${line}`.slice(-4000)
        return
      }
      if (!isRecord(message)) return

      if (message.id === 1) {
        try {
          send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
          send({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: toolName, arguments: isRecord(toolArgs) ? toolArgs : {} },
          })
        } catch (error) {
          finish(new Error(`向 AgentMemHub MCP 发送请求失败：${describeError(error)}`, { cause: error }))
        }
        return
      }
      if (message.id !== 2) return

      if (message.error !== undefined) {
        const detail = isRecord(message.error)
          ? (typeof message.error.message === 'string' ? message.error.message : JSON.stringify(message.error))
          : String(message.error)
        if (/unknown tool|not found|UNKNOWN_TOOL/i.test(detail)) {
          finish(new Error(`AgentMemHub MCP 工具 "${toolName}" 未就绪：${detail}`))
        } else {
          finish(new Error(`AgentMemHub MCP 工具 "${toolName}" 调用失败：${detail}`))
        }
        return
      }
      const result = message.result
      if (!isRecord(result)) {
        finish(new Error('AgentMemHub MCP 返回了无效结果（缺少 result 对象）'))
        return
      }
      if (result.isError === true) {
        const text = extractTextBlocks(result.content)
        finish(new Error(text || `AgentMemHub MCP 工具 "${toolName}" 返回错误（未提供错误文本）`))
        return
      }
      finish(undefined, result)
    }

    child.on('error', error => {
      finish(new Error(`AgentMemHub MCP 子进程启动失败：${describeError(error)}`, { cause: error }))
    })
    child.stdin.on('error', () => {})
    child.stderr.on('data', chunk => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-8000)
    })
    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8')
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '').trim()
        buffer = buffer.slice(index + 1)
        if (line && !settled) handleLine(line)
      }
    })
    child.on('exit', (code, exitSignal) => {
      if (settled) return
      const detail = [stderr.trim(), stray.trim()].filter(Boolean).join(' | ').slice(-1500)
      finish(new Error(
        `AgentMemHub MCP 子进程在返回结果前退出（code=${code === null ? 'null' : code}, signal=${exitSignal === null ? 'null' : exitSignal}）`
        + (detail ? `：${detail}` : ''),
      ))
    })

    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      finish(new Error(`AgentMemHub MCP 调用超时（${config.mcpCallTimeoutMs}ms）`))
    }, config.mcpCallTimeoutMs)

    try {
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'dsh-plugin-agentmemhub-session', version: '0.1.0' },
        },
      })
    } catch (error) {
      finish(new Error(`向 AgentMemHub MCP 发送 initialize 失败：${describeError(error)}`, { cause: error }))
    }
  })
}

/** 通过插件自有的 AgentMemHub stdio MCP 通道调用一次 memory_save（包装工具与应用共用）。 */
export function callAgentMemHubMcpSave(rawConfig, payload, signal) {
  const config = resolveConfig(rawConfig)
  return callAgentMemHubMcp(config, config.mcpRawToolName, payload, signal)
}

/**
 * 前端面板使用的统一操作：status / search / save。
 * 与 Agent 工具共用同一条 stdio MCP 通道；面板写入不设置 source_session_id。
 */
export async function runAgentMemHubUiAction(rawConfig, action, payload, signal) {
  const config = resolveConfig(rawConfig)
  const input = isRecord(payload) ? payload : {}

  if (action === 'status') {
    const result = await callAgentMemHubMcp(config, 'memory_stats', {}, signal)
    return { text: extractTextBlocks(result.content) }
  }

  if (action === 'search') {
    const query = typeof input.query === 'string' ? input.query.trim() : ''
    if (!query) throw new Error('请输入要搜索的关键词或问题')
    if (query.length > 2000) throw new Error('搜索问题不能超过 2000 个字符')
    const topK = input.topK === undefined ? 8 : input.topK
    if (!Number.isInteger(topK) || topK < 1 || topK > 30) {
      throw new Error('topK 必须是 1 到 30 之间的整数')
    }
    const origin = input.origin === undefined ? '' : input.origin
    if (origin !== '' && origin !== 'native' && origin !== 'external') {
      throw new Error('origin 只能是 native、external 或留空')
    }
    const args = { query, topK }
    if (origin !== '') args.origin = origin
    if (typeof input.note === 'string' && input.note.trim() !== '') args.note = input.note.trim()
    const result = await callAgentMemHubMcp(config, 'memory_search', args, signal)
    return { text: extractTextBlocks(result.content) }
  }

  if (action === 'save') {
    validateWrapperArgs(input)
    const args = buildMemoryPayload(input)
    // 面板写入由用户直接发起，不属于某个 Agent 会话；不伪造来源会话，由 AgentMemHub 按其规则处理。
    const result = await callAgentMemHubMcp(config, config.mcpRawToolName, args, signal)
    return { text: extractTextBlocks(result.content) }
  }

  throw new Error(`未知操作：${String(action)}`)
}

function isTrustedWebRequest(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  const host = req.headers.host
  if (typeof host !== 'string') return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    let done = false
    req.on('data', (chunk) => {
      if (done) return
      size += chunk.length
      if (size > MAX_WEB_BODY_BYTES) {
        done = true
        resolve({ ok: false, status: 413, error: '请求体过大' })
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      done = true
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim() === '') {
        resolve({ ok: false, status: 400, error: '请求体为空' })
        return
      }
      try {
        resolve({ ok: true, value: JSON.parse(raw) })
      } catch {
        resolve({ ok: false, status: 400, error: '请求体不是合法 JSON' })
      }
    })
    req.on('error', () => {
      if (done) return
      done = true
      resolve({ ok: false, status: 400, error: '读取请求体失败' })
    })
  })
}

function sendJsonResponse(res, status, body) {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

function statusForUiError(message) {
  if (/MCP 通道未配置/.test(message)) return 503
  if (/超时/.test(message)) return 504
  if (/^(content|importance|tags|type|topic|supersedes|source_project|ttl_days|note)\b/.test(message)
    || /^(参数必须|请输入要搜索|搜索问题不能超过|topK |origin |未知操作)/.test(message)) {
    return 400
  }
  return 502
}

/** 前端面板的同源 Host API：POST { action: 'status' | 'search' | 'save', ... }。 */
export async function handleAgentMemHubWebApi(rawConfig, req, res) {
  const config = resolveConfig(rawConfig)
  if (req.method !== 'POST') {
    res.setHeader?.('allow', 'POST')
    sendJsonResponse(res, 405, { ok: false, error: '只支持 POST' })
    return
  }
  if (!isTrustedWebRequest(req)) {
    sendJsonResponse(res, 403, { ok: false, error: 'forbidden' })
    return
  }
  const body = await readJsonBody(req)
  if (!body.ok) {
    sendJsonResponse(res, body.status, { ok: false, error: body.error })
    return
  }
  if (!isRecord(body.value)) {
    sendJsonResponse(res, 400, { ok: false, error: '请求体必须是 JSON 对象' })
    return
  }

  const controller = new AbortController()
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on?.('close', onClose)
  try {
    const result = await runAgentMemHubUiAction(config, body.value.action, body.value, controller.signal)
    sendJsonResponse(res, 200, { ok: true, ...result })
  } catch (error) {
    if (controller.signal.aborted) return
    const message = error instanceof Error ? error.message : String(error)
    sendJsonResponse(res, statusForUiError(message), { ok: false, error: message })
  } finally {
    res.removeListener?.('close', onClose)
  }
}

/** 构造包装工具定义（不注册，便于单测）。 */
export function createWrapperTool(rawConfig) {
  const config = resolveConfig(rawConfig)
  return {
    name: config.wrapperToolName,
    description: `保存一条 AgentMemHub 记忆；自动把当前 DSH 会话记作来源会话，无需也不能指定 source_session_id。知道正在修改的项目根目录时请显式传 source_project（绝对路径）；未传时不会自动填写工作区目录。`,
    parameters: WRAPPER_PARAMETERS,
    output: {
      schema: WRAPPER_OUTPUT_SCHEMA,
      render(_args, value) {
        const text = extractTextBlocks(value?.content)
        return [{
          type: 'text',
          text: text || `(${config.wrapperToolName} returned no model-visible content)`,
        }]
      },
    },
    async execute(args, exec) {
      const sid = normalizeSessionId(exec?.agent?.session?.id)
      if (!sid) {
        throw new Error('无法取得当前 DSH 会话 ID，已拒绝写入 AgentMemHub（未调用 memory_save）。')
      }
      validateWrapperArgs(args)
      const payload = buildMemoryPayload(args)
      // 无条件用调用方 Agent 的会话 ID 覆盖，模型无法伪造或绕过。
      payload.source_session_id = `dsh:${sid}`

      const signal = exec.signal
      if (signal?.aborted) signal.throwIfAborted?.()

      let result
      try {
        result = await callAgentMemHubMcpSave(config, payload, signal)
      } catch (error) {
        if (signal?.aborted) signal.throwIfAborted?.()
        throw error
      }

      if (signal?.aborted) signal.throwIfAborted?.()
      return normalizeInnerValue(result)
    },
  }
}

/** Cordis 插件入口：按 mode 注册系统提示段与/或包装工具。 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  if (config.mode !== 'wrapper') {
    ctx.effect(() => ctx.systemPrompt.section({
      name: SECTION_NAME,
      order: config.sectionOrder,
      interpolate: false,
      text: assembly => renderPrompt(assembly, config),
    }), 'agentmemhub-session: prompt section')
  }
  if (config.mode !== 'prompt') {
    ctx.effect(
      () => ctx.tools.register(createWrapperTool(config)),
      'agentmemhub-session: wrapper tool',
    )
  }

  // 前端入口的 Host API：可选依赖 webServer，CLI/无 Web 载体的组合仍可使用 A/C 工具能力。
  const attachWebApi = (scope, webServer) => {
    scope.effect(() => webServer.register({
      kind: 'prefix',
      path: WEB_API_PATH,
      handler: (req, res) => handleAgentMemHubWebApi(config, req, res),
    }), 'agentmemhub-session: web API')
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], scope => attachWebApi(scope, scope.webServer))
  } else if (typeof ctx.get === 'function') {
    const webServer = ctx.get('webServer')
    if (webServer !== undefined) attachWebApi(ctx, webServer)
  }
}
