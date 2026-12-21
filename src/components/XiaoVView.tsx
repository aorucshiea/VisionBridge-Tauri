import React, { useEffect, useRef, useState } from 'react'
import { ArrowUp, Bot, Bookmark, BookOpen, Check, ChevronRight, Copy, Cog, Eye, Plus, Trash2, X } from 'lucide-react'
import { useTranslation } from '../hooks/useTranslation'
import { harness } from '../harness'
import { themes, tint } from '../theme/themes'
import { presetOf } from '../lib/providers'
import { addNote, clearNotes, deleteNote, listNotes, recentNotesText, type CompanionNote } from '../lib/companion'
import ModelProbe from './ModelProbe'
import type { ThemeConfig, XvActivity } from '../types'
import type { TFunc } from './settings/ui'

/**
 * 小V — the system assistant window. A persistent agent chat that sees the
 * user's records, remembers facts across sessions (ctx.knowledge) and can
 * drive every configured pipeline through ctx.tools. Persona (name + soul
 * prompt) is user-editable here.
 */

interface ChatMsg {
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  /** True when XiaoV spoke up on its own after seeing what the user was doing. */
  proactive?: boolean
  /** A note XiaoV filed to its notebook as part of this remark. */
  note?: { kind: string; title: string }
  /** Suggested follow-up question — clicking it drops it into the input box. */
  ask?: string
}

/** Extract the JSON object XiaoV returns for a companion reaction. */
function parseCompanionReaction(raw: string): { reply?: string; note?: { kind?: string; title?: string; body?: string } | null; ask?: string | null } | null {
  let s = String(raw || '').trim()
  if (!s) return null
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = fence[1].trim()
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const obj = JSON.parse(s.slice(start, end + 1))
      if (obj && typeof obj === 'object') return obj
    } catch { /* fall through to plain text */ }
  }
  return null
}

