import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  FileSearch,
  FolderOpen,
  FolderTree,
  Info,
  KeyRound,
  Keyboard,
  Loader2,
  Moon,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type {
  CliDriverInfo,
  ConfigUpdatePayload,
  ObsidianConnectPayload,
  ObsidianStatus,
  OcrMode,
  PublicConfig,
  StorageMode,
} from '../types';
import { resolveDriverModel } from '../utils/cliModels';

type SettingsSection =
  | 'appearance'
  | 'obsidian'
  | 'cli'
  | 'parsing'
  | 'api'
  | 'shortcuts';

type BodyFont = 'sans' | 'serif';
type ProseSize = 'sm' | 'md' | 'lg';
type ProseWidth = 'narrow' | 'standard' | 'wide';

interface SettingsModalProps {
  open: boolean;
  config: PublicConfig | null;
  obsidianStatus: ObsidianStatus | null;
  clis: CliDriverInfo[];
  cliModels: Record<string, string>;
  isDark: boolean;
  isConnectingObsidian: boolean;
  isRefreshingClis: boolean;
  onSetDark: (dark: boolean) => void;
  onResetLayout: () => void;
  onSelectCliModel: (cliId: string, modelId: string) => Promise<void>;
  onRefreshClis: () => Promise<void>;
  onClose: () => void;
  onSave: (payload: ConfigUpdatePayload) => Promise<PublicConfig>;
  onConnectObsidian: (payload: ObsidianConnectPayload) => Promise<void>;
  onRefreshObsidianStatus: () => Promise<void>;
}

const API_PRESETS = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '本地 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b' },
] as const;

const SHORTCUTS_LIST = [
  { keys: ['⌘ / Ctrl', 'K'], label: '聚焦 AI 对话输入框（如已收起则自动展开）' },
  { keys: ['⌘ / Ctrl', 'B'], label: '展开 / 收起左侧学科与目录侧边栏' },
  { keys: ['⌘ / Ctrl', 'J'], label: '展开 / 收起右侧 AI 对话栏' },
  { keys: ['⌘ / Ctrl', 'Shift', 'M'], label: '最大化 / 还原 AI 对话栏（保留左侧目录）' },
  { keys: ['Enter'], label: '发送消息（Shift + Enter 换行）' },
  { keys: ['Esc'], label: '关闭当前弹窗、下拉菜单或路线图浮层' },
] as const;

function readBodyFont(): BodyFont {
  try {
    return localStorage.getItem('study.ui.bodyFont.v2') === 'serif' ? 'serif' : 'sans';
  } catch {
    return 'sans';
  }
}

function readProseSize(): ProseSize {
  try {
    const val = localStorage.getItem('study.ui.proseSize');
    return val === 'sm' || val === 'lg' ? val : 'md';
  } catch {
    return 'md';
  }
}

