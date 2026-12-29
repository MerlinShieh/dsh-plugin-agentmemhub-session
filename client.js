// dsh-plugin-agentmemhub-session — 浏览器端入口。
// 在左侧导航注册全局「AgentMemHub 记忆」入口（sidebar.panellist），
// 并在中央主面板（main）提供搜索、写入与引擎状态三个能力。
// 使用 DSH 的 window.__ModuleLoader__.load 懒加载工厂，无需构建步骤。
window.__ModuleLoader__.load({
  id: 'dsh-plugin-agentmemhub-session',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const NS = 'dsh-plugin-agentmemhub-session'
    const PANEL_ID = 'agentmemhub'
    const API_REL = 'dsh-plugin-agentmemhub-session/api'

    const zh = {
      'entry.label': 'AgentMemHub 记忆',
      'panel.title': 'AgentMemHub 记忆',
      'panel.subtitle': '检索历史记忆、写入新记忆与查看引擎状态',
      'status.checking': '检查连接…',
      'status.online': '已连接',
      'status.offline': '未连接',
      'status.unknown': '状态未知',
      'status.refresh': '刷新',
      'tab.search': '搜索',
      'tab.write': '写入',
      'search.label': '搜索记忆',
      'search.placeholder': '输入主题或问题，语义检索记忆与知识页…',
      'search.topK': '返回条数',
      'search.origin': '范围',
      'search.origin.all': '全部',
      'search.origin.native': '自有',
      'search.origin.external': '外部投喂',
      'search.action': '搜索',
      'search.searching': '搜索中…',
      'search.empty': '输入主题或问题后开始搜索。结果来自 AgentMemHub 的语义检索。',
      'search.noResult': '搜索完成，但没有返回内容。',
      'write.content': '记忆内容',
      'write.contentPlaceholder': '写一条自包含的结论：背景一句话 + 结论或做法…',
      'write.importance': '重要度',
      'write.importance.high': 'high · 技术沉淀/踩坑',
      'write.importance.normal': 'normal · 一般结论',
      'write.importance.low': 'low · 临时性',
      'write.type': '类型',
      'write.type.fact': 'fact · 事实/结论',
      'write.type.decision': 'decision · 决策',
      'write.type.preference': 'preference · 偏好',
      'write.type.lesson': 'lesson · 踩坑/教训',
      'write.ttl': '过期天数',
      'write.ttlPlaceholder': '留空 = 不过期',
      'write.topic': '主题标签',
      'write.topicPlaceholder': '可选，如：DSH 插件开发',
      'write.sourceProject': '项目根目录',
      'write.sourceProjectPlaceholder': '可选，项目绝对路径；不知道可留空',
      'write.tags': '标签',
      'write.tagsPlaceholder': '可选，用逗号分隔',
      'write.note': '审计备注',
      'write.notePlaceholder': '可选，写一句话意图（只进审计日志）',
      'write.action': '写入记忆',
      'write.saving': '写入中…',
      'write.ok': '记忆已写入。',
      'write.ttlInvalid': '过期天数必须是 0 到 3650 之间的整数。',
      'write.persistNote': '写入会立即进入 AgentMemHub 记忆库与语义索引。',
      'write.sessionNote': '面板写入由你直接发起，不绑定 Agent 会话，也不发送 source_session_id；来源会话由 AgentMemHub 按其规则处理。Agent 通过 agentmemhub_memory_save 工具栏写入时仍会自动绑定当前 DSH 会话。',
      'error.network': '无法连接 DSH 插件接口：{message}',
    }

    const en = {
      'entry.label': 'AgentMemHub memory',
      'panel.title': 'AgentMemHub memory',
      'panel.subtitle': 'Search memories, write new ones, and check the engine status',
      'status.checking': 'Checking…',
      'status.online': 'Connected',
      'status.offline': 'Unavailable',
      'status.unknown': 'Unknown',
      'status.refresh': 'Refresh',
      'tab.search': 'Search',
      'tab.write': 'Write',
      'search.label': 'Search memories',
      'search.placeholder': 'Enter a topic or question to search memories and knowledge pages…',
      'search.topK': 'Results',
      'search.origin': 'Scope',
      'search.origin.all': 'All',
      'search.origin.native': 'Native',
      'search.origin.external': 'External feed',
      'search.action': 'Search',
      'search.searching': 'Searching…',
      'search.empty': 'Enter a topic or question to start. Results come from AgentMemHub semantic search.',
      'search.noResult': 'Search completed with no content.',
      'write.content': 'Memory content',
      'write.contentPlaceholder': 'Write a self-contained conclusion: one line of context plus the takeaway…',
      'write.importance': 'Importance',
      'write.importance.high': 'high · durable insight',
      'write.importance.normal': 'normal · general',
      'write.importance.low': 'low · temporary',
      'write.type': 'Type',
      'write.type.fact': 'fact',
      'write.type.decision': 'decision',
      'write.type.preference': 'preference',
      'write.type.lesson': 'lesson',
      'write.ttl': 'TTL days',
      'write.ttlPlaceholder': 'Empty = never expires',
      'write.topic': 'Topic',
      'write.topicPlaceholder': 'Optional, e.g. DSH plugin development',
      'write.sourceProject': 'Project root',
      'write.sourceProjectPlaceholder': 'Optional absolute path; leave empty if unknown',
      'write.tags': 'Tags',
      'write.tagsPlaceholder': 'Optional, comma separated',
      'write.note': 'Audit note',
      'write.notePlaceholder': 'Optional intent, written to the audit log only',
      'write.action': 'Write memory',
      'write.saving': 'Writing…',
      'write.ok': 'Memory written.',
      'write.ttlInvalid': 'TTL days must be an integer between 0 and 3650.',
      'write.persistNote': 'The memory enters AgentMemHub and its semantic index immediately.',
      'write.sessionNote': 'Panel writes are initiated by you, are not bound to an Agent session, and do not send source_session_id; AgentMemHub resolves the source by its own rules. Agent writes through the agentmemhub_memory_save tool still bind the current DSH session automatically.',
      'error.network': 'Cannot reach the DSH plugin endpoint: {message}',
    }

    let runtimeTranslate

    function dictionary() {
      const lang = typeof document !== 'undefined' && document.documentElement && document.documentElement.lang
        ? document.documentElement.lang
        : 'zh'
      return lang.toLowerCase().startsWith('zh') ? zh : en
    }

    function t(key, values) {
      if (runtimeTranslate !== undefined) {
        try {
          return runtimeTranslate(key, values)
        } catch {
          // 回退到本地字典，避免翻译服务异常导致页面崩溃。
        }
      }
      let text = dictionary()[key] ?? key
      if (values !== undefined) {
        for (const [name, value] of Object.entries(values)) {
          text = text.replaceAll(`{${name}}`, String(value))
        }
      }
      return text
    }

    const CSS = `
.dsh-amh-panel{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;height:100%;min-height:0;padding:14px 16px 16px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,inherit)}
.dsh-amh-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex:none}
.dsh-amh-title{margin:0;font-size:16px;font-weight:700}
.dsh-amh-subtitle{margin:4px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-amh-status-wrap{display:flex;align-items:center;gap:8px;flex:none}
.dsh-amh-status{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dsh-amh-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none}
.dsh-amh-status[data-phase=ok] .dsh-amh-dot{background:var(--dsw-alias-state-success-primary)}
.dsh-amh-status[data-phase=error] .dsh-amh-dot{background:var(--dsw-alias-state-error-primary)}
.dsh-amh-status[data-phase=loading] .dsh-amh-dot{background:var(--dsw-alias-state-warn-primary)}
.dsh-amh-status-text{margin:0;font-size:11.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}
.dsh-amh-tabs{display:flex;gap:2px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.dsh-amh-tab{appearance:none;border:none;border-bottom:2px solid transparent;background:none;padding:7px 14px;font:inherit;font-size:13px;color:var(--dsw-alias-label-secondary);cursor:pointer;border-radius:6px 6px 0 0;white-space:nowrap}
.dsh-amh-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dsh-amh-tab[data-active]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-state-business-primary);font-weight:600}
.dsh-amh-content{display:flex;flex-direction:column;flex:1;min-height:0}
.dsh-amh-search-view{display:flex;flex-direction:column;gap:10px;flex:1;min-height:0}
.dsh-amh-toolbar{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;flex:none}
.dsh-amh-input,.dsh-amh-select,.dsh-amh-textarea{box-sizing:border-box;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;outline:none;font:inherit;font-size:13px}
.dsh-amh-input,.dsh-amh-select{padding:7px 10px}
.dsh-amh-textarea{padding:8px 10px;min-height:140px;resize:vertical;line-height:1.55}
.dsh-amh-input:focus,.dsh-amh-select:focus,.dsh-amh-textarea:focus{border-color:var(--dsw-alias-brand-primary)}
.dsh-amh-input::placeholder,.dsh-amh-textarea::placeholder{color:var(--dsw-alias-label-tertiary)}
.dsh-amh-search-input{flex:1 1 260px;min-width:180px}
.dsh-amh-compact-field{display:flex;flex-direction:column;gap:4px}
.dsh-amh-field{display:flex;flex-direction:column;gap:5px}
.dsh-amh-field-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-amh-hint{font-size:11.5px;color:var(--dsw-alias-label-tertiary);line-height:1.5}
.dsh-amh-primary,.dsh-amh-ghost{appearance:none;font:inherit;font-size:13px;cursor:pointer;border-radius:8px;white-space:nowrap}
.dsh-amh-primary{border:none;padding:7px 14px;font-weight:600;color:var(--dsw-alias-label-primary-foreground);background:var(--dsw-alias-button-primary-fill)}
.dsh-amh-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.dsh-amh-primary:disabled{opacity:.5;cursor:default}
.dsh-amh-ghost{padding:5px 10px;color:var(--dsw-alias-label-primary);background:none;border:1px solid var(--dsw-alias-border-l2)}
.dsh-amh-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-amh-ghost:disabled{opacity:.5;cursor:default}
.dsh-amh-result{flex:1;min-height:120px;overflow-y:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1)}
.dsh-amh-result-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:12.5px;line-height:1.65;color:var(--dsw-alias-label-primary)}
.dsh-amh-empty{min-height:120px;display:flex;align-items:center;justify-content:center;text-align:center;padding:20px;color:var(--dsw-alias-label-tertiary);font-size:12.5px;line-height:1.6}
.dsh-amh-banner{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 12px;font-size:12.5px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}
.dsh-amh-banner[data-kind=ok]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dsh-amh-banner[data-kind=error]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dsh-amh-write-view{flex:1;min-height:0;overflow-y:auto;padding-right:2px}
.dsh-amh-form{display:flex;flex-direction:column;gap:10px;max-width:720px}
.dsh-amh-row{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}
.dsh-amh-row>.dsh-amh-field{flex:1 1 140px}
.dsh-amh-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.dsh-amh-note{margin:0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
`

    function isAbortError(error) {
      return error !== null && typeof error === 'object' && error.name === 'AbortError'
    }

    async function callHost(action, payload, signal) {
      const path = new URL(API_REL, document.baseURI || window.location.href).pathname
      let response
      try {
        response = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, ...payload }),
          signal,
        })
      } catch (error) {
        if (isAbortError(error)) throw error
        throw new Error(t('error.network', { message: error instanceof Error ? error.message : String(error) }))
      }
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      if (!response.ok || body === null || body.ok !== true) {
        const message = body !== null && typeof body.error === 'string'
          ? body.error
          : `HTTP ${response.status}`
        throw new Error(message)
      }
      return body
    }

    function AgentMemHubPanelIcon({ size }) {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: '1.3',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        'data-dsh-panel-entry': PANEL_ID,
      },
      h('rect', { x: '2.5', y: '2.2', width: '11', height: '11.6', rx: '2.2' }),
      h('path', { d: 'M5.2 5.6h5.6M5.2 8h5.6M5.2 10.4h3.4' }))
    }

    function field(label, control, hint) {
      return h('label', { className: 'dsh-amh-field' },
        h('span', { className: 'dsh-amh-field-label' }, label),
        control,
        hint !== undefined ? h('span', { className: 'dsh-amh-hint' }, hint) : null)
    }

    function AgentMemHubPanelPage() {
      const [tab, setTab] = useState('search')
      const [status, setStatus] = useState({ phase: 'loading', text: '' })
      const [query, setQuery] = useState('')
      const [topK, setTopK] = useState('8')
      const [origin, setOrigin] = useState('')
      const [searching, setSearching] = useState(false)
      const [searchOutcome, setSearchOutcome] = useState(null)

      const [content, setContent] = useState('')
      const [importance, setImportance] = useState('normal')
      const [memType, setMemType] = useState('fact')
      const [ttlDays, setTtlDays] = useState('')
      const [topic, setTopic] = useState('')
      const [sourceProject, setSourceProject] = useState('')
      const [tags, setTags] = useState('')
      const [note, setNote] = useState('')
      const [saving, setSaving] = useState(false)
      const [saveOutcome, setSaveOutcome] = useState(null)

      const mountedRef = useRef(true)
      const controllersRef = useRef(new Set())

      function request(action, payload) {
        const controller = new AbortController()
        controllersRef.current.add(controller)
        return callHost(action, payload, controller.signal).finally(() => {
          controllersRef.current.delete(controller)
        })
      }

      async function checkStatus() {
        setStatus(previous => ({ phase: 'loading', text: previous.text }))
        try {
          const result = await request('status', {})
          if (mountedRef.current) setStatus({ phase: 'ok', text: result.text || '' })
        } catch (error) {
          if (isAbortError(error)) return
          if (mountedRef.current) {
            setStatus({ phase: 'error', text: error instanceof Error ? error.message : String(error) })
          }
        }
      }

      async function submitSearch() {
        const q = query.trim()
        if (!q || searching) return
        setSearching(true)
        setSearchOutcome(null)
        try {
          const result = await request('search', { query: q, topK: Number(topK), origin })
          if (mountedRef.current) setSearchOutcome({ kind: 'ok', text: result.text || '' })
        } catch (error) {
          if (isAbortError(error)) return
          if (mountedRef.current) {
            setSearchOutcome({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
          }
        } finally {
          if (mountedRef.current) setSearching(false)
        }
      }

      async function submitSave() {
        const text = content.trim()
        if (!text || saving) return
        const payload = { content: text, importance, type: memType }
        if (ttlDays.trim() !== '') {
          const days = Number(ttlDays)
          if (!Number.isInteger(days) || days < 0 || days > 3650) {
            setSaveOutcome({ kind: 'error', text: t('write.ttlInvalid') })
            return
          }
          payload.ttl_days = days
        }
        if (topic.trim() !== '') payload.topic = topic.trim()
        if (sourceProject.trim() !== '') payload.source_project = sourceProject.trim()
        const tagList = tags.split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
        if (tagList.length > 0) payload.tags = tagList
        if (note.trim() !== '') payload.note = note.trim()

        setSaving(true)
        setSaveOutcome(null)
        try {
          const result = await request('save', payload)
          if (mountedRef.current) {
            setSaveOutcome({ kind: 'ok', text: result.text || t('write.ok') })
            setContent('')
          }
        } catch (error) {
          if (isAbortError(error)) return
          if (mountedRef.current) {
            setSaveOutcome({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
          }
        } finally {
          if (mountedRef.current) setSaving(false)
        }
      }

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          for (const controller of controllersRef.current) controller.abort()
          controllersRef.current.clear()
        }
      }, [])

      useEffect(() => {
        void checkStatus()
      }, [])

      const statusLabel = status.phase === 'loading'
        ? t('status.checking')
        : status.phase === 'ok'
          ? t('status.online')
          : status.phase === 'error'
            ? t('status.offline')
            : t('status.unknown')
      const statusSummary = status.text.replace(/\s+/g, ' ').trim()
      const statusSummaryShort = statusSummary.length > 150 ? `${statusSummary.slice(0, 150)}…` : statusSummary

      function tabButton(id, label) {
        return h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': tab === id,
          className: 'dsh-amh-tab',
          'data-active': tab === id ? '' : undefined,
          onClick: () => setTab(id),
        }, label)
      }

      function renderSearch() {
        let resultBody
        if (searchOutcome === null) {
          resultBody = h('div', { className: 'dsh-amh-empty' }, t('search.empty'))
        } else if (searchOutcome.kind === 'error') {
          resultBody = h('div', { className: 'dsh-amh-banner', 'data-kind': 'error', role: 'alert' }, searchOutcome.text)
        } else {
          resultBody = h('pre', { className: 'dsh-amh-result-text' }, searchOutcome.text || t('search.noResult'))
        }

        return h('div', { className: 'dsh-amh-search-view' },
          h('div', { className: 'dsh-amh-toolbar' },
            h('input', {
              className: 'dsh-amh-input dsh-amh-search-input',
              type: 'search',
              value: query,
              placeholder: t('search.placeholder'),
              'aria-label': t('search.label'),
              autoComplete: 'off',
              onChange: event => setQuery(event.target.value),
              onKeyDown: event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void submitSearch()
                }
              },
            }),
            h('label', { className: 'dsh-amh-compact-field' },
              h('span', { className: 'dsh-amh-field-label' }, t('search.topK')),
              h('select', {
                className: 'dsh-amh-select',
                value: topK,
                onChange: event => setTopK(event.target.value),
              }, ['5', '8', '15', '30'].map(value => h('option', { key: value, value }, value)))),
            h('label', { className: 'dsh-amh-compact-field' },
              h('span', { className: 'dsh-amh-field-label' }, t('search.origin')),
              h('select', {
                className: 'dsh-amh-select',
                value: origin,
                onChange: event => setOrigin(event.target.value),
              },
              h('option', { value: '' }, t('search.origin.all')),
              h('option', { value: 'native' }, t('search.origin.native')),
              h('option', { value: 'external' }, t('search.origin.external')))),
            h('button', {
              type: 'button',
              className: 'dsh-amh-primary',
              disabled: searching || query.trim() === '',
              onClick: () => { void submitSearch() },
            }, searching ? t('search.searching') : t('search.action'))),
          h('div', {
            className: 'dsh-amh-result',
            role: 'region',
            'aria-live': 'polite',
            'aria-busy': searching ? 'true' : 'false',
          }, resultBody))
      }

      function renderWrite() {
        return h('div', { className: 'dsh-amh-write-view' },
          h('div', { className: 'dsh-amh-form' },
            field(t('write.content'),
              h('textarea', {
                className: 'dsh-amh-textarea',
                value: content,
                placeholder: t('write.contentPlaceholder'),
                onChange: event => setContent(event.target.value),
              })),
            h('div', { className: 'dsh-amh-row' },
              field(t('write.importance'),
                h('select', {
                  className: 'dsh-amh-select',
                  value: importance,
                  onChange: event => setImportance(event.target.value),
                },
                h('option', { value: 'high' }, t('write.importance.high')),
                h('option', { value: 'normal' }, t('write.importance.normal')),
                h('option', { value: 'low' }, t('write.importance.low')))),
              field(t('write.type'),
                h('select', {
                  className: 'dsh-amh-select',
                  value: memType,
                  onChange: event => setMemType(event.target.value),
                },
                h('option', { value: 'fact' }, t('write.type.fact')),
                h('option', { value: 'decision' }, t('write.type.decision')),
                h('option', { value: 'preference' }, t('write.type.preference')),
                h('option', { value: 'lesson' }, t('write.type.lesson')))),
              field(t('write.ttl'),
                h('input', {
                  className: 'dsh-amh-input',
                  type: 'number',
                  min: '0',
                  max: '3650',
                  step: '1',
                  value: ttlDays,
                  placeholder: t('write.ttlPlaceholder'),
                  onChange: event => setTtlDays(event.target.value),
                }))),
            field(t('write.topic'),
              h('input', {
                className: 'dsh-amh-input',
                value: topic,
                placeholder: t('write.topicPlaceholder'),
                onChange: event => setTopic(event.target.value),
              })),
            field(t('write.sourceProject'),
              h('input', {
                className: 'dsh-amh-input',
                value: sourceProject,
                placeholder: t('write.sourceProjectPlaceholder'),
                onChange: event => setSourceProject(event.target.value),
              })),
            field(t('write.tags'),
              h('input', {
                className: 'dsh-amh-input',
                value: tags,
                placeholder: t('write.tagsPlaceholder'),
                onChange: event => setTags(event.target.value),
              })),
            field(t('write.note'),
              h('input', {
                className: 'dsh-amh-input',
                value: note,
                placeholder: t('write.notePlaceholder'),
                onChange: event => setNote(event.target.value),
              })),
            h('div', { className: 'dsh-amh-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-amh-primary',
                disabled: saving || content.trim() === '',
                onClick: () => { void submitSave() },
              }, saving ? t('write.saving') : t('write.action')),
              h('span', { className: 'dsh-amh-hint' }, t('write.persistNote'))),
            saveOutcome !== null
              ? h('div', {
                className: 'dsh-amh-banner',
                'data-kind': saveOutcome.kind,
                role: saveOutcome.kind === 'error' ? 'alert' : 'status',
              }, saveOutcome.text)
              : null,
            h('p', { className: 'dsh-amh-note' }, t('write.sessionNote'))))
      }

      return h('div', { className: 'dsh-amh-panel', 'data-dsh-plugin': 'agentmemhub' },
        h('style', null, CSS),
        h('div', { className: 'dsh-amh-header' },
          h('div', null,
            h('h1', { className: 'dsh-amh-title' }, t('panel.title')),
            h('p', { className: 'dsh-amh-subtitle' }, t('panel.subtitle'))),
          h('div', { className: 'dsh-amh-status-wrap' },
            h('span', {
              className: 'dsh-amh-status',
              'data-phase': status.phase,
              title: status.text || undefined,
              role: 'status',
            },
            h('span', { className: 'dsh-amh-dot' }),
            h('span', null, statusLabel)),
            h('button', {
              type: 'button',
              className: 'dsh-amh-ghost',
              disabled: status.phase === 'loading',
              onClick: () => { void checkStatus() },
            }, t('status.refresh')))),
        statusSummaryShort !== ''
          ? h('p', { className: 'dsh-amh-status-text', title: status.text }, statusSummaryShort)
          : null,
        h('div', { className: 'dsh-amh-tabs', role: 'tablist' },
          tabButton('search', t('tab.search')),
          tabButton('write', t('tab.write'))),
        h('div', { className: 'dsh-amh-content' }, tab === 'search' ? renderSearch() : renderWrite()))
    }

    const inject = ['slots', 'locale']

    function apply(ctx) {
      try {
        const dispose = ctx.locale.register(NS, { zh, en })
        if (typeof dispose === 'function') {
          ctx.effect(() => dispose, 'agentmemhub-session: client dictionaries')
        }
      } catch {
        // 词典注册失败时仍按 document.lang 回退。
      }
      try {
        runtimeTranslate = ctx.locale.bind(NS)
      } catch {
        runtimeTranslate = undefined
      }

      const slots = ctx.slots
      const disposers = []
      disposers.push(slots.inject('sidebar.panellist', () => slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 35,
        label: () => t('entry.label'),
      }, AgentMemHubPanelIcon)))
      disposers.push(slots.inject('main', () => slots.register({
        name: 'main',
        key: PANEL_ID,
      }, AgentMemHubPanelPage)))
      ctx.effect(() => () => {
        for (const dispose of disposers.splice(0)) {
          if (typeof dispose === 'function') dispose()
        }
      }, 'agentmemhub-session: client slots')
    }

    return {
      inject,
      apply,
    }
  },
})
