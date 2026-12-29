# dsh-plugin-agentmemhub-session

[English](README.en.md) | 中文

DSH 插件（Host + Web 客户端）：让 AgentMemHub 直写记忆稳定带上**写入方 DSH 会话的真实 ID**，不再依赖服务端“扫描最近活跃会话”的推断；同时在左侧导航提供 **AgentMemHub 记忆** 面板，用于搜索、写入和检查状态。

> ⚠️ **强依赖 AgentMemHub 主项目，不能独立运行。** 本插件是 [AgentMemHub](https://github.com/MerlinShieh/AgentMemHub) 的 DSH 集成组件，自身不包含记忆存储、检索或评分实现。没有安装并配置好 AgentMemHub 主项目（能运行 `python -m agentmemhub mcp`）时，插件虽然可能被加载，但记忆写入/搜索/状态功能都无法工作。

适用 DSH：`>=0.4.0-rc.1 <0.5.0-0`（`engines.dsh` 已声明）。Node：`>=20`。插件包本身无 npm 运行时依赖、无额外常驻服务或端口；但运行时强依赖 AgentMemHub 的 MCP stdio 服务。

![图标](icon.svg)

## 依赖关系（强绑定 AgentMemHub 主项目）

- **主项目**：[MerlinShieh/AgentMemHub](https://github.com/MerlinShieh/AgentMemHub)（当前按 `feat/slim-4.0` 实现与验证）。本插件只是它在 DSH 侧的会话身份适配与前端入口，不是独立产品。
- **运行时前置**：AgentMemHub 主项目已安装，其 Python 环境能执行 `python -m agentmemhub mcp`；插件配置中的 `mcpCommand` / `mcpArgs` / `mcpCwd` 指向该主项目（仓库内 `cordis.patch.yml` 填的是作者本机路径，换机器/换目录需修改）。
- **原生回退工具**：DSH 的 `agentmemhub` MCP server 仍需按 AgentMemHub 主项目文档配置（插件不负责启动/托管它）。包装工具与面板则使用插件自有的 stdio MCP 连接，同样依赖主项目。
- **不做降级存储**：主项目不可用时，插件不会改用本地文件、独立数据库或其它记忆引擎；只会明确报错。
- **是否需要 8086 Web 服务**：不需要。面板与工具经 stdio MCP 调用主项目，8086 Web 服务关闭也能工作；但主项目本身及 `agentmemhub` 模块仍必须存在且可运行。

## 它做什么

| 模式 | 行为 |
|---|---|
| **A：系统提示注入** | 每次组装系统提示时，用**本次组装传入的** `session.id` 动态渲染一段 `agentmemhub:session-context`（`order: 3150`、`interpolate: false`）。提示里直接给出 `dsh:<Session.id>`，模型调用原生 `mcp__agentmemhub__memory_save` 时据此显式传 `source_session_id`，无需为取 ID 运行 shell。 |
| **C：包装工具（C2 独立 MCP 通道）** | 注册 `agentmemhub_memory_save` 工具，schema 不包含 `source_session_id`；执行时只从 `exec.agent.session.id` 取值，构造 `source_session_id = dsh:<id>` 后通过插件自有的 AgentMemHub stdio MCP 通道调用 `memory_save`。每次调用启动一个 MCP 子进程（逐行 JSON-RPC：`initialize` → `notifications/initialized` → `tools/call`），成功后回收；子进程继承取消/超时。 |

默认 `mode: both`（A+C）：Skill 首选包装工具；若模型仍调用原生工具，A 的提示要求它传当前会话 ID 作为兜底。

## 前端入口（Web 面板）

启用插件后，DSH 左侧导航会新增一个全局入口图标 **AgentMemHub 记忆**（`sidebar.panellist`，id `agentmemhub`），点击后在中央主面板（`main`，key `agentmemhub`）打开面板：

- **状态**：进入面板时自动调用 `memory_stats` 检查 AgentMemHub 引擎，可点「刷新」重新检查；顶部显示在线/未连接与状态摘要。
- **搜索**：输入主题或问题，选择返回条数（5/8/15/30）与范围（全部/自有/外部投喂），调用 `memory_search` 做语义检索，结果以 AgentMemHub 返回的文本展示（可滚动复制）。
- **写入**：填写内容、重要度、类型、过期天数、主题、项目根目录、标签与审计备注，调用 `memory_save` 写入。重复内容会按 AgentMemHub 的幂等错误返回，不会重复入库。

面板通过同源 Host API 工作：`POST /dsh-plugin-agentmemhub-session/api`，请求体 `{"action":"status"|"search"|"save", ...}`。Host 端校验方法与同源（拒绝 `sec-fetch-site: cross-site`、Origin 与 Host 不一致的请求），限制请求体 1 MiB，并用 `AbortController` 在客户端断开时中断 MCP 子进程。

面板与 Agent 工具共用插件自有的 AgentMemHub stdio MCP 通道，因此不依赖 8086 Web 服务是否在运行（AgentMemHub Web 服务关闭时面板仍可工作，只要 `mcpCommand` 配置正确）。

> 面板写入由用户直接发起，不绑定 Agent 会话，也不发送 `source_session_id`；来源会话由 AgentMemHub 按其规则处理。Agent 通过 `agentmemhub_memory_save` 工具写入时仍自动绑定当前 DSH 会话。

后续扩展搜索/写入/生命周期等功能时，可在 `main` 面板增加页签，并在 Host 的 `runAgentMemHubUiAction` 增加 action；Agent 工具和 UI 若要共享同一操作，应把逻辑放在 Host 方法中，让工具与 UI 都调用它。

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

> **先决条件**：先安装并配置 AgentMemHub 主项目（见其 README），确认 `python -m agentmemhub mcp` 可运行，并在 DSH 里配置好 `agentmemhub` MCP server。然后安装本插件，并把配置里的 `mcpCommand` / `mcpCwd` 指向你的 AgentMemHub 安装目录。

> ⚠️ **装完必须启用**：安装只把包加入 profile，不一定自动启用；请到 **设置 → 插件** 打开 `dsh-plugin-agentmemhub-session` 开关（官方插件管理器 / `plugin_manager` 会代为启用）。

### 方式一：GitHub（推荐）

```bash
dsh plugin --profile <profile> add "github:MerlinShieh/dsh-plugin-agentmemhub-session"
```

### 方式二：Release tarball（离线 / 内网）

```bash
dsh plugin --profile <profile> add https://github.com/MerlinShieh/dsh-plugin-agentmemhub-session/releases/download/v0.2.0/dsh-plugin-agentmemhub-session-0.2.0.tgz
```

### 方式三：官方桌面版（设置页）

官方桌面版独占 `desktop` profile：请在 **设置 → 插件 → 添加插件** 填入上面任一种安装源（或本地目录），再打开插件开关。也可以直接使用 `plugin_manager` 的 `install_bundle`。

### 方式四：本地路径（开发迭代）

在 DSH 中打开 **Plugins（插件）→ Add plugin（添加插件）** 选择本目录；或由插件管理器 `install_bundle` 安装本地目录。修改源码后，在插件页停用再启用可重新加载（宿主代码改动可能需要重启应用）。

包已在 `package.json` 导出 `./client`、`./locale/*.json` 与 `./icon`，插件管理器可读取标题、描述与图标。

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
| `mcpCommand` | `''` | **必填**，AgentMemHub 主项目的 Python 可执行文件；包装工具与前端面板都依赖它（仓库内的 patch 已填好作者本机路径，部署到其它机器请修改）。 |
| `mcpArgs` | `['-m','agentmemhub','mcp']` | stdio MCP 子进程参数。 |
| `mcpCwd` | `''` | 子进程工作目录，建议设为 AgentMemHub 程序根，便于定位配置/数据目录。 |
| `mcpEnv` | `{}` | 追加环境变量；插件始终额外设置 `PYTHONIOENCODING=utf-8` 与 `PYTHONUTF8=1`。 |
| `mcpRawToolName` | `memory_save` | MCP 原始工具名（不是 DSH 的 `mcp__...` 命名空间名）。 |
| `mcpCallTimeoutMs` | `120000` | 单次 MCP 调用超时（1–600000 毫秒）。 |

配置错误（未知 mode、非法工具名、相同工具名、非数字顺序、非法 mcp 配置）会在插件激活时直接报错；`mcpCommand` 为空时 A 仍会注入，但调用包装工具/打开面板会明确报“MCP 通道未配置”。再次强调：`mcpCommand` 必须指向 **AgentMemHub 主项目**的 Python 环境。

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

测试覆盖：A 的多会话/缺失/非法 ID、`interpolate: false`、section 名称与顺序、卸载清理、并发不串值；C 的 schema 不含 `source_session_id`、伪造字段覆盖、`source_project` 透传与不自动填 `header.cwd`、无 Agent 拒绝、MCP 业务错误透传、工具未知/子进程启动失败/提前退出诊断、超时与取消回收、并发会话隔离、自定义工具名；前端入口的 sidebar/main 插槽注册、client locale 词典、Host API 的 status/search/save、表单字段透传、同源/方法/JSON 校验。`test/fake-mcp-server.mjs` 是一个逐行 JSON-RPC 的最小 stdio MCP 服务器，测试会真实启动它验证整个通道。

### 真实 DSH 会话

1. 安装并启用后**新建会话**，确认系统提示中出现当前 `session-...`，且与 `$env:DSH_SESSION_ID` 一致。
2. 确认会话工具列表里出现 `agentmemhub_memory_save`，且原生 `mcp__agentmemhub__memory_save` 仍然存在。
3. 用包装工具保存一条明确标记的测试记忆（`note` 里注明测试），在 AgentMemHub 程序根的 `logs/memory.log` 中确认该次写入：
   - `source_session_origin: "param"`；
   - `source_session_id: "dsh:<该会话 ID>"`。
4. 并发两个 DSH 会话各保存一次，两条记录的 `source_session_id` 分别是各自会话 ID。
5. 在 DSH 左侧导航点击 **AgentMemHub 记忆**，确认中央面板打开；等待状态显示已连接，搜索一个已知主题能返回结果，填写一条测试内容可写入（写入前确认接受生产库写入）。

> 生产库测试写入请先确认可接受，或使用 AgentMemHub 的测试库/沙箱配置。本仓库的自动化测试不写生产库。

## 停用 / 回退

- 在 **插件** 页停用或移除本插件，或把配置改为对应 mode；提示段、包装工具、左侧入口与主面板会随插件卸载被 Cordis 释放，新会话不再出现旧 ID。
- 原生 `memory_save` 始终保留，Skill 已写明原生回退规则；关闭插件后恢复“服务端推断或显式传环境变量”的旧行为。
- 配置改动由 DSH 插件管理器/配置层管理，不直接手改 profile 的 `package.json` 或 `cordis.patch.yml`。

## 开发

```
dsh-plugin-agentmemhub-session/
├─ index.js                 # A + C2、Host API（零运行时依赖）
├─ client.js                # 左侧入口 + 主面板（React 由 DSH 浏览器模块表提供）
├─ cordis.patch.yml
├─ package.json
├─ locale/{zh,en}.json
├─ icon.svg
├─ README.md
└─ test/
   ├─ session-context.test.mjs
   ├─ wrapper.test.mjs
   ├─ ui-api.test.mjs
   ├─ client.test.mjs
   └─ fake-mcp-server.mjs
```

实现依据 DSH `0.4.0-rc.1` 的 `dsh-system-prompt`（`PromptSection.text` 动态求值、`section()`）、`dsh-tools`（`ToolDefinition` / `ToolRunContext`）、`dsh-mcp-client`（MCP 结果结构）、`dsh-experimental-auto-review`（Auto 预设的审查约束）、DSH 客户端插槽（`sidebar.panellist` / `main`）与 AgentMemHub `agentmemhub/mcp_server.py` 的 stdio 逐行 JSON-RPC 协议。插件不导入任何 DSH 包，直接注册符合契约的 `ToolDefinition` 对象；客户端使用 `window.__ModuleLoader__.load` 懒加载工厂与主题 token，无需依赖解析或构建步骤。