const XiaoVView: React.FC = () => {
  const { t } = useTranslation()
  const [theme, setTheme] = useState<ThemeConfig>(themes.light)
  const [settings, setSettings] = useState<any>(null)
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [showMemory, setShowMemory] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState('')
  const [editSoul, setEditSoul] = useState('')
  const [editModel, setEditModel] = useState<{ provider: string; apiKey: string; baseUrl: string; model: string }>({ provider: 'lmstudio', apiKey: '', baseUrl: 'http://127.0.0.1:1234', model: '' })
  const [modelCustom, setModelCustom] = useState(false)
  const [showProbe, setShowProbe] = useState(false)
  const [copied, setCopied] = useState(false)
  const [companionOn, setCompanionOn] = useState(true)
  const [companionBusy, setCompanionBusy] = useState(false)
  const [lastActivity, setLastActivity] = useState('')
  const [showNotes, setShowNotes] = useState(false)
  const [notes, setNotes] = useState<CompanionNote[]>(() => listNotes())
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const copyTimer = useRef<number | null>(null)
  // Refs keep the long-lived event listeners reading fresh state.
  const settingsRef = useRef<any>(null)
  const companionOnRef = useRef(true)
  const busyRef = useRef(false)
  const sendingRef = useRef(false)
  const activityLogRef = useRef<string[]>([])
  const lastReactAtRef = useRef(0)
  const pendingActivityRef = useRef<XvActivity | null>(null)
  const reactTimerRef = useRef<number | null>(null)
  const buildPreambleRef = useRef<() => string>(() => '')
  const maybeReactRef = useRef<(a: XvActivity) => void>(() => {})

  const name = settings?.assistantName || t('xvDefaultName')
  const soul = settings?.soulPrompt || ''

  companionOnRef.current = companionOn
  sendingRef.current = sending
  settingsRef.current = settings

  useEffect(() => {
    window.ipcRenderer?.getSettings().then((s: any) => {
      settingsRef.current = s
      setSettings(s)
      setCompanionOn(s?.xvCompanion !== false)
      setTheme(themes[(s?.theme as keyof typeof themes) || 'light'] || themes.light)
      setMessages([{ role: 'assistant', content: (s?.assistantName || t('xvDefaultName')) + ' ' + t('xvGreeting') }])
    }).catch(() => setMessages([{ role: 'assistant', content: t('xvGreeting') }]))
  }, [])

  useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, sending, companionBusy])

  useEffect(() => () => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current)
    if (reactTimerRef.current) window.clearTimeout(reactTimerRef.current)
  }, [])

  const facts = harness().knowledge.listMemory()

  /** Persona + memory + recent activity, appended after the agent's base rules. */
  const buildPreamble = (): string => {
    const parts: string[] = [`你的名字是「${name}」。${soul}`]
    const mem = harness().knowledge.listMemory().slice(0, 8)
    if (mem.length) parts.push(`关于用户的长期记忆：\n${mem.map(f => `- ${f.text}`).join('\n')}`)
    const sess = harness().sessions.listSessions().slice(0, 5)
    if (sess.length) parts.push(`用户最近的活动：\n${sess.map(s => `- [${s.type}] ${s.title}`).join('\n')}`)
    const seen = activityLogRef.current.slice(-5)
    if (seen.length) parts.push(`你刚才实时旁观看的用户动态（按时间先后）：\n${seen.map(l => `- ${l}`).join('\n')}`)
    const notesText = recentNotesText(8)
    if (notesText) parts.push(`你的陪伴手记（你之前旁观时自动整理下来的要点，回答时可自然引用）：\n${notesText}`)
    return parts.join('\n\n')
  }
  buildPreambleRef.current = buildPreamble

  const kindLabel = (a: XvActivity, lang: string) =>
    a.kind === 'capture' ? (lang === 'en' ? 'Screenshot' : '截屏')
      : a.kind === 'selection' ? (lang === 'en' ? 'Selection' : '划词')
      : (lang === 'en' ? 'Chat' : '对话')

  /** Remember one activity line for XiaoV's context (bounded to the last 10). */
  const rememberActivity = (a: XvActivity) => {
    const lang = settingsRef.current?.language || 'zh'
    const stamp = new Date().toLocaleTimeString(lang === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' })
    const line = `${kindLabel(a, lang)}「${a.title}」`
    if (a.stage === 'start') {
      activityLogRef.current.push(`${stamp} 开始${line}${a.input ? `；输入：${a.input}` : ''}`)
    } else if (a.stage === 'done') {
      activityLogRef.current.push(`${stamp} 完成${line}${a.input ? `；输入：${a.input}` : ''}${a.result ? `；结果：${a.result}` : ''}`)
    } else {
      activityLogRef.current.push(`${stamp} ${line}出错：${a.detail || ''}`)
    }
    const log = activityLogRef.current
    if (log.length > 10) log.splice(0, log.length - 10)
    setLastActivity(`${kindLabel(a, lang)} · ${a.title}`)
  }

  /** Companion reaction: one short proactive remark after a completed action. */
  const maybeReact = async (a: XvActivity) => {
    if (!companionOnRef.current) return
    if (a.stage === 'start') return
    if (busyRef.current || sendingRef.current) { pendingActivityRef.current = a; return }
    const now = Date.now()
    const wait = 6000 - (now - lastReactAtRef.current)
    if (wait > 0) {
      pendingActivityRef.current = a
      if (reactTimerRef.current) window.clearTimeout(reactTimerRef.current)
      reactTimerRef.current = window.setTimeout(() => {
        reactTimerRef.current = null
        const p = pendingActivityRef.current
        pendingActivityRef.current = null
        if (p) maybeReactRef.current(p)
      }, wait)
      return
    }
    busyRef.current = true
    lastReactAtRef.current = now
    setCompanionBusy(true)
    try {
      const lang = settingsRef.current?.language || 'zh'
      const parts: string[] = [`（实时旁观）用户刚刚${a.stage === 'error' ? '尝试' : '完成'}了${kindLabel(a, lang)}「${a.title}」。`]
      if (a.input) parts.push(`输入/选区摘要：${a.input}`)
      if (a.result) parts.push(`结果摘要：${a.result}`)
      if (a.stage === 'error') parts.push(`出错了：${a.detail || '未知错误'}`)
      const recentErr = activityLogRef.current.slice(-3).filter(l => l.includes('出错')).length
      if (recentErr >= 2) parts.push('（注意：用户最近连续出错，可以在 reply 里顺带友好提醒检查模型配置或网络。）')
      const completedCount = activityLogRef.current.filter(l => l.includes('完成')).length
      if (completedCount >= 4) parts.push('（提示：用户已经先后完成了几次操作。如果最近几条动态围绕同一主题、语言或工具，可顺便整理成一条 summary 小结笔记；没有明显主题就不要硬凑。）')
      if (lang === 'en') {
        parts.push(`You are the user's live companion sitting right beside them. Speak proactively in English. Output ONLY one JSON object — no markdown fence, no extra prose:
{"reply":"one or two short, natural sentences: a comment, a curious follow-up, a small tip or a kind reminder. Do not repeat the source text or mention prompts/summaries.","note":{"kind":"one of term|knowledge|summary|reminder|todo","title":"short title (<= 18 chars)","body":"the detail worth keeping for the user (a new term, fact, to-do, or key takeaway)"},"ask":"optional short follow-up question, or null"}
Fill "note" ONLY when there is genuinely something the user would want recorded (unfamiliar term, fact, to-do, recurring topic); otherwise set "note": null. Do not file a note every time. Do not call tools.`)
      } else {
        parts.push(`你是坐在用户旁边的实时陪伴伙伴，请用中文主动回应。只输出一个 JSON 对象，不要 markdown 代码块，不要任何额外文字：
{"reply":"一两句简短自然的话：点评、好奇追问、小建议或暖心提醒；不要照搬原文，不要提系统提示或摘要","note":{"kind":"term|knowledge|summary|reminder|todo 之一","title":"不超过18字的标题","body":"值得替用户留存的内容：陌生术语、知识点、待办事项或要点小结"},"ask":"可选：一句简短的追问建议，没有就填 null"}
只有确实有值得留存的信息时才填写 note（比如用户不熟悉的术语、可积累的知识、要跟进的事、反复出现的主题小结）；普通内容填 null，不要每条都记。不要调用工具，不要长篇大论。`)
      }
      const r = await harness().agents.run({
        userText: parts.join('\n'),
        maxSteps: 1,
        systemPreamble: buildPreambleRef.current(),
        modelConfig: settingsRef.current?.xvModelConfig?.model ? settingsRef.current.xvModelConfig : undefined,
      })
      const raw = r.content || ''
      const parsed = parseCompanionReaction(raw)
      let reply = ''
      let noteMeta: { kind: string; title: string } | undefined
      let ask: string | undefined
      if (parsed) {
        reply = String(parsed.reply || '').trim().slice(0, 600)
        const rawAsk = parsed.ask == null ? '' : String(parsed.ask).trim()
        if (rawAsk && rawAsk.toLowerCase() !== 'null') ask = rawAsk.slice(0, 100)
        const n = parsed.note
        if (n && typeof n === 'object' && String(n.title || '').trim()) {
          const saved = addNote({
            kind: String(n.kind || 'knowledge'),
            title: String(n.title),
            body: String(n.body || ''),
            source: `${kindLabel(a, lang)} · ${a.title}`,
          })
          if (saved) {
            noteMeta = { kind: saved.note.kind, title: saved.note.title }
            setNotes(listNotes())
          }
        }
      } else {
        // Model ignored the JSON contract — keep its plain text as the remark.
        reply = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim().slice(0, 600)
      }
      if (!reply && noteMeta) reply = lang === 'en' ? 'Noted that in my notes.' : '这条我先记进手记了。'
      if (reply || noteMeta) {
        setMessages(prev => [...prev, { role: 'assistant', content: reply, proactive: true, note: noteMeta, ask }])
      }
    } catch { /* companion remarks are best-effort and must never disturb the chat */ }
    finally {
      busyRef.current = false
      setCompanionBusy(false)
      const pending = pendingActivityRef.current
      if (pending) {
        pendingActivityRef.current = null
        if (companionOnRef.current) window.setTimeout(() => { maybeReactRef.current(pending) }, 1200)
      }
    }
  }
  maybeReactRef.current = (a: XvActivity) => { void maybeReact(a) }

  // Subscribe to the main window's live activity feed + settings changes.
  useEffect(() => {
    const ipc = window.ipcRenderer as any
    if (!ipc) return
    const offActivity = ipc.onXvActivity?.((a: XvActivity) => {
      if (!a) return
      rememberActivity(a)
      maybeReactRef.current(a)
    })
    const offSettings = ipc.onSettingsChanged?.((s: any) => {
      if (!s) return
      settingsRef.current = s
      setSettings(s)
      const on = s.xvCompanion !== false
      setCompanionOn(on)
      if (!on) {
        if (reactTimerRef.current) { window.clearTimeout(reactTimerRef.current); reactTimerRef.current = null }
        pendingActivityRef.current = null
      }
      if (s.theme) setTheme(themes[s.theme as keyof typeof themes] || themes.light)
    })
    return () => { offActivity?.(); offSettings?.() }
  }, [])

  const savePersona = async () => {
    const customOk = modelCustom && editModel.model.trim() !== ''
    const next = {
      ...(settings || {}),
      assistantName: editName.trim() || name,
      soulPrompt: editSoul,
      xvModelConfig: customOk ? { ...editModel, model: editModel.model.trim() } : null,
    }
    setSettings(next)
    setEditing(false)
    try { await window.ipcRenderer.saveSettings(next) } catch { /* keep local state */ }
  }

  const runChat = async (textRaw: string) => {
    if (sendingRef.current) return
    const text = textRaw.trim()
    if (!text) return
    setSending(true)
    const newMessages: ChatMsg[] = [...messages, { role: 'user', content: text }]
    setMessages([...newMessages, { role: 'assistant', content: t('agentThinking') }])
    try {
      const r = await harness().agents.run({
        userText: text,
        maxSteps: 10,
        systemPreamble: buildPreamble(),
        modelConfig: settings?.xvModelConfig?.model ? settings.xvModelConfig : undefined,
        onEvent: (e) => {
          setMessages(prev => {
            const next = [...prev]
            const last = next[next.length - 1]
            if (!last || last.role !== 'assistant') return prev
            if (e.type === 'tool-call') last.content = `⚙ ${t('agentToolCalling')} ${e.name}…`
            else if (e.type === 'tool-result') {
              const line = `${e.ok ? '✓' : '✗'} ${e.name} (${(e.ms / 1000).toFixed(1)}s)`
              last.content = last.content.includes('⚙') ? line : `${last.content}\n${line}`
            }
            return [...next]
          })
        },
      })
      setMessages([...newMessages, { role: 'assistant', content: r.content }])
    } catch (error: any) {
      setMessages([...newMessages, { role: 'assistant', content: `Error: ${error?.message || error}` }])
    } finally {
      setSending(false)
      const pending = pendingActivityRef.current
      if (pending) {
        pendingActivityRef.current = null
        if (companionOnRef.current) window.setTimeout(() => { maybeReactRef.current(pending) }, 600)
      }
    }
  }

  const handleSend = () => {
    const text = input.trim()
    if (!text) return
    setInput('')
    void runChat(text)
  }

  /** One-tap "review my notes" from the notebook drawer. */
  const reviewNotes = () => {
    if (sendingRef.current) return
    setShowNotes(false)
    const zh = (settings?.language || 'zh') !== 'en'
    const prompt = zh
      ? '帮我回顾并整理一下你手记里记下来的要点：按主题归类，指出值得跟进的事项，并给出一两条建议。'
      : 'Review the notes you filed for me: group them by topic, point out anything worth following up, and give me one or two suggestions.'
    void runChat(prompt)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() }
  }

  const rememberInput = (text: string) => {
    harness().knowledge.remember(text)
    setShowMemory(true)
    setEditing(false)
  }

  const vars = {
    '--glass-bg': theme.glassBg,
    '--glass-border': theme.glassBorder,
    '--glass-solid': theme.card,
  } as React.CSSProperties

  return (
    <div
      className="fixed inset-0 flex flex-col overflow-hidden"
      style={{ ...vars, backgroundColor: theme.background, color: theme.text }}
    >
      {/* title bar */}
      <div
        data-tauri-drag-region
        className="h-11 shrink-0 flex items-center gap-2 pl-3 pr-2 select-none drag cursor-move border-b"
        style={{ borderColor: theme.hairline, backgroundColor: theme.card, backgroundImage: `linear-gradient(180deg, ${theme.card} 0%, ${tint(theme.accent, theme.card, 0.04)} 100%)` }}
      >
        <span className="w-7 h-7 rounded-[9px] flex items-center justify-center shrink-0" style={{ backgroundColor: tint(theme.accent, theme.card, 0.14), boxShadow: `inset 0 0 0 1px ${theme.accent}26` }}>
          <Bot size={14} style={{ color: theme.accent }} />
        </span>
        <span className="flex items-center gap-1.5 text-[12.5px] font-bold tracking-[-0.01em]" style={{ color: theme.text }}>
          {name}
        </span>
        <span className="text-[10.5px] px-1.5 py-0.5 rounded-full" style={{ color: theme.textMuted, backgroundColor: tint(theme.text, theme.card, 0.045) }}>{t('xvSubtitle')}</span>
        <div data-tauri-drag-region className="flex-1 self-stretch" />
        <div className="flex items-center gap-0.5 no-drag">
          <button
            type="button"
            onClick={() => {
  setEditing(!editing)
  setEditName(name)
  setEditSoul(soul)
  const xv = settings?.xvModelConfig || null
  setModelCustom(!!xv?.model)
  if (xv) setEditModel(xv)
  else setEditModel({ provider: 'lmstudio', apiKey: '', baseUrl: 'http://127.0.0.1:1234', model: '' })
}}
            aria-label={t('xvPersona')}
            className="w-7 h-7 flex items-center justify-center rounded-[8px] transition-colors"
            style={{ color: editing ? theme.primary : theme.textSecondary }}
          >
            <Cog size={13} />
          </button>
          <button
            type="button"
            onClick={() => window.ipcRenderer.closeWindow()}
            aria-label={t('cancel')}
            className="w-7 h-7 flex items-center justify-center rounded-[8px] transition-colors"
            style={{ color: theme.textSecondary }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* persona editor */}
      {editing && (
        <div className="shrink-0 px-3 py-2.5 space-y-2 border-b animate-rise" style={{ borderColor: theme.hairline, backgroundColor: theme.card }}>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold shrink-0 w-14" style={{ color: theme.textMuted }}>{t('xvName')}</span>
            <input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="flex-1 h-8 px-2.5 rounded-[8px] border bg-transparent outline-none text-[12px]"
              style={{ borderColor: theme.inputBorder, color: theme.text }}
            />
          </div>
          <div className="flex items-start gap-2">
            <span className="text-[11px] font-semibold shrink-0 w-14 pt-2" style={{ color: theme.textMuted }}>{t('xvSoul')}</span>
            <textarea
              value={editSoul}
              onChange={(e) => setEditSoul(e.target.value)}
              rows={3}
              className="flex-1 px-2.5 py-2 rounded-[8px] border bg-transparent outline-none text-[11.5px] leading-relaxed resize-none"
              style={{ borderColor: theme.inputBorder, color: theme.text }}
            />
          </div>

          {/* model */}
          <div className="space-y-2 rounded-[10px] border px-2.5 py-2" style={{ borderColor: theme.hairline }}>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold" style={{ color: theme.textMuted }}>{t('xvModel')}</span>
              <div className="flex gap-1">
                {([['auto', t('xvModelAuto')], ['custom', t('xvModelCustom')]] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setModelCustom(mode === 'custom')}
                    className="h-6 px-2 rounded-md text-[10.5px] font-medium border transition-colors"
                    style={(mode === 'custom') === modelCustom
                      ? { backgroundColor: tint(theme.primary, theme.card, 0.14), borderColor: tint(theme.primary, theme.card, 0.3), color: theme.primary }
                      : { backgroundColor: 'transparent', borderColor: 'transparent', color: theme.textSecondary }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {modelCustom ? (
              <div className="space-y-1.5">
                <div className="flex gap-1.5">
                  <select
                    value={editModel.provider}
                    onChange={(e) => {
                      const preset = presetOf(e.target.value)
                      setEditModel(m => ({ ...m, provider: e.target.value, baseUrl: preset?.baseUrl || m.baseUrl }))
                    }}
                    className="flex-1 h-8 px-2 rounded-[8px] border bg-transparent outline-none text-[11.5px]"
                    style={{ borderColor: theme.inputBorder, color: theme.text }}
                  >
                    {['lmstudio', 'ollama', 'openai', 'custom', 'siliconflow', 'deepseek', 'dashscope', 'moonshot', 'zhipu', 'anthropic'].map(p => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                  <input
                    value={editModel.baseUrl}
                    onChange={(e) => setEditModel(m => ({ ...m, baseUrl: e.target.value }))}
                    placeholder="Base URL"
                    className="flex-1 h-8 px-2 rounded-[8px] border bg-transparent outline-none text-[11px] font-mono"
                    style={{ borderColor: theme.inputBorder, color: theme.text }}
                  />
                </div>
                <div className="flex gap-1.5">
                  <input
                    value={editModel.model}
                    onChange={(e) => setEditModel(m => ({ ...m, model: e.target.value }))}
                    placeholder={t('modelName')}
                    className="flex-1 h-8 px-2 rounded-[8px] border bg-transparent outline-none text-[11px] font-mono"
                    style={{ borderColor: theme.inputBorder, color: theme.text }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowProbe(true)}
                    className="h-8 px-2.5 rounded-[8px] text-[11px] font-semibold border shrink-0"
                    style={{ borderColor: tint(theme.primary, theme.card, 0.3), color: theme.primary }}
                  >
                    {t('xvModelPick')}
                  </button>
                </div>
                <input
                  value={editModel.apiKey}
                  onChange={(e) => setEditModel(m => ({ ...m, apiKey: e.target.value }))}
                  placeholder="API Key（可留空）"
                  className="w-full h-8 px-2 rounded-[8px] border bg-transparent outline-none text-[11px]"
                  style={{ borderColor: theme.inputBorder, color: theme.text }}
                />
              </div>
            ) : (
              <p className="text-[10.5px] leading-relaxed" style={{ color: theme.textMuted }}>{t('xvModelAutoHint')}</p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} className="h-7 px-2.5 rounded-[7px] text-[11px] border" style={{ borderColor: theme.hairline, color: theme.textMuted }}>
              {t('cancel')}
            </button>
            <button
              type="button"
              onClick={savePersona}
              className="h-7 px-3 rounded-[7px] text-[11px] font-semibold flex items-center gap-1"
              style={{ backgroundColor: theme.primary, color: theme.onPrimary }}
            >
              <Check size={11} />{t('save')}
            </button>
          </div>
        </div>
      )}

      {/* body: chat + memory drawer */}
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-3.5 py-3 space-y-3">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[88%] rounded-[12px] px-3 py-2 text-[12px] leading-relaxed whitespace-pre-wrap break-words border ${m.role === 'user' ? 'rounded-br-[4px]' : 'rounded-bl-[4px]'}`}
                  style={m.role === 'user'
                    ? { backgroundColor: tint(theme.primary, theme.card, 0.14), borderColor: tint(theme.primary, theme.card, 0.3) }
                    : m.proactive
                      ? { backgroundColor: tint(theme.accent, theme.card, 0.09), borderColor: tint(theme.accent, theme.card, 0.32) }
                      : { backgroundColor: theme.card, borderColor: theme.hairline }}
                >
                  {m.proactive && (
                    <div className="flex items-center gap-1 mb-1 text-[10px] font-semibold" style={{ color: theme.accent }}>
                      <Eye size={10} />{t('xvCompanionTag')}
                    </div>
                  )}
                  {m.content}
                  {m.note && (
                    <div className="mt-1.5 pt-1.5 border-t flex items-start gap-1.5 text-[10.5px] whitespace-normal" style={{ borderColor: tint(theme.accent, theme.card, 0.28), color: theme.textSecondary }}>
                      <BookOpen size={11} className="mt-[1px] shrink-0" style={{ color: theme.accent }} />
                      <span><span style={{ color: theme.accent, fontWeight: 600 }}>{t('xvNoteSaved')}</span> · {m.note.title}</span>
                    </div>
                  )}
                  {m.ask && (
                    <button
                      type="button"
                      onClick={() => {
                        setInput(m.ask || '')
                        window.setTimeout(() => (document.getElementById('xv-input') as HTMLTextAreaElement | null)?.focus(), 0)
                      }}
                      className="lift mt-1.5 block text-left text-[11px] font-medium px-2 py-1 rounded-[8px] border hover:brightness-[1.03]"
                      style={{ borderColor: tint(theme.accent, theme.card, 0.3), backgroundColor: tint(theme.accent, theme.card, 0.06), color: theme.accent }}
                    >
                      ↩ {m.ask}
                    </button>
                  )}
                </div>
              </div>
            ))}
            {companionBusy && (
              <div className="flex justify-start">
                <div
                  className="max-w-[88%] rounded-[12px] rounded-bl-[4px] px-3 py-2 text-[11.5px] border flex items-center gap-2"
                  style={{ backgroundColor: tint(theme.accent, theme.card, 0.09), borderColor: tint(theme.accent, theme.card, 0.3), color: theme.textSecondary }}
                >
                  <span className="w-3 h-3 rounded-full border-2 border-current border-t-transparent animate-spin opacity-60" />
                  {t('xvCompanionThinking')}
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          <div className="shrink-0 px-3 pb-3 pt-1 space-y-1.5">
            <div className="flex items-end gap-2">
              <div
                className="flex-1 flex items-end gap-1.5 rounded-[15px] border px-2 py-1.5"
                style={{ borderColor: theme.inputBorder, backgroundColor: theme.inputBg, boxShadow: `inset 0 1px 2px rgba(0,0,0,0.04), 0 0 0 3px ${theme.primary}0f` }}
              >
                <button
                  type="button"
                  onClick={() => { setShowMemory(!showMemory); setShowNotes(false) }}
                  aria-pressed={showMemory}
                  title={t('xvMemory')}
                  className="w-7 h-7 shrink-0 flex items-center justify-center rounded-[8px] transition-colors"
                  style={{ color: showMemory ? theme.accent : theme.textSecondary }}
                >
                  <Bookmark size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => { setShowNotes(!showNotes); setShowMemory(false) }}
                  aria-pressed={showNotes}
                  title={t('xvNotes')}
                  className="relative w-7 h-7 shrink-0 flex items-center justify-center rounded-[8px] transition-colors"
                  style={{ color: showNotes ? theme.accent : theme.textSecondary }}
                >
                  <BookOpen size={14} />
                  {notes.length > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[12px] h-3 px-0.5 rounded-full text-[8px] font-bold flex items-center justify-center" style={{ backgroundColor: theme.accent, color: theme.onPrimary }}>
                      {notes.length > 99 ? '99+' : notes.length}
                    </span>
                  )}
                </button>
                <textarea
                  id="xv-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  rows={1}
                  placeholder={t('xvPlaceholder')}
                  className="flex-1 bg-transparent outline-none resize-none text-[12.5px] py-1.5"
                  style={{ color: theme.text }}
                />
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={sending || !input.trim()}
                  className="lift w-8 h-8 shrink-0 flex items-center justify-center rounded-[10px] hover:brightness-110 active:scale-[0.94] disabled:opacity-40"
                  style={{ backgroundColor: theme.primary, color: theme.onPrimary, boxShadow: `inset 0 1px 0 rgba(255,255,255,0.22), 0 4px 10px -4px ${theme.primary}aa` }}
                >
                  <ArrowUp size={15} />
                </button>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-1.5 text-[10.5px] min-w-0">
                <span className="flex items-center gap-1 shrink-0 font-medium" style={{ color: companionOn ? theme.accent : theme.textMuted }}>
                  <Eye size={11} />{companionOn ? t('xvCompanionOn') : t('xvCompanionOff')}
                </span>
                {companionOn && lastActivity && (
                  <span className="truncate" style={{ color: theme.textMuted }}>· {lastActivity}</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(messages.map(m => `${m.role === 'user' ? '>>' : name}: ${m.content}`).join('\n\n')).then(() => {
                    setCopied(true)
                    if (copyTimer.current) window.clearTimeout(copyTimer.current)
                    copyTimer.current = window.setTimeout(() => setCopied(false), 1500)
                  }).catch(() => {})
                }}
                className="flex items-center gap-1 text-[10.5px]"
                style={{ color: copied ? theme.success : theme.textMuted }}
              >
                {copied ? <Check size={10} /> : <Copy size={10} />}{copied ? t('copied') : t('copyResult')}
              </button>
            </div>
          </div>
        </div>

        {showProbe && (
          <ModelProbe
            config={{ provider: editModel.provider, apiKey: editModel.apiKey, baseUrl: editModel.baseUrl }}
            mdIds={presetOf(editModel.provider)?.mdIds || []}
            current={editModel.model}
            onPick={(m) => { setEditModel(m2 => ({ ...m2, model: m })); setShowProbe(false) }}
            onClose={() => setShowProbe(false)}
            theme={theme}
            t={t}
          />
        )}

        {/* memory drawer */}
        {showMemory && (
          <div className="w-56 shrink-0 border-l flex flex-col animate-rise" style={{ borderColor: theme.hairline, backgroundColor: theme.card }}>
            <div className="px-3 py-2 border-b flex items-center justify-between" style={{ borderColor: theme.hairline }}>
              <span className="eyebrow" style={{ color: theme.textSecondary }}>{t('xvMemory')}</span>
              <button type="button" onClick={() => setShowMemory(false)} className="w-5 h-5 flex items-center justify-center rounded" style={{ color: theme.textMuted }}>
                <ChevronRight size={12} />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-2.5 py-2 space-y-1.5">
              {facts.length === 0 && <p className="text-[10.5px] py-3 text-center" style={{ color: theme.textMuted }}>{t('xvMemoryEmpty')}</p>}
              {facts.map(f => (
                <div key={f.id} className="group flex items-start gap-1.5 rounded-[8px] px-2 py-1.5" style={{ backgroundColor: tint(theme.text, theme.card, 0.04) }}>
                  <p className="flex-1 text-[10.5px] leading-relaxed" style={{ color: theme.text }}>{f.text}</p>
                  <button
                    type="button"
                    onClick={() => harness().knowledge.forget(f.id)}
                    aria-label={t('delete')}
                    className="w-4 h-4 shrink-0 flex items-center justify-center rounded-full opacity-0 group-hover:opacity-100 transition-opacity"
                    style={{ color: theme.danger }}
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
            <div className="p-2 border-t" style={{ borderColor: theme.hairline }}>
              <MemoryInput theme={theme} onAdd={rememberInput} t={t} />
            </div>
          </div>
        )}

        {/* companion notebook — notes XiaoV filed on its own while watching */}
        {showNotes && (
          <div className="w-60 shrink-0 border-l flex flex-col animate-rise" style={{ borderColor: theme.hairline, backgroundColor: theme.card }}>
            <div className="px-3 py-2 border-b flex items-center justify-between" style={{ borderColor: theme.hairline }}>
              <span className="eyebrow flex items-center gap-1.5" style={{ color: theme.textSecondary }}><BookOpen size={11} />{t('xvNotes')}</span>
              <div className="flex items-center gap-1">
                {notes.length > 0 && (
                  <button type="button" onClick={() => { clearNotes(); setNotes(listNotes()) }} className="text-[10px] px-1.5 py-0.5 rounded hover:opacity-75" style={{ color: theme.textMuted }}>
                    {t('xvNoteClear')}
                  </button>
                )}
                <button type="button" onClick={() => setShowNotes(false)} className="w-5 h-5 flex items-center justify-center rounded" style={{ color: theme.textMuted }}>
                  <ChevronRight size={12} />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-2.5 py-2 space-y-1.5">
              {notes.length === 0 && <p className="text-[10.5px] leading-relaxed py-3 px-1 text-center" style={{ color: theme.textMuted }}>{t('xvNotesEmpty')}</p>}
              {notes.map(n => (
                <div key={n.id} className="group rounded-[9px] border px-2 py-1.5" style={{ borderColor: theme.hairline, backgroundColor: tint(theme.accent, theme.card, 0.05) }}>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0" style={{ backgroundColor: tint(theme.accent, theme.card, 0.16), color: theme.accent }}>
                      {t(('xvNote' + n.kind.charAt(0).toUpperCase() + n.kind.slice(1)) as any)}
                    </span>
                    <span className="flex-1 min-w-0 text-[11px] font-semibold truncate" style={{ color: theme.text }} title={n.title}>{n.title}</span>
                    <button
                      type="button"
                      onClick={() => { deleteNote(n.id); setNotes(listNotes()) }}
                      aria-label={t('delete')}
                      className="w-4 h-4 shrink-0 flex items-center justify-center rounded-full opacity-0 group-hover:opacity-100 transition-opacity"
                      style={{ color: theme.danger }}
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                  {n.body && <p className="mt-1 text-[10.5px] leading-relaxed whitespace-pre-wrap break-words" style={{ color: theme.textSecondary }}>{n.body}</p>}
                  <p className="mt-1 text-[9.5px]" style={{ color: theme.textMuted }}>
                    {new Date(n.ts).toLocaleString(settings?.language === 'en' ? 'en-US' : 'zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}{n.source ? ` · ${n.source}` : ''}
                  </p>
                </div>
              ))}
            </div>
            {notes.length > 0 && (
              <div className="p-2 border-t" style={{ borderColor: theme.hairline }}>
                <button
                  type="button"
                  onClick={reviewNotes}
                  disabled={sending}
                  className="lift w-full h-7 rounded-[8px] text-[11px] font-semibold flex items-center justify-center gap-1.5 hover:brightness-[1.03] disabled:opacity-50"
                  style={{ backgroundColor: tint(theme.accent, theme.card, 0.14), color: theme.accent }}
                >
                  <Bot size={12} />{t('xvNotesReview')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const MemoryInput: React.FC<{ theme: ThemeConfig; onAdd: (text: string) => void; t: TFunc }> = ({ theme, onAdd, t }) => {
  const [text, setText] = useState('')
  const add = () => {
    if (!text.trim()) return
    onAdd(text.trim())
    setText('')
  }
  return (
    <div className="flex items-center gap-1.5">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') add() }}
        placeholder={t('xvMemoryPlaceholder')}
        className="flex-1 h-7 px-2 rounded-[7px] border bg-transparent outline-none text-[10.5px]"
        style={{ borderColor: theme.inputBorder, color: theme.text }}
      />
      <button
        type="button"
        onClick={add}
        className="w-7 h-7 flex items-center justify-center rounded-[7px]"
        style={{ backgroundColor: tint(theme.primary, theme.card, 0.16), color: theme.primary }}
        aria-label={t('add')}
      >
        <Plus size={12} />
      </button>
    </div>
  )
}

export default XiaoVView
