import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Download, Trash2, Play, Square, Eye, MessageSquare, FolderOpen, HardDrive,
  RefreshCw, Check, X, Cpu,
} from 'lucide-react'
import type { AppSettings, EngineProgress, EngineRunningInfo, EngineStatus, ThemeConfig } from '../../types'
import { ENGINE_CATALOG, formatBytes, type EngineCatalogModel } from '../../lib/engineCatalog'
import { fetch } from '../../lib/ai'
import { tint } from '../../theme/themes'
import type { TFunc } from './ui'

interface EngineSectionProps {
  settings: AppSettings
  onPatch: (patch: Partial<AppSettings>) => void
  theme: ThemeConfig
  t: TFunc
}

const wait = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms))

const EngineSection: React.FC<EngineSectionProps> = ({ settings, onPatch, theme, t }) => {
  const [status, setStatus] = useState<EngineStatus | null>(null)
  const [progress, setProgress] = useState<EngineProgress | null>(null)
  const [startingFile, setStartingFile] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'error' } | null>(null)
  const [logText, setLogText] = useState<string>('')
  const noticeTimer = useRef<number | null>(null)
  const lang = settings.language === 'en' ? 'en' : 'zh'

  const tell = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setNotice({ text, tone })
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), tone === 'error' ? 6000 : 3000)
  }, [])

  useEffect(() => () => { if (noticeTimer.current) window.clearTimeout(noticeTimer.current) }, [])

  const loadStatus = useCallback(async () => {
    try {
      const s = await window.ipcRenderer.engineStatus()
      setStatus(s)
    } catch (e: any) {
      tell(String(e?.message || e), 'error')
    }
  }, [tell])

  useEffect(() => { void loadStatus() }, [loadStatus])

  useEffect(() => {
    const off = window.ipcRenderer.onEngineProgress?.((ev) => {
      if (!ev) return
      if (ev.stage === 'done' || ev.stage === 'error' || ev.stage === 'cancelled') {
        setProgress(null)
        if (ev.stage === 'error') tell(ev.message || '下载失败', 'error')
        void loadStatus()
      } else {
        setProgress(ev)
      }
    })
    return () => { off?.() }
  }, [loadStatus, tell])

  const downloadRuntime = async () => {
    setLogText('')
    try {
      await window.ipcRenderer.engineDownloadRuntime()
      setProgress({ task: 'runtime', id: 'runtime', stage: 'connecting', percent: 0 })
    } catch (e: any) { tell(String(e?.message || e), 'error') }
  }

  const downloadModel = async (item: EngineCatalogModel) => {
    if (!status?.runtime.installed) { tell(t('engineNeedRuntime'), 'error'); return }
    try {
      await window.ipcRenderer.engineDownloadModel({
        id: item.id,
        name: item.name,
        kind: item.kind,
        filename: item.filename,
        urls: item.urls,
        size: item.size,
        mmprojFilename: item.mmproj?.filename,
        mmprojUrls: item.mmproj?.urls,
        mmprojSize: item.mmproj?.size,
      })
      setProgress({ task: 'model', id: item.id, stage: 'connecting', filename: item.filename, percent: 0 })
    } catch (e: any) { tell(String(e?.message || e), 'error') }
  }

  const cancelDownload = async () => {
    try { await window.ipcRenderer.engineCancelDownload() } catch { /* ignore */ }
  }

  const deleteModel = async (file: string) => {
    if (confirmDelete !== file) {
      setConfirmDelete(file)
      window.setTimeout(() => setConfirmDelete(prev => prev === file ? null : prev), 3500)
      return
    }
    setConfirmDelete(null)
    try {
      await window.ipcRenderer.engineDeleteModel(file)
      await loadStatus()
    } catch (e: any) { tell(String(e?.message || e), 'error') }
  }

  /** Poll llama-server /health until ready (first load can take tens of seconds). */
  const waitHealthy = async (baseUrl: string): Promise<boolean> => {
    for (let i = 0; i < 80; i++) {
      try {
        const res = await fetch(`${baseUrl}/health`)
        if (res.ok) {
          const data = await res.json().catch(() => null)
          if (!data || data.status === 'ok' || data.status === 'ready') return true
        }
      } catch { /* still starting */ }
      await wait(1200)
    }
    return false
  }

  const applyModelToSettings = async (kind: string, running: EngineRunningInfo) => {
    const baseUrl = `http://127.0.0.1:${running.port}`
    const alias = running.alias || running.model
    let patch: Partial<AppSettings>
    if (kind === 'vision') {
      patch = { vlmProvider: 'custom', vlmBaseUrl: baseUrl, vlmModel: alias, vlmApiKey: 'local' }
    } else {
      patch = {
        llmProvider: 'custom', llmBaseUrl: baseUrl, llmModel: alias, llmApiKey: 'local',
        xvModelConfig: { provider: 'custom', apiKey: 'local', baseUrl, model: alias },
      }
    }
    onPatch(patch)
    try { await window.ipcRenderer.saveSettings({ ...settings, ...patch }) } catch { /* footer save still works */ }
    tell(t('engineApplied'), 'info')
  }

  const startUse = async (file: string, kind: string) => {
    if (!status?.runtime.installed) { tell(t('engineNeedRuntime'), 'error'); return }
    if (startingFile) return
    setLogText('')
    setStartingFile(file)
    try {
      const running = await window.ipcRenderer.engineStart({
        modelFile: file,
        port: status.defaultPort,
        ctxSize: 4096,
      })
      const ok = await waitHealthy(running.baseUrl)
      if (!ok) {
        let tail = ''
        try { tail = await window.ipcRenderer.engineLogTail(6) } catch { /* ignore */ }
        if (tail) setLogText(tail)
        throw new Error(`${t('engineStartFailed')}${tail ? `：${tail.split('\n').slice(-2).join(' ')}` : ''}`)
      }
      await loadStatus()
      await applyModelToSettings(kind, running)
    } catch (e: any) {
      tell(String(e?.message || e), 'error')
      void loadStatus()
    } finally {
      setStartingFile(null)
    }
  }

  const stopEngine = async () => {
    try { await window.ipcRenderer.engineStop(); await loadStatus() } catch (e: any) { tell(String(e?.message || e), 'error') }
  }

  const openDir = async () => {
    try { await window.ipcRenderer.engineOpenDir() } catch { /* ignore */ }
  }

  const showLog = async () => {
    try { const tail = await window.ipcRenderer.engineLogTail(12); setLogText(tail || '(empty)') } catch { /* ignore */ }
  }

  const cardStyle: React.CSSProperties = { backgroundColor: theme.card, borderColor: theme.hairline }
  const runtimeInstalled = !!status?.runtime.installed
  const running = status?.running || null
  const runningModel = running ? status?.models.find(m => m.file === running.modelFile) : undefined
  const runningKind = runningModel?.kind || (running?.mmprojFile ? 'vision' : 'text')
  const runtimeBusy = progress?.task === 'runtime'
  const catalogFiles = new Set(ENGINE_CATALOG.map(c => c.filename))
  const extraModels = (status?.models || []).filter(m => !catalogFiles.has(m.file))

  const progressBlock = (p: EngineProgress) => {
    const pct = Math.max(0, Math.min(100, p.percent ?? 0))
    const label = p.stage === 'extracting'
      ? t('engineExtracting')
      : p.stage === 'connecting'
        ? (p.message || t('engineDownload'))
        : `${formatBytes(p.downloaded || 0)} / ${formatBytes(p.total || 0)}`
    return (
      <div className="space-y-1.5">
        <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: tint(theme.text, theme.card, 0.08) }}>
          <div className="h-full rounded-full transition-[width] duration-200" style={{ width: `${pct}%`, backgroundColor: theme.primary }} />
        </div>
        <div className="flex items-center justify-between gap-2 text-[10.5px]" style={{ color: theme.textSecondary }}>
          <span className="truncate">{label}</span>
          <span className="flex items-center gap-2 shrink-0">
            {p.stage !== 'extracting' && <span className="font-mono">{pct.toFixed(1)}%</span>}
            <button type="button" onClick={cancelDownload} className="px-1.5 py-0.5 rounded hover:opacity-75" style={{ color: theme.danger }}>
              {t('engineCancel')}
            </button>
          </span>
        </div>
      </div>
    )
  }

  return (
    <section className="space-y-4 relative">
      {notice && (
        <div
          className="absolute left-1/2 -translate-x-1/2 -top-2 z-20 max-w-[94%] px-3 py-1.5 rounded-[9px] text-[11px] font-medium shadow-soft-lg animate-rise"
          style={{ backgroundColor: notice.tone === 'error' ? theme.danger : theme.text, color: notice.tone === 'error' ? '#fff' : theme.card }}
        >
          {notice.text}
        </div>
      )}

      {/* Heading */}
      <div className="flex items-start gap-2.5">
        <span className="w-8 h-8 rounded-[10px] shrink-0 flex items-center justify-center" style={{ backgroundColor: tint(theme.primary, theme.card, 0.12), color: theme.primary }}>
          <Cpu size={17} />
        </span>
        <div className="min-w-0">
          <h2 className="text-[14px] font-bold tracking-[-0.01em]" style={{ color: theme.text }}>{t('engineTitle')}</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed" style={{ color: theme.textSecondary }}>{t('engineSubtitle')}</p>
        </div>
      </div>

      {/* Runtime card */}
      <div className="rounded-card border p-4 space-y-3" style={cardStyle}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="text-[12.5px] font-semibold" style={{ color: theme.text }}>{t('engineRuntime')}</h3>
              <span className="inline-flex items-center gap-1 h-5 px-2 rounded-full text-[10px] font-semibold"
                style={{ backgroundColor: runtimeInstalled ? `${theme.success}16` : tint(theme.text, theme.card, 0.06), color: runtimeInstalled ? theme.success : theme.textMuted }}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: runtimeInstalled ? theme.success : theme.textMuted }} />
                {runtimeInstalled ? `${t('engineInstalled')}${status?.runtime.tag ? ` · ${status.runtime.tag}` : ''}` : t('engineNotInstalled')}
              </span>
            </div>
            <p className="mt-1 text-[10.5px] leading-relaxed" style={{ color: theme.textMuted }}>{t('engineRuntimeDesc')}</p>
          </div>
          {!runtimeBusy && (
            <button
              type="button"
              onClick={downloadRuntime}
              disabled={!!progress}
              className="lift h-8 px-3 rounded-[9px] text-[11px] font-semibold flex items-center gap-1.5 hover:brightness-[1.04] active:scale-[0.97] disabled:opacity-45 shrink-0"
              style={runtimeInstalled
                ? { backgroundColor: tint(theme.text, theme.card, 0.06), color: theme.textSecondary }
                : { backgroundColor: theme.primary, color: theme.onPrimary, boxShadow: `0 6px 14px -8px ${theme.primary}cc` }}
            >
              {runtimeInstalled ? <RefreshCw size={12} /> : <Download size={12} />}
              {runtimeInstalled ? t('engineReinstallRuntime') : t('engineInstallRuntime')}
            </button>
          )}
        </div>

        {runtimeBusy && progress && progressBlock(progress)}

        {/* Storage path */}
        <div className="flex items-center gap-2 pt-2 border-t text-[10.5px]" style={{ borderColor: theme.hairline, color: theme.textMuted }}>
          <HardDrive size={12} className="shrink-0" />
          <span className="shrink-0">{t('engineStorage')}</span>
          <span className="flex-1 min-w-0 truncate font-mono" title={status?.root}>{status?.root || '…'}</span>
          <button type="button" onClick={openDir} className="shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded-md hover:opacity-75" style={{ color: theme.primary }}>
            <FolderOpen size={11} />{t('engineOpenDir')}
          </button>
        </div>
      </div>

      {/* Running / stopped card */}
      <div className="rounded-card border p-4 space-y-3" style={cardStyle}>
        <div className="flex items-center gap-2.5">
          <span className="w-7 h-7 rounded-[9px] shrink-0 flex items-center justify-center"
            style={{ backgroundColor: running ? `${theme.success}16` : tint(theme.text, theme.card, 0.05), color: running ? theme.success : theme.textMuted }}>
            <Play size={13} />
          </span>
          <div className="flex-1 min-w-0">
            <p className="text-[12px] font-semibold truncate" style={{ color: theme.text }}>
              {startingFile ? t('engineStarting') : running ? `${t('engineRunning')} · ${running.alias}` : t('engineStopped')}
            </p>
            <p className="mt-0.5 text-[10.5px] truncate font-mono" style={{ color: theme.textMuted }}>
              {startingFile ? t('engineLoadHint') : running ? `${running.baseUrl} · ${running.modelFile}` : '—'}
            </p>
          </div>
          {running && !startingFile && (
            <button type="button" onClick={stopEngine}
              className="lift h-7 px-2.5 rounded-[8px] text-[11px] font-semibold flex items-center gap-1 shrink-0 hover:brightness-95 active:scale-[0.97]"
              style={{ backgroundColor: tint(theme.danger, theme.card, 0.12), color: theme.danger }}>
              <Square size={10} />{t('engineStop')}
            </button>
          )}
          {(startingFile || running) && (
            <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin opacity-60 shrink-0" style={{ color: theme.primary }} />
          )}
        </div>
        {running && !startingFile && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => applyModelToSettings(runningKind, running)}
              className="lift h-7 px-2.5 rounded-[8px] text-[11px] font-semibold flex items-center gap-1 hover:brightness-[1.04] active:scale-[0.97]"
              style={{ backgroundColor: tint(theme.primary, theme.card, 0.12), color: theme.primary }}
            >
              <Check size={11} />{runningKind === 'vision' ? t('engineApplyVision') : t('engineApplyText')}
            </button>
          </div>
        )}
      </div>

      {/* Catalog */}
      <div className="space-y-2.5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="eyebrow shrink-0" style={{ color: theme.textSecondary }}>{t('engineRecommended')}</h2>
        </div>
        <p className="text-[10.5px] leading-relaxed -mt-1" style={{ color: theme.textMuted }}>{t('engineCatalogDesc')}</p>

        {ENGINE_CATALOG.map(item => {
          const downloaded = status?.models.find(m => m.file === item.filename)
          const active = running?.modelFile === item.filename && !startingFile
          const isStarting = startingFile === item.filename
          const prog = progress && progress.task === 'model' && progress.id === item.id ? progress : null
          const totalSize = item.size + (item.mmproj?.size || 0)
          const kindColor = item.kind === 'vision' ? theme.primary : theme.accent
          return (
            <div key={item.id} className="rounded-card border p-3.5 space-y-2.5"
              style={{
                backgroundColor: theme.card,
                borderColor: active ? tint(theme.success, theme.card, 0.45) : theme.hairline,
                boxShadow: active ? `0 0 0 3px ${tint(theme.success, theme.card, 0.92)}` : `0 1px 2px ${theme.hairline}`,
              }}>
              <div className="flex items-start gap-2.5">
                <span className="w-8 h-8 rounded-[10px] shrink-0 flex items-center justify-center"
                  style={{ backgroundColor: tint(kindColor, theme.card, 0.13), color: kindColor }}>
                  {item.kind === 'vision' ? <Eye size={15} /> : <MessageSquare size={15} />}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center flex-wrap gap-1.5">
                    <span className="text-[12.5px] font-semibold leading-tight" style={{ color: theme.text }}>{item.name}</span>
                    {item.recommended && (
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full" style={{ backgroundColor: tint(theme.primary, theme.card, 0.15), color: theme.primary }}>
                        {t('engineTagRecommended')}
                      </span>
                    )}
                    <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full" style={{ backgroundColor: tint(theme.text, theme.card, 0.06), color: theme.textSecondary }}>
                      {item.quant}
                    </span>
                  </div>
                  <p className="mt-1 text-[10.5px] leading-relaxed" style={{ color: theme.textSecondary }}>{item.desc[lang]}</p>
                  <p className="mt-1 text-[10px] flex items-center gap-1.5" style={{ color: theme.textMuted }}>
                    <span className="font-semibold px-1.5 py-0.5 rounded-full" style={{ backgroundColor: tint(kindColor, theme.card, 0.1), color: kindColor }}>
                      {item.kind === 'vision' ? t('engineTagVision') : t('engineTagText')}
                    </span>
                    <span className="font-mono">{formatBytes(totalSize)}</span>
                  </p>
                </div>
              </div>

              {prog ? (
                progressBlock(prog)
              ) : downloaded ? (
                <div className="flex items-center gap-2 pt-1 border-t" style={{ borderColor: theme.hairline }}>
                  <span className="flex items-center gap-1 text-[10.5px] font-semibold shrink-0" style={{ color: theme.success }}>
                    <Check size={12} />{active ? t('engineRunning') : t('engineDownloaded')}
                  </span>
                  <div className="flex-1" />
                  {confirmDelete === item.filename ? (
                    <button type="button" onClick={() => deleteModel(item.filename)}
                      className="h-7 px-2 rounded-[8px] text-[10.5px] font-semibold" style={{ backgroundColor: theme.danger, color: '#fff' }}>
                      {t('engineDelete')}?
                    </button>
                  ) : (
                    <button type="button" onClick={() => deleteModel(item.filename)} aria-label={t('engineDelete')} title={t('engineDelete')}
                      className="w-7 h-7 flex items-center justify-center rounded-[8px] hover:opacity-75" style={{ color: theme.textMuted }}>
                      <Trash2 size={13} />
                    </button>
                  )}
                  {!active && (
                    <button
                      type="button"
                      onClick={() => startUse(downloaded.file, downloaded.kind || item.kind)}
                      disabled={!!startingFile || !runtimeInstalled}
                      title={!runtimeInstalled ? t('engineNeedRuntime') : undefined}
                      className="lift h-7 px-2.5 rounded-[8px] text-[11px] font-semibold flex items-center gap-1 hover:brightness-[1.04] active:scale-[0.97] disabled:opacity-45"
                      style={{ backgroundColor: theme.primary, color: theme.onPrimary }}
                    >
                      {isStarting
                        ? <span className="w-3 h-3 rounded-full border-2 border-current border-t-transparent animate-spin opacity-70" />
                        : <Play size={11} />}
                      {isStarting ? t('engineStarting') : t('engineStartUse')}
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2 pt-1 border-t" style={{ borderColor: theme.hairline }}>
                  <div className="flex-1" />
                  <button
                    type="button"
                    onClick={() => downloadModel(item)}
                    disabled={!!progress}
                    title={!runtimeInstalled ? t('engineNeedRuntime') : undefined}
                    className="lift h-7 px-3 rounded-[8px] text-[11px] font-semibold flex items-center gap-1.5 hover:brightness-[1.04] active:scale-[0.97] disabled:opacity-45"
                    style={{ backgroundColor: tint(kindColor, theme.card, 0.13), color: kindColor }}
                  >
                    <Download size={12} />{t('engineDownload')} · {formatBytes(totalSize)}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Locally present models not in the catalog */}
      {extraModels.length > 0 && (
        <div className="space-y-2.5">
          <h2 className="eyebrow" style={{ color: theme.textSecondary }}>{t('engineLocalModels')}</h2>
          {extraModels.map(m => (
            <div key={m.file} className="rounded-card border p-3 flex items-center gap-2.5" style={cardStyle}>
              <span className="w-8 h-8 rounded-[10px] shrink-0 flex items-center justify-center"
                style={{ backgroundColor: tint(theme.accent, theme.card, 0.13), color: theme.accent }}>
                {m.kind === 'vision' ? <Eye size={15} /> : <MessageSquare size={15} />}
              </span>
              <div className="flex-1 min-w-0">
                <p className="text-[12px] font-semibold truncate" style={{ color: theme.text }} title={m.file}>{m.name}</p>
                <p className="text-[10px] font-mono" style={{ color: theme.textMuted }}>{formatBytes(m.size)}{m.mmproj ? ` · mmproj ✓` : ''}</p>
              </div>
              {confirmDelete === m.file ? (
                <button type="button" onClick={() => deleteModel(m.file)}
                  className="h-7 px-2 rounded-[8px] text-[10.5px] font-semibold" style={{ backgroundColor: theme.danger, color: '#fff' }}>
                  {t('engineDelete')}?
                </button>
              ) : (
                <button type="button" onClick={() => deleteModel(m.file)} aria-label={t('engineDelete')}
                  className="w-7 h-7 flex items-center justify-center rounded-[8px] hover:opacity-75" style={{ color: theme.textMuted }}>
                  <Trash2 size={13} />
                </button>
              )}
              <button
                type="button"
                onClick={() => startUse(m.file, m.kind)}
                disabled={!!startingFile || !runtimeInstalled}
                className="lift h-7 px-2.5 rounded-[8px] text-[11px] font-semibold flex items-center gap-1 disabled:opacity-45"
                style={{ backgroundColor: theme.primary, color: theme.onPrimary }}
              >
                {startingFile === m.file
                  ? <span className="w-3 h-3 rounded-full border-2 border-current border-t-transparent animate-spin opacity-70" />
                  : <Play size={11} />}
                {t('engineStartUse')}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Optional log tail */}
      <div className="flex items-center gap-2">
        <button type="button" onClick={showLog} className="text-[10.5px] underline-offset-2 hover:underline" style={{ color: theme.textMuted }}>
          {t('engineLogs')}
        </button>
        {logText && (
          <button type="button" onClick={() => setLogText('')} className="w-4 h-4 flex items-center justify-center rounded-full hover:opacity-75" style={{ color: theme.textMuted }}>
            <X size={10} />
          </button>
        )}
      </div>
      {logText && (
        <pre className="text-[10px] leading-relaxed whitespace-pre-wrap break-all rounded-[10px] border p-2.5 max-h-40 overflow-auto custom-scrollbar"
          style={{ backgroundColor: theme.inputBg, borderColor: theme.hairline, color: theme.textSecondary }}>
          {logText}
        </pre>
      )}
    </section>
  )
}

export default EngineSection