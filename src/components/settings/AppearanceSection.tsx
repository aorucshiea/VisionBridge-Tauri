import React from 'react'
import { Check, Bot } from 'lucide-react'
import type { ThemeConfig, ThemeName } from '../../types'
import { themes, tint } from '../../theme/themes'
import type { TFunc } from './ui'

interface AppearanceSectionProps {
  settings: {
    enableTextSelection: boolean
    selectionTrigger: 'auto' | 'hotkey'
    closeAction: 'tray' | 'quit'
    theme: string
    language: string
    xvCompanion: boolean
  }
  onPatch: (patch: Partial<{ enableTextSelection: boolean; selectionTrigger: 'auto' | 'hotkey'; closeAction: 'tray' | 'quit'; theme: ThemeName; language: 'zh' | 'en'; xvCompanion: boolean }>) => void
  theme: ThemeConfig
  t: TFunc
}

function Toggle({ on, onToggle, theme }: { on: boolean; onToggle: () => void; theme: ThemeConfig }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onToggle}
      className="relative w-11 h-6 rounded-full shrink-0 transition-colors duration-base ease-out-quart"
      style={{ backgroundColor: on ? theme.primary : theme.inputBorder }}
    >
      <span
        className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform duration-base ease-out-quart"
        style={{ transform: `translateX(${on ? '1.25rem' : '0'})`, boxShadow: '0 1px 3px rgba(0,0,0,0.25)' }}
      />
    </button>
  )
}

/** Theme swatch: a miniature of the palette rather than just a colour dot. */
function ThemeSwatch({ active, palette, label, onClick }: {
  active: boolean
  palette: ThemeConfig
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="group relative flex flex-col gap-2 p-2 rounded-[13px] border text-left lift active:scale-[0.98]"
      style={{
        backgroundColor: palette.background,
        borderColor: active ? palette.primary : palette.border,
        boxShadow: active ? `0 0 0 1px ${palette.primary}, 0 8px 18px -12px ${palette.primary}88` : undefined,
      }}
    >
      {active && (
        <span
          aria-hidden
          className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full flex items-center justify-center"
          style={{ backgroundColor: palette.primary, color: palette.onPrimary, boxShadow: `0 0 0 2px ${palette.background}` }}
        >
          <Check size={10} strokeWidth={3} />
        </span>
      )}
      <span
        aria-hidden
        className="block w-full h-8 rounded-[8px] overflow-hidden border relative"
        style={{ backgroundColor: palette.card, borderColor: palette.hairline }}
      >
        <span className="absolute inset-x-0 top-0 h-1/2" style={{ background: `linear-gradient(135deg, ${palette.primary}28, transparent)` }} />
        <span className="relative flex items-end gap-1 h-full px-2 pb-1.5">
          <span className="h-1.5 rounded-full" style={{ width: '38%', backgroundColor: palette.text, opacity: 0.78 }} />
          <span className="h-1.5 rounded-full flex-1" style={{ backgroundColor: palette.textMuted, opacity: 0.45 }} />
          <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: palette.primary, boxShadow: `0 0 0 1.5px ${palette.background}` }} />
        </span>
      </span>
      <span className="flex items-center gap-1.5 text-[11px] font-semibold leading-none" style={{ color: palette.text }}>
        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: palette.primary }} />
        {label}
      </span>
    </button>
  )
}

