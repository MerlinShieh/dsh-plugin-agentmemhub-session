# dsh-plugin-agentmemhub-session

DSH Host-only 插件：让 AgentMemHub 直写记忆稳定带上**写入方 DSH 会话的真实 ID**，不再依赖服务端“扫描最近活跃会话”的推断。

适用 DSH：`>=0.4.0-rc.1 <0.5.0-0`（`engines.dsh` 已声明）。Node：`>=20`。无运行时依赖、无额外常驻服务或端口。

## 它做什么

| 模式 | 行为 |
|---|---|
| **A：系统提示注入** | 每次组装系统提示时，用**本次组装传入的** `session.id` 动态渲染一段 `agentmemhub:session-context`（`order: 3150`、`interpolate: false`）。提示里直接给出 `dsh:<Session.id>`，模型调用原生 `mcp__agentmemhub__memory_save` 时据此显式传 `source_session_id`，无需为取 ID 运行 shell。 |
| **C：包装工具（C2 独立 MCP 通道）** | 注册 `agentmemhub_memory_save` 工具，schema 不包含 `source_session_id`；执行时只从 `exec.agent.session.id` 取值，构造 `source_session_id = dsh:<id>` 后通过插件自有的 AgentMemHub stdio MCP 通道调用 `memory_save`。每次调用启动一个 MCP 子进程（逐行 JSON-RPC：`initialize` → `notifications/initialized` → `tools/call`），成功后回收；子进程继承取消/超时。 |

默认 `mode: both`（A+C）：Skill 首选包装工具；若模型仍调用原生工具，A 的提示要求它传当前会话 ID 作为兜底。

### 为什么用自有 stdio 通道（C2）而不是内层 `ctx.tools.execute()`（C1）

设计文档优先尝试 C1：包装工具内通过 `ctx.tools.execute()` 再调用已注册的 `mcp__agentmemhub__memory_save`。在 DSH `0.4.0-rc.1` 的 **Auto 权限预设**下实测该路径不可行：`dsh-experimental-auto-review` 要求每个原生调用在 session 的 `tool/call` 日志中有对应记录；内层调用不写 `log` 时会以 `auto-review: the pending root call is missing or ambiguous in the session log` 失败，调用主体不会执行。若给内层传 `log`，又会在会话表面额外追加一条没有对应 assistant tool-call 的 `tool/result`，可能破坏后续模型请求。

因此按设计文档 §4.6 的失败预案改为 C2：包装工具自己持有到 AgentMemHub MCP 的独立通道。外层 `agentmemhub_memory_save` 仍是 DSH 原生工具，完整经过 DSH 的权限与自动审查；不再嵌套调度另一个 DSH 工具，也就不会产生第二条根工具调用日志或审查冲突。原生 `mcp__agentmemhub__memory_save` 仍然保留（不隐藏），可用作 A 方案回退。

### 保证与边界

- **来源确定**：包装工具只信任调用方 Agent 对象；模型即使传入 `source_session_id` 或未知字段，也会被丢弃并覆盖为当前会话 ID。
- **不自动填 `source_project`**：`session.header.cwd` 是工作区根，不等于具体项目根；`source_project` 只透传模型显式给出的值。
- **不隐藏原生工具**：不调用 `tools.restrict()`，原生 `memory_save` 仍可用。插件不追求“绝对禁止绕过包装工具”。
- **错误与取消**：MCP `isError` 原样失败；子进程启动失败/提前退出/超时会给出明确诊断；外层取消会立即中断并回收子进程；没有 Agent 或合法会话 ID 时直接拒绝写入。
- **谁写入记谁**：子代理、fork、side、rewind 各自使用自己的 `Session.id`；恢复会话保持同一 ID。
- **不做**：不给历史记忆补造会话 ID、不改变 Wiki L1 分桶、不修改 AgentMemHub 数据表。

## 安装

在 DSH 中打开 **Plugins（插件）→ Add plugin（添加插件）**，选择本目录（`dsh-plugin-agentmemhub-session`）即可。也可以由宿主用插件管理器 `install_bundle` 安装该本地目录；安装后改动会在下一次 profile 重组合时生效。

包已在 `package.json` 导出 `./locale/*.json` 与 `./icon`，插件管理器可读取标题、描述与图标。

## 配置

默认配置位于 `cordis.patch.yml`：

```yaml
- insert:
    - id: agentmemhub-session
      name: 'dsh-plugin-agentmemhub-session'
      config:
        mode: both
        memoryToolName: mcp__agentmemhub__memory_save
        wrapperToolName: agentmemhub_memory_save
        sectionOrder: 3150
        mcpCommand: 'D:\data\vibeCoding\Agent_Memory\AgentMemHub\.venv\Scripts\python.exe'
        mcpArgs: [-m, agentmemhub, mcp]
        mcpCwd: 'D:\data\vibeCoding\Agent_Memory\AgentMemHub'
        mcpEnv:
          PYTHONIOENCODING: utf-8
          PYTHONUTF8: '1'
        mcpRawToolName: memory_save
        mcpCallTimeoutMs: 120000
```