function readProseWidth(): ProseWidth {
  try {
    const val = localStorage.getItem('study.ui.proseWidth');
    return val === 'narrow' || val === 'wide' ? val : 'standard';
  } catch {
    return 'standard';
  }
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  config,
  obsidianStatus,
  clis,
  cliModels,
  isDark,
  isConnectingObsidian,
  isRefreshingClis,
  onSetDark,
  onResetLayout,
  onSelectCliModel,
  onRefreshClis,
  onClose,
  onSave,
  onConnectObsidian,
  onRefreshObsidianStatus,
}) => {
  const [activeSection, setActiveSection] = useState<SettingsSection>('appearance');

  // Local instant UI preferences
  const [bodyFont, setBodyFont] = useState<BodyFont>(readBodyFont);
  const [proseSize, setProseSize] = useState<ProseSize>(readProseSize);
  const [proseWidth, setProseWidth] = useState<ProseWidth>(readProseWidth);

  // Persisted backend config fields (.study-config.json)
  const [vaultPath, setVaultPath] = useState('');
  const [vaultName, setVaultName] = useState('');
  const [subdir, setSubdir] = useState('AI复习笔记');
  const [storageMode, setStorageMode] = useState<StorageMode>('obsidian_direct');
  const [autoSync, setAutoSync] = useState(true);
  const [defaultCliAgent, setDefaultCliAgent] = useState('auto');
  const [defaultOcr, setDefaultOcr] = useState<OcrMode>('auto');
  const [renderDpi, setRenderDpi] = useState(160);
  const [llmBaseUrl, setLlmBaseUrl] = useState('');
  const [llmModel, setLlmModel] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);

  // Action states
  const [isSaving, setIsSaving] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [isRefreshingObsidian, setIsRefreshingObsidian] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBodyFont(readBodyFont());
    setProseSize(readProseSize());
    setProseWidth(readProseWidth());
    setShowApiKey(false);
    setSavedFeedback(false);
    setError(null);
  }, [open]);

  useEffect(() => {
    if (!open || !config) return;
    setVaultPath(config.obsidian_vault_path || '');
    setVaultName(config.obsidian_vault_name || obsidianStatus?.configured_vault_name || '');
    setSubdir(config.obsidian_subdir || 'AI复习笔记');
    setStorageMode(config.storage_mode || 'obsidian_direct');
    setAutoSync(Boolean(config.auto_sync_obsidian));
    setDefaultCliAgent(config.default_cli_agent || 'auto');
    setDefaultOcr(config.default_ocr_mode || 'auto');
    setRenderDpi(config.render_dpi || 160);
    setLlmBaseUrl(config.llm_base_url || '');
    setLlmModel(config.llm_model || '');
    setLlmApiKey('');
    setClearApiKey(false);
  }, [open, config, obsidianStatus?.configured_vault_name]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const hasUnsavedConfig = useMemo(() => {
    if (!config) return false;
    return (
      vaultPath.trim() !== (config.obsidian_vault_path || '').trim() ||
      (subdir.trim() || 'AI复习笔记') !== (config.obsidian_subdir || 'AI复习笔记') ||
      storageMode !== (config.storage_mode || 'obsidian_direct') ||
      autoSync !== Boolean(config.auto_sync_obsidian) ||
      defaultCliAgent !== (config.default_cli_agent || 'auto') ||
      defaultOcr !== (config.default_ocr_mode || 'auto') ||
      renderDpi !== (config.render_dpi || 160) ||
      llmBaseUrl.trim() !== (config.llm_base_url || '').trim() ||
      llmModel.trim() !== (config.llm_model || '').trim() ||
      Boolean(llmApiKey.trim()) ||
      clearApiKey
    );
  }, [
    config,
    vaultPath,
    subdir,
    storageMode,
    autoSync,
    defaultCliAgent,
    defaultOcr,
    renderDpi,
    llmBaseUrl,
    llmModel,
    llmApiKey,
    clearApiKey,
  ]);

  if (!open) return null;

  const pathUnchanged = vaultPath.trim() === (config?.obsidian_vault_path ?? '').trim();
  const detectedVaults = obsidianStatus?.vaults ?? [];
  const readyCliCount = clis.filter((c) => c.installed && c.id !== 'manual').length;
  const obsidianConnected = Boolean(
    obsidianStatus?.connected || (config?.vault_exists && config?.is_obsidian_vault)
  );

  const handleBodyFontChange = (val: BodyFont) => {
    setBodyFont(val);
    try {
      localStorage.setItem('study.ui.bodyFont.v2', val);
    } catch {
      // ignore storage failure
    }
    window.dispatchEvent(new CustomEvent('study:body-font', { detail: val }));
  };

  const handleProseSizeChange = (val: ProseSize) => {
    setProseSize(val);
    try {
      localStorage.setItem('study.ui.proseSize', val);
    } catch {
      // ignore storage failure
    }
    window.dispatchEvent(new CustomEvent('study:prose-size', { detail: val }));
  };

  const handleProseWidthChange = (val: ProseWidth) => {
    setProseWidth(val);
    try {
      localStorage.setItem('study.ui.proseWidth', val);
    } catch {
      // ignore storage failure
    }
    window.dispatchEvent(new CustomEvent('study:prose-width', { detail: val }));
  };

  const handleAutoDetectConnect = async () => {
    setError(null);
    try {
      await onConnectObsidian({
        auto_detect: true,
        subdir: subdir.trim() || 'AI复习笔记',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '自动检测 Obsidian 仓库失败');
    }
  };

  const handleRefreshDetection = async () => {
    setIsRefreshingObsidian(true);
    try {
      await onRefreshObsidianStatus();
    } finally {
      setIsRefreshingObsidian(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSavedFeedback(false);
    setError(null);
    try {
      const payload: ConfigUpdatePayload = {
        obsidian_vault_path: vaultPath.trim(),
        obsidian_vault_name: vaultName.trim(),
        obsidian_subdir: subdir.trim() || 'AI复习笔记',
        storage_mode: storageMode,
        default_cli_agent: defaultCliAgent,
        auto_sync_obsidian: autoSync,
        default_ocr_mode: defaultOcr,
        render_dpi: renderDpi,
        llm_base_url: llmBaseUrl.trim(),
        llm_model: llmModel.trim(),
      };
      if (clearApiKey) {
        payload.clear_api_key = true;
      } else if (llmApiKey.trim()) {
        payload.llm_api_key = llmApiKey.trim();
      }
      await onSave(payload);
      setLlmApiKey('');
      setClearApiKey(false);
      setSavedFeedback(true);
      window.setTimeout(() => setSavedFeedback(false), 2400);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存配置失败');
    } finally {
      setIsSaving(false);
    }
  };

  const navItems: Array<{
    id: SettingsSection;
    label: string;
    icon: React.ReactNode;
    meta?: React.ReactNode;
  }> = [
    {
      id: 'appearance',
      label: '外观与阅读',
      icon: <Type className="h-3.5 w-3.5" />,
    },
    {
      id: 'obsidian',
      label: 'Obsidian 同步',
      icon: <FolderOpen className="h-3.5 w-3.5" />,
      meta: (
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            obsidianConnected ? 'bg-ok' : 'bg-ink-3/60'
          }`}
          title={obsidianConnected ? '已连接 Vault' : '未连接'}
        />
      ),
    },
    {
      id: 'cli',
      label: 'CLI 与模型',
      icon: <Terminal className="h-3.5 w-3.5" />,
      meta: isRefreshingClis ? (
        <Loader2 className="h-3 w-3 animate-spin text-ink-3" />
      ) : (
        <span className="font-mono text-[10.5px] tabular-nums text-ink-3">
          {readyCliCount}
        </span>
      ),
    },
    {
      id: 'parsing',
      label: '解析与 OCR',
      icon: <FileSearch className="h-3.5 w-3.5" />,
    },
    {
      id: 'api',
      label: '云端 API',
      icon: <KeyRound className="h-3.5 w-3.5" />,
      meta: config?.llm_configured ? (
        <span className="h-1.5 w-1.5 rounded-full bg-ok" title="已配置" />
      ) : undefined,
    },
    {
      id: 'shortcuts',
      label: '快捷键',
      icon: <Keyboard className="h-3.5 w-3.5" />,
    },
  ];

  const previewFontSizePx =
    proseSize === 'sm' ? '14px' : proseSize === 'lg' ? '16.5px' : '15px';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-solid/45 p-3 backdrop-blur-sm sm:p-5"
      onClick={onClose}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="flex h-[min(640px,88vh)] w-full max-w-3xl flex-col overflow-hidden rounded-md border border-line bg-panel shadow-pop"
      >
        {/* Top Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2.5">
            <h2
              id="settings-modal-title"
              className="text-[15px] font-semibold text-ink"
            >
              工作台设置
            </h2>
            <span className="hidden text-[11.5px] text-ink-3 sm:inline">
              外观即时生效 · 配置持久保存于 <code className="font-mono">.study-config.json</code>
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="rounded p-1.5 text-ink-3 transition hover:bg-muted hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Main Two-Column Content */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Left Navigation Rail (horizontal strip on small viewports) */}
          <nav
            aria-label="设置分类"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-paper/70 px-2.5 py-2 sm:w-[176px] sm:flex-col sm:gap-0.5 sm:overflow-y-auto sm:border-r sm:border-b-0 sm:px-2.5 sm:py-3"
          >
            {navItems.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`settings-tab-${item.id}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setActiveSection(item.id)}
                  className={`relative flex shrink-0 items-center justify-between gap-2 rounded px-2.5 py-2 text-left text-[12.5px] transition ${
                    active
                      ? 'bg-selected font-semibold text-ink'
                      : 'text-ink-2 hover:bg-muted/70 hover:text-ink'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="hidden sm:block absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-accent"
                    />
                  )}
                  <span className="flex items-center gap-2">
                    <span className={active ? 'text-accent' : 'text-ink-3'}>
                      {item.icon}
                    </span>
                    <span className="whitespace-nowrap">{item.label}</span>
                  </span>
                  {item.meta}
                </button>
              );
            })}
          </nav>

          {/* Right Panel Body */}
          <div className="min-w-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
            {error && (
              <div className="mb-4 flex items-center gap-2 rounded-md border border-line bg-bad-soft/80 px-3.5 py-2.5 text-xs text-bad">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* 1. Appearance & Reading */}
            {activeSection === 'appearance' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-ink">外观与阅读排版</h3>
                  <p className="mt-0.5 text-xs text-ink-3">
                    所有阅读选项修改后立即生效，无需点击保存
                  </p>
                </div>

                {/* Theme */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
                  <div>
                    <div className="text-xs font-medium text-ink">界面主题</div>
                    <div className="mt-0.5 text-[11px] text-ink-3">
                      暖纸浅色或低眩光炭灰深色
                    </div>
                  </div>
                  <div className="inline-flex rounded border border-line bg-paper p-0.5">
                    <button
                      type="button"
                      data-testid="settings-theme-light"
                      onClick={() => onSetDark(false)}
                      className={`inline-flex items-center gap-1.5 rounded-sm px-3 py-1 text-xs transition ${
                        !isDark
                          ? 'bg-panel font-medium text-ink shadow-sm'
                          : 'text-ink-3 hover:text-ink'
                      }`}
                    >
                      <Sun className="h-3.5 w-3.5" />
                      <span>暖纸浅色</span>
                    </button>
                    <button
                      type="button"
                      data-testid="settings-theme-dark"
                      onClick={() => onSetDark(true)}
                      className={`inline-flex items-center gap-1.5 rounded-sm px-3 py-1 text-xs transition ${
                        isDark
                          ? 'bg-panel font-medium text-ink shadow-sm'
                          : 'text-ink-3 hover:text-ink'
                      }`}
                    >
                      <Moon className="h-3.5 w-3.5" />
                      <span>炭灰深色</span>
                    </button>
                  </div>
                </div>

                {/* Body Font */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
                  <div>
                    <div className="text-xs font-medium text-ink">阅读正文字体</div>
                    <div className="mt-0.5 text-[11px] text-ink-3">
                      默认无衬线黑体，适合密集长文与代码混排
                    </div>
                  </div>
                  <div className="inline-flex rounded border border-line bg-paper p-0.5">
                    {([
                      { id: 'sans', label: '无衬线（推荐）' },
                      { id: 'serif', label: '衬线书刊' },
                    ] as const).map((opt) => {
                      const active = bodyFont === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`body-font-${opt.id}`}
                          aria-pressed={active}
                          onClick={() => handleBodyFontChange(opt.id)}
                          className={`rounded-sm px-3 py-1 text-xs transition ${
                            active
                              ? 'bg-panel font-medium text-ink shadow-sm'
                              : 'text-ink-3 hover:text-ink'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Font Size */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
                  <div>
                    <div className="text-xs font-medium text-ink">笔记正文字号</div>
                    <div className="mt-0.5 text-[11px] text-ink-3">
                      同步微调行高，避免长时间复习眼疲劳
                    </div>
                  </div>
                  <div className="inline-flex rounded border border-line bg-paper p-0.5">
                    {([
                      { id: 'sm', label: '偏小 14px' },
                      { id: 'md', label: '适中 15px' },
                      { id: 'lg', label: '偏大 16.5px' },
                    ] as const).map((opt) => {
                      const active = proseSize === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`prose-size-${opt.id}`}
                          aria-pressed={active}
                          onClick={() => handleProseSizeChange(opt.id)}
                          className={`rounded-sm px-2.5 py-1 text-xs transition ${
                            active
                              ? 'bg-panel font-medium text-ink shadow-sm'
                              : 'text-ink-3 hover:text-ink'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Reading Width */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
                  <div>
                    <div className="text-xs font-medium text-ink">阅读列宽</div>
                    <div className="mt-0.5 text-[11px] text-ink-3">
                      控制画布中笔记正文与表格的最大宽度
                    </div>
                  </div>
                  <div className="inline-flex rounded border border-line bg-paper p-0.5">
                    {([
                      { id: 'narrow', label: '专注' },
                      { id: 'standard', label: '标准' },
                      { id: 'wide', label: '宽展' },
                    ] as const).map((opt) => {
                      const active = proseWidth === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`prose-width-${opt.id}`}
                          aria-pressed={active}
                          onClick={() => handleProseWidthChange(opt.id)}
                          className={`rounded-sm px-3 py-1 text-xs transition ${
                            active
                              ? 'bg-panel font-medium text-ink shadow-sm'
                              : 'text-ink-3 hover:text-ink'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Typography Preview */}
                <div className="rounded-md border border-line bg-paper p-4">
                  <div className="mb-2 flex items-center justify-between text-[11px] text-ink-3">
                    <span>实时排版预览</span>
                    <span className="font-mono">
                      {bodyFont === 'sans' ? '无衬线' : '衬线'} · {previewFontSizePx} ·{' '}
                      {proseWidth === 'narrow' ? '专注' : proseWidth === 'wide' ? '宽展' : '标准'}
                    </span>
                  </div>
                  <div
                    style={{
                      fontFamily: bodyFont === 'serif' ? 'var(--font-serif)' : 'var(--font-sans)',
                      fontSize: previewFontSizePx,
                      lineHeight: proseSize === 'sm' ? 1.76 : proseSize === 'lg' ? 1.88 : 1.82,
                    }}
                    className="space-y-2 text-ink"
                  >
                    <p className="m-0">
                      关系代数中，自然连接 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.86em]">R ⋈ S</code> 会自动按同名属性等值匹配并去重；工程里通常对应 SQL 的{' '}
                      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.86em]">NATURAL JOIN</code>。
                    </p>
                    <pre className="m-0 overflow-x-auto rounded border border-line bg-muted/85 px-3 py-2 font-mono text-[12.5px] leading-relaxed">
                      <span className="hljs-keyword">SELECT</span> Sname, Grade{' '}
                      <span className="hljs-keyword">FROM</span> Student{' '}
                      <span className="hljs-keyword">WHERE</span> Grade &gt;={' '}
                      <span className="hljs-number">90</span>;{' '}
                      <span className="hljs-comment">-- 高分筛选</span>
                    </pre>
                  </div>
                </div>

                {/* Workspace Layout Reset */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div>
                    <div className="text-xs font-medium text-ink">工作台分栏布局</div>
                    <div className="mt-0.5 text-[11px] text-ink-3">
                      恢复左侧目录宽度、画布与 AI 栏比例及折叠状态
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="settings-reset-layout"
                    onClick={onResetLayout}
                    className="inline-flex items-center gap-1.5 rounded border border-line bg-paper px-3 py-1.5 text-xs font-medium text-ink-2 transition hover:border-line-strong hover:text-ink"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>恢复默认布局</span>
                  </button>
                </div>
              </div>
            )}

            {/* 2. Obsidian Sync */}
            {activeSection === 'obsidian' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-ink">Obsidian Vault 连接与同步</h3>
                    <p className="mt-0.5 text-xs text-ink-3">
                      直连本地仓库，按具体学科自动分层落盘并维护 MOC 索引
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isRefreshingObsidian}
                      onClick={() => void handleRefreshDetection()}
                      title="刷新本地 Obsidian CLI 状态"
                      className="inline-flex items-center gap-1 rounded border border-line bg-panel px-2.5 py-1 text-[11.5px] font-medium text-ink-2 transition hover:bg-paper hover:text-ink disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${isRefreshingObsidian ? 'animate-spin' : ''}`}
                      />
                      <span>刷新</span>
                    </button>
                    <button
                      type="button"
                      disabled={isConnectingObsidian}
                      onClick={() => void handleAutoDetectConnect()}
                      className="inline-flex items-center gap-1.5 rounded bg-solid px-2.5 py-1 text-[11.5px] font-medium text-solid-fg transition hover:bg-solid-hover disabled:cursor-wait disabled:opacity-60"
                    >
                      {isConnectingObsidian && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>自动检测仓库</span>
                    </button>
                  </div>
                </div>

                {/* Detected Vaults */}
                {detectedVaults.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px] text-ink-2">
                      <span>已通过 Obsidian CLI 发现仓库（点击快速选用）：</span>
                      <span className="font-mono text-[10.5px] text-ok">CLI 可用</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {detectedVaults.map((v) => {
                        const selected = vaultPath.trim() === v.path;
                        return (
                          <button
                            key={v.path}
                            type="button"
                            onClick={() => {
                              setVaultPath(v.path);
                              setVaultName(v.name);
                            }}
                            className={`inline-flex max-w-full items-center gap-1.5 rounded border px-2.5 py-1 text-xs transition ${
                              selected
                                ? 'border-accent bg-selected font-medium text-accent'
                                : 'border-line bg-paper text-ink-2 hover:border-line-strong hover:text-ink'
                            }`}
                          >
                            <span className="font-medium">{v.name}</span>
                            <span className="opacity-45">·</span>
                            <span className="truncate font-mono text-[10.5px] opacity-80">
                              {v.path}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-ink-2">
                    Obsidian 本地仓库路径（OBSIDIAN_VAULT_PATH）
                  </label>
                  <input
                    type="text"
                    value={vaultPath}
                    onChange={(e) => {
                      setVaultPath(e.target.value);
                      const matched = detectedVaults.find((v) => v.path === e.target.value.trim());
                      setVaultName(matched ? matched.name : '');
                    }}
                    placeholder="例如：/Users/yourname/Documents/ObsidianVault"
                    className="w-full rounded-md border border-line bg-panel px-3 py-2 font-mono text-xs text-ink placeholder:font-sans placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                  />

                  <div className="mt-2">
                    {!vaultPath.trim() ? (
                      <p className="text-[11px] text-ink-3">
                        点击右上角自动检测，或手动填入本地 Obsidian Vault 绝对路径。
                      </p>
                    ) : !pathUnchanged ? (
                      <p className="inline-flex items-center gap-1.5 text-[11.5px] text-warn">
                        <Info className="h-3.5 w-3.5" />
                        点击右下角「保存配置」后立即验证目录与 .obsidian 状态
                      </p>
                    ) : config?.vault_exists && config?.is_obsidian_vault ? (
                      <p className="inline-flex items-center gap-1.5 text-[11.5px] text-ok">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        已连接有效 Obsidian Vault（已检测到 .obsidian 目录）
                      </p>
                    ) : config?.vault_exists ? (
                      <p className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-2">
                        <Info className="h-3.5 w-3.5" />
                        目录存在（未检测到 .obsidian 文件夹，仍可正常直写笔记）
                      </p>
                    ) : (
                      <p className="inline-flex items-center gap-1.5 text-[11.5px] text-bad">
                        <AlertCircle className="h-3.5 w-3.5" />
                        目录不存在，请确认绝对路径是否正确
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-ink-2">
                      笔记根目录（OBSIDIAN_SUBDIR）
                    </label>
                    <input
                      type="text"
                      value={subdir}
                      onChange={(e) => setSubdir(e.target.value)}
                      placeholder="AI复习笔记"
                      className="w-full rounded-md border border-line bg-panel px-3 py-2 text-xs text-ink transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-ink-2">
                      笔记存储模式
                    </label>
                    <select
                      value={storageMode}
                      onChange={(e) => setStorageMode(e.target.value as StorageMode)}
                      className="w-full rounded-md border border-line bg-panel px-3 py-2 text-xs text-ink transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                    >
                      <option value="obsidian_direct">直连 Obsidian 仓库（推荐）</option>
                      <option value="local_workspace">本地工作区 notes/ 目录</option>
                    </select>
                  </div>
                </div>

                <label className="flex w-full cursor-pointer items-center justify-between rounded-md border border-line bg-paper px-3.5 py-2.5">
                  <div>
                    <div className="text-xs font-medium text-ink">
                      保存时自动刷新学科 MOC 与学习总览 Dashboard
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-3">
                      新增或更新笔记后同步更新目录索引，无需手动执行同步命令
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoSync}
                    onChange={(e) => setAutoSync(e.target.checked)}
                    className="h-4 w-4 shrink-0 rounded border-line-strong accent-accent focus:ring-accent"
                  />
                </label>

                <div className="space-y-2 rounded-md border border-line bg-paper p-3.5 text-xs leading-relaxed text-ink-2">
                  <div className="flex items-start gap-2">
                    <FolderTree className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-3" />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-ink">自适应学科分层落盘路径</div>
                      <div className="mt-1 space-y-0.5 font-mono text-[11px] text-ink-2">
                        <div className="break-all">
                          单章/课件：&lt;Vault&gt;/{subdir.trim() || 'AI复习笔记'}/&lt;具体学科&gt;/&lt;标题&gt;.md
                        </div>
                        <div className="break-all text-ink-3">
                          整本教材：&lt;Vault&gt;/{subdir.trim() || 'AI复习笔记'}/&lt;具体学科&gt;/&lt;教材&gt;/
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-start gap-2 border-t border-line pt-2 text-[11.5px] text-ink-2">
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />
                    <span>
                      自动无损保留你在 Obsidian 中手写的{' '}
                      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px] text-ink">
                        mastery
                      </code>{' '}
                      掌握度与{' '}
                      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px] text-ink">
                        ## 个人批注与错题补充
                      </code>{' '}
                      区域。
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* 3. Local CLIs & Models */}
            {activeSection === 'cli' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-ink">本地终端 CLI 与默认模型</h3>
                    <p className="mt-0.5 text-xs text-ink-3">
                      已就绪 {readyCliCount} 个本地引擎，可在此为每个引擎指定默认模型
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isRefreshingClis}
                    onClick={() => void onRefreshClis()}
                    className="inline-flex items-center gap-1.5 rounded border border-line bg-panel px-2.5 py-1 text-[11.5px] font-medium text-ink-2 transition hover:bg-paper hover:text-ink disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${isRefreshingClis ? 'animate-spin' : ''}`}
                    />
                    <span>{isRefreshingClis ? '检测中…' : '重新检测'}</span>
                  </button>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-ink-2">
                    默认启动 CLI 引擎（对话栏顶栏也可随时切换）
                  </label>
                  <select
                    value={defaultCliAgent}
                    onChange={(e) => setDefaultCliAgent(e.target.value)}
                    className="w-full rounded-md border border-line bg-panel px-3 py-2 text-xs text-ink transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                  >
                    <option value="auto">自动选择（优先已安装的本地 CLI）</option>
                    {clis.map((driver) => (
                      <option key={driver.id} value={driver.id}>
                        {driver.name}
                        {driver.id !== 'manual' && !driver.installed ? '（未安装）' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {clis.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-md border border-line bg-paper px-4 py-6 text-xs text-ink-3">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在扫描本机已安装的终端 CLI…</span>
                  </div>
                ) : (
                  <div className="divide-y divide-line overflow-hidden rounded-md border border-line bg-paper">
                    {clis.map((driver) => {
                      const modelInfo = resolveDriverModel(driver, cliModels, config);
                      const canPickModel = Boolean(
                        driver.installed &&
                          driver.id !== 'manual' &&
                          modelInfo.supportsModelSelect &&
                          modelInfo.availableModels.length > 0
                      );
                      return (
                        <div key={driver.id} className="space-y-2 px-3.5 py-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-semibold text-ink">
                                  {driver.name}
                                </span>
                                {driver.command &&
                                  driver.id !== 'manual' &&
                                  driver.id !== 'llm_api' && (
                                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
                                      {driver.command}
                                    </code>
                                  )}
                                {driver.version_hint && (
                                  <span className="font-mono text-[10px] text-ink-3">
                                    {driver.version_hint}
                                  </span>
                                )}
                                {driver.supports_resume && driver.installed && (
                                  <span className="text-[10.5px] text-ink-3">· 多轮续接</span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-ink-2">
                                {driver.description}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 text-[11px] font-medium ${
                                driver.installed ? 'text-ok' : 'text-ink-3'
                              }`}
                            >
                              {driver.installed ? '已就绪' : '未安装'}
                            </span>
                          </div>

                          {canPickModel && (
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-2">
                              <span className="text-[11px] text-ink-3">模型选择（即时保存）</span>
                              <select
                                aria-label={`${driver.name} 模型`}
                                value={modelInfo.isOverride ? modelInfo.overrideId : ''}
                                onChange={(e) => void onSelectCliModel(driver.id, e.target.value)}
                                className="max-w-[260px] rounded border border-line bg-panel px-2 py-1 text-[11.5px] text-ink transition focus:border-accent focus:outline-none"
                              >
                                <option value="">
                                  跟随本机默认
                                  {modelInfo.defaultFullLabel
                                    ? `（${modelInfo.defaultFullLabel}）`
                                    : ''}
                                </option>
                                {modelInfo.availableModels.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 4. Parsing & OCR */}
            {activeSection === 'parsing' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-ink">PDF / PPT 解析与离线 OCR</h3>
                  <p className="mt-0.5 text-xs text-ink-3">
                    导入课件或教材时的默认提取与渲染策略
                  </p>
                </div>

                {/* OCR Mode Cards */}
                <div className="space-y-2">
                  <div className="text-xs font-medium text-ink">默认 OCR 识别模式</div>
                  <div className="space-y-2">
                    {([
                      {
                        value: 'auto',
                        title: '自动 OCR（推荐）',
                        desc: '原生文本页直接提取，仅对扫描页或低字数公式页触发离线 OCR，速度与精度均衡',
                      },
                      {
                        value: 'always',
                        title: '强制全书 OCR',
                        desc: '每一页都执行离线 OCR，适合老旧扫描版教材或文字层乱码的 PDF',
                      },
                      {
                        value: 'off',
                        title: '关闭 OCR',
                        desc: '仅提取原生文本层与 PPTX 讲者备注，导入速度最快',
                      },
                    ] as const).map((opt) => {
                      const active = defaultOcr === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setDefaultOcr(opt.value)}
                          className={`flex w-full items-start gap-3 rounded-md border p-3 text-left transition ${
                            active
                              ? 'border-accent bg-selected'
                              : 'border-line bg-paper hover:border-line-strong'
                          }`}
                        >
                          <span
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              active
                                ? 'border-accent bg-accent text-panel'
                                : 'border-line-strong bg-panel'
                            }`}
                          >
                            {active && <Check className="h-2.5 w-2.5" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-ink">{opt.title}</div>
                            <div className="mt-0.5 text-[11px] leading-relaxed text-ink-2">
                              {opt.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Render DPI */}
                <div className="space-y-2 border-t border-line pt-4">
                  <div>
                    <div className="text-xs font-medium text-ink">原页渲染清晰度（DPI）</div>
                    <div className="mt-0.5 text-[11px] text-ink-3">
                      影响原页截图清晰度与公式核对准确率；数值越高占用磁盘越大
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {([
                      { dpi: 120, label: '120 DPI', hint: '轻量快速' },
                      { dpi: 160, label: '160 DPI', hint: '均衡推荐' },
                      { dpi: 220, label: '220 DPI', hint: '超清公式' },
                    ] as const).map((opt) => {
                      const active = renderDpi === opt.dpi;
                      return (
                        <button
                          key={opt.dpi}
                          type="button"
                          onClick={() => setRenderDpi(opt.dpi)}
                          className={`rounded-md border px-3 py-2.5 text-left transition ${
                            active
                              ? 'border-accent bg-selected'
                              : 'border-line bg-paper hover:border-line-strong'
                          }`}
                        >
                          <div className="font-mono text-xs font-semibold text-ink">
                            {opt.label}
                          </div>
                          <div className="mt-0.5 text-[11px] text-ink-3">{opt.hint}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* 5. Optional Cloud / Ollama API */}
            {activeSection === 'api' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-ink">
                      云端 / Ollama 流式 API（可选）
                    </h3>
                    <p className="mt-0.5 text-xs text-ink-3">
                      兼容 OpenAI Chat Completions 协议的接口
                    </p>
                  </div>
                  <span
                    className={`text-[11.5px] font-medium ${
                      config?.llm_configured ? 'text-ok' : 'text-ink-3'
                    }`}
                  >
                    {config?.llm_configured ? '已配置' : '未配置（直用本地 CLI）'}
                  </span>
                </div>

                <div className="border-l-2 border-line-strong py-0.5 pl-3 text-xs leading-relaxed text-ink-2">
                  <strong className="font-semibold text-ink">API Key 完全可选：</strong>
                  可直接选择本机已安装的 Claude Code / Codex / Antigravity CLI 运行，无需额外 API
                  Key。仅在需要切换云端 OpenAI / DeepSeek 或本地 Ollama 时填写。
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-3">
                  <span>快速填充：</span>
                  {API_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setLlmBaseUrl(preset.baseUrl);
                        setLlmModel(preset.model);
                      }}
                      className="rounded border border-line bg-paper px-2 py-0.5 text-ink-2 transition hover:border-line-strong hover:text-ink"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-ink-2">
                      Base URL
                    </label>
                    <input
                      type="text"
                      value={llmBaseUrl}
                      onChange={(e) => setLlmBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                      className="w-full rounded-md border border-line bg-panel px-3 py-2 font-mono text-xs text-ink placeholder:font-sans placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-ink-2">
                      Model 名称
                    </label>
                    <input
                      type="text"
                      value={llmModel}
                      onChange={(e) => setLlmModel(e.target.value)}
                      placeholder="gpt-4o / deepseek-chat / qwen2.5"
                      className="w-full rounded-md border border-line bg-panel px-3 py-2 font-mono text-xs text-ink placeholder:font-sans placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="text-xs font-medium text-ink-2">API Key</label>
                    {config?.llm_has_key && !clearApiKey && (
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="font-mono text-ink-2">
                          已保存：{config.llm_api_key_masked}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setClearApiKey(true);
                            setLlmApiKey('');
                          }}
                          className="inline-flex items-center gap-0.5 text-bad hover:underline"
                        >
                          <Trash2 className="h-3 w-3" />
                          清除
                        </button>
                      </div>
                    )}
                    {clearApiKey && (
                      <span className="text-[11px] font-medium text-bad">
                        将在保存后清除已存密钥
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showApiKey ? 'text' : 'password'}
                      value={llmApiKey}
                      onChange={(e) => {
                        setLlmApiKey(e.target.value);
                        if (e.target.value) setClearApiKey(false);
                      }}
                      placeholder={
                        config?.llm_has_key
                          ? '留空则保留当前已保存的 API Key'
                          : 'sk-...（本地 Ollama 可留空）'
                      }
                      className="w-full rounded-md border border-line bg-panel py-2 pr-9 pl-3 font-mono text-xs text-ink placeholder:font-sans placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      aria-label={showApiKey ? '隐藏密钥' : '显示密钥'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-3 transition hover:text-ink"
                    >
                      {showApiKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 6. Keyboard Shortcuts */}
            {activeSection === 'shortcuts' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-ink">全局快捷键</h3>
                  <p className="mt-0.5 text-xs text-ink-3">
                    在工作台任意位置均可触发（macOS 使用 ⌘，Windows/Linux 使用 Ctrl）
                  </p>
                </div>

                <div className="divide-y divide-line overflow-hidden rounded-md border border-line bg-paper">
                  {SHORTCUTS_LIST.map((item) => (
                    <div
                      key={item.label}
                      className="flex items-center justify-between gap-4 px-3.5 py-2.5"
                    >
                      <span className="text-xs text-ink-2">{item.label}</span>
                      <span className="flex shrink-0 items-center gap-1">
                        {item.keys.map((k) => (
                          <kbd
                            key={k}
                            className="rounded border border-line-strong bg-panel px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink"
                          >
                            {k}
                          </kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Modal Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-paper/50 px-5 py-3">
          <div className="min-w-0 truncate text-[11.5px]">
            {savedFeedback ? (
              <span className="inline-flex items-center gap-1.5 text-ok">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>配置已保存</span>
              </span>
            ) : hasUnsavedConfig ? (
              <span className="inline-flex items-center gap-1.5 text-warn">
                <span className="h-1.5 w-1.5 rounded-full bg-warn" />
                <span>有未保存的配置更改</span>
              </span>
            ) : (
              <span className="text-ink-3">
                所有服务端配置均已同步
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-line bg-panel px-3.5 py-1.5 text-xs font-medium text-ink-2 transition hover:bg-muted hover:text-ink"
            >
              {hasUnsavedConfig ? '取消' : '关闭'}
            </button>
            <button
              type="submit"
              disabled={isSaving || !hasUnsavedConfig}
              className="inline-flex items-center gap-1.5 rounded-md bg-solid px-4 py-1.5 text-xs font-medium text-solid-fg transition hover:bg-solid-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>保存配置</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