const AppearanceSection: React.FC<AppearanceSectionProps> = ({ settings, onPatch, theme, t }) => {
  const languages: Array<{ id: 'zh' | 'en'; label: string }> = [
    { id: 'zh', label: '中文' },
    { id: 'en', label: 'English' },
  ]

  return (
    <section className="space-y-2.5">
      <h2 className="eyebrow" style={{ color: theme.textSecondary }}>{t('appearance')}</h2>

      <div className="rounded-card border divide-y" style={{ backgroundColor: theme.card, borderColor: theme.hairline }}>
        {/* XiaoV live companion — watches captures / selections / chats and chimes in. */}
        <div className="flex items-center justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold flex items-center gap-2" style={{ color: theme.text }}>
              <span className="w-5 h-5 rounded-[6px] shrink-0 flex items-center justify-center" style={{ backgroundColor: tint(theme.accent, theme.card, 0.15), color: theme.accent }}>
                <Bot size={12} />
              </span>
              {t('xvCompanion')}
            </p>
            <p className="text-[11px] mt-0.5 leading-relaxed" style={{ color: theme.textMuted }}>{t('xvCompanionDesc')}</p>
          </div>
          <Toggle
            on={settings.xvCompanion !== false}
            onToggle={() => onPatch({ xvCompanion: !(settings.xvCompanion !== false) })}
            theme={theme}
          />
        </div>

        {/* Behaviour */}
        <div className="flex items-center justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold" style={{ color: theme.text }}>{t('textSelection')}</p>
            <p className="text-[11px] mt-0.5" style={{ color: theme.textMuted }}>{t('textSelectionDesc')}</p>
          </div>
          <Toggle
            on={settings.enableTextSelection}
            onToggle={() => onPatch({ enableTextSelection: !settings.enableTextSelection })}
            theme={theme}
          />
        </div>

        {/* Trigger mode — only meaningful when text selection is on. */}
        {settings.enableTextSelection && (
          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <p className="text-[13px] font-semibold" style={{ color: theme.text }}>{t('selectionTrigger')}</p>
            <div
              className="inline-flex p-0.5 rounded-[9px] border"
              style={{ backgroundColor: theme.inputBg, borderColor: theme.inputBorder }}
              role="group"
              aria-label={t('selectionTrigger')}
            >
              {([['auto', 'triggerAuto'], ['hotkey', 'triggerHotkey']] as const).map(([id, key]) => {
                const selected = settings.selectionTrigger === id
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onPatch({ selectionTrigger: id })}
                    className="px-3 py-1.5 rounded-[7px] text-[11px] font-semibold transition-[background-color,color] duration-base ease-out-quart"
                    style={{
                      backgroundColor: selected ? theme.card : 'transparent',
                      color: selected ? theme.text : theme.textMuted,
                      boxShadow: selected ? `0 1px 2px ${theme.hairline}` : undefined,
                    }}
                  >
                    {t(key)}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Close behaviour — replaces the old native close dialog. */}
        <div className="flex items-center justify-between gap-4 px-4 py-3.5">
          <p className="text-[13px] font-semibold" style={{ color: theme.text }}>{t('closeBehavior')}</p>
          <div
            className="inline-flex p-0.5 rounded-[9px] border"
            style={{ backgroundColor: theme.inputBg, borderColor: theme.inputBorder }}
            role="group"
            aria-label={t('closeBehavior')}
          >
            {([['tray', 'closeToTray'], ['quit', 'closeQuit']] as const).map(([id, key]) => {
              const selected = settings.closeAction === id
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onPatch({ closeAction: id })}
                  className="px-3 py-1.5 rounded-[7px] text-[11px] font-semibold whitespace-nowrap transition-[background-color,color] duration-base ease-out-quart"
                  style={{
                    backgroundColor: selected ? theme.card : 'transparent',
                    color: selected ? theme.text : theme.textMuted,
                    boxShadow: selected ? `0 1px 2px ${theme.hairline}` : undefined,
                  }}
                >
                  {t(key)}
                </button>
              )
            })}
          </div>
        </div>

        {/* Palette */}
        <div className="px-4 py-3.5 space-y-2.5">
          <p className="eyebrow" style={{ color: theme.textMuted }}>{t('theme')}</p>
          <div className="grid grid-cols-4 gap-2">
            {Object.entries(themes).map(([key, palette]) => (
              <ThemeSwatch
                key={key}
                active={settings.theme === key}
                palette={palette}
                label={settings.language === 'zh' ? palette.name : palette.nameEn}
                onClick={() => onPatch({ theme: key as ThemeName })}
              />
            ))}
          </div>
        </div>

        {/* Language */}
        <div className="flex items-center justify-between gap-4 px-4 py-3.5">
          <p className="text-[13px] font-semibold" style={{ color: theme.text }}>{t('language')}</p>
          <div
            className="inline-flex p-0.5 rounded-[9px] border"
            style={{ backgroundColor: theme.inputBg, borderColor: theme.inputBorder }}
            role="group"
            aria-label={t('language')}
          >
            {languages.map(lang => {
              const selected = settings.language === lang.id
              return (
                <button
                  key={lang.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onPatch({ language: lang.id })}
                  className="px-3.5 py-1.5 rounded-[7px] text-[11px] font-semibold transition-[background-color,color] duration-base ease-out-quart"
                  style={{
                    backgroundColor: selected ? theme.card : 'transparent',
                    color: selected ? theme.text : theme.textMuted,
                    boxShadow: selected ? `0 1px 2px ${theme.hairline}` : undefined,
                  }}
                >
                  {lang.label}
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}

export default AppearanceSection