| 键 | 默认值 | 说明 |
|---|---|---|
| `mode` | `both` | `prompt`（仅 A）、`wrapper`（仅 C）、`both`（A+C）。 |
| `memoryToolName` | `mcp__agentmemhub__memory_save` | A 提示中给出的原生工具名（原生回退时使用）；更换 MCP `serverName` 时同步修改。 |
| `wrapperToolName` | `agentmemhub_memory_save` | 包装工具名，不能与 `memoryToolName` 相同。 |
| `sectionOrder` | `3150` | 提示段顺序，位于 `MCP_SERVERS`（3100）之后。 |
| `mcpCommand` | `''` | AgentMemHub 的 Python 可执行文件；包装工具启用时必须配置（仓库内的 patch 已填好本机路径）。 |
| `mcpArgs` | `['-m','agentmemhub','mcp']` | stdio MCP 子进程参数。 |
| `mcpCwd` | `''` | 子进程工作目录，建议设为 AgentMemHub 程序根，便于定位配置/数据目录。 |
| `mcpEnv` | `{}` | 追加环境变量；插件始终额外设置 `PYTHONIOENCODING=utf-8` 与 `PYTHONUTF8=1`。 |
| `mcpRawToolName` | `memory_save` | MCP 原始工具名（不是 DSH 的 `mcp__...` 命名空间名）。 |
| `mcpCallTimeoutMs` | `120000` | 单次 MCP 调用超时（1–600000 毫秒）。 |

配置错误（未知 mode、非法工具名、相同工具名、非数字顺序、非法 mcp 配置）会在插件激活时直接报错；`mcpCommand` 为空时 A 仍会注入，但调用包装工具会明确报“MCP 通道未配置”。

## 与 `save-memory` Skill 配合

配套 Skill 仓库：[MerlinShieh/Agent-skill-save-memory](https://github.com/MerlinShieh/Agent-skill-save-memory)。

- **已安装本插件（A+C）**：优先使用 `agentmemhub_memory_save`，不传 `source_session_id`；仅当包装工具不可用时回退原生 `mcp__agentmemhub__memory_save`，此时必须把 `source_session_id` 设为系统提示给出的 `dsh:<id>`。
- **仅原生工具 / 未安装本插件**：不要为取 ID 单独跑 shell，也不要猜测或用“最近活跃会话”；可以省略参数交给服务端兜底。
- `source_project` 始终优先显式传项目绝对路径；会话 ID 只做溯源，不决定项目桶。

## 验证

### 单元测试

```powershell
cd dsh-plugin-agentmemhub-session
npm test
npm run check
```

测试覆盖：A 的多会话/缺失/非法 ID、`interpolate: false`、section 名称与顺序、卸载清理、并发不串值；C 的 schema 不含 `source_session_id`、伪造字段覆盖、`source_project` 透传与不自动填 `header.cwd`、无 Agent 拒绝、MCP 业务错误透传、工具未知/子进程启动失败/提前退出诊断、超时与取消回收、并发会话隔离、自定义工具名。`test/fake-mcp-server.mjs` 是一个逐行 JSON-RPC 的最小 stdio MCP 服务器，测试会真实启动它验证整个通道。

### 真实 DSH 会话

1. 安装并启用后**新建会话**，确认系统提示中出现当前 `session-...`，且与 `$env:DSH_SESSION_ID` 一致。
2. 确认会话工具列表里出现 `agentmemhub_memory_save`，且原生 `mcp__agentmemhub__memory_save` 仍然存在。
3. 用包装工具保存一条明确标记的测试记忆（`note` 里注明测试），在 AgentMemHub 程序根的 `logs/memory.log` 中确认该次写入：
   - `source_session_origin: "param"`；
   - `source_session_id: "dsh:<该会话 ID>"`。
4. 并发两个 DSH 会话各保存一次，两条记录的 `source_session_id` 分别是各自会话 ID。

> 生产库测试写入请先确认可接受，或使用 AgentMemHub 的测试库/沙箱配置。本仓库的自动化测试不写生产库。

## 停用 / 回退

- 在 **插件** 页停用或移除本插件，或把配置改为对应 mode；提示段与包装工具会随插件卸载被 Cordis 释放，新会话不再出现旧 ID。
- 原生 `memory_save` 始终保留，Skill 已写明原生回退规则；关闭插件后恢复“服务端推断或显式传环境变量”的旧行为。
- 配置改动由 DSH 插件管理器/配置层管理，不直接手改 profile 的 `package.json` 或 `cordis.patch.yml`。

## 开发

```
dsh-plugin-agentmemhub-session/
├─ index.js                 # A + C 实现（零运行时依赖）
├─ cordis.patch.yml
├─ package.json
├─ locale/{zh,en}.json
├─ icon.svg
├─ README.md
└─ test/
   ├─ session-context.test.mjs
   └─ wrapper.test.mjs
```

实现依据 DSH `0.4.0-rc.1` 的 `dsh-system-prompt`（`PromptSection.text` 动态求值、`section()`）、`dsh-tools`（`ToolDefinition` / `ToolRunContext`）、`dsh-mcp-client`（MCP 结果结构）、`dsh-experimental-auto-review`（Auto 预设的审查约束）与 AgentMemHub `agentmemhub/mcp_server.py` 的 stdio 逐行 JSON-RPC 协议。插件不导入任何 DSH 包，直接注册符合契约的 `ToolDefinition` 对象，因此无需依赖解析或构建步骤。
