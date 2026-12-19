import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  FolderTree,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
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

interface SettingsModalProps {
  open: boolean;
  config: PublicConfig | null;
  obsidianStatus: ObsidianStatus | null;
  clis: CliDriverInfo[];
  cliModels: Record<string, string>;
  isConnectingObsidian: boolean;
  onClose: () => void;
  onSave: (payload: ConfigUpdatePayload) => Promise<PublicConfig>;
  onConnectObsidian: (payload: ObsidianConnectPayload) => Promise<void>;
  onRefreshObsidianStatus: () => Promise<void>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  config,
  obsidianStatus,
  clis,
  cliModels,
  isConnectingObsidian,
  onClose,
  onSave,
  onConnectObsidian,
  onRefreshObsidianStatus,
}) => {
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
  const [clearApiKey, setClearApiKey] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    setError(null);
  }, [open, config, obsidianStatus?.configured_vault_name]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const pathUnchanged = vaultPath.trim() === (config?.obsidian_vault_path ?? '').trim();
  const detectedVaults = obsidianStatus?.vaults ?? [];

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
    setIsRefreshing(true);
    try {
      await onRefreshObsidianStatus();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存配置失败');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-xl dark:border-slate-800 dark:bg-[#131C2E]"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-[#E5EAF0] px-5 py-4 dark:border-slate-800">
          <div>
            <h2
              id="settings-modal-title"
              className="text-base font-semibold text-[#0F172A] dark:text-slate-100"
            >
              工作台、Obsidian 与 CLI 配置
            </h2>
            <p className="mt-0.5 text-xs text-[#64748B] dark:text-slate-400">
              配置持久化保存在本地 <code className="font-mono">.study-config.json</code>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="rounded-lg p-1.5 text-[#94A3B8] transition hover:bg-slate-100 hover:text-[#475569] dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50/80 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Section 1: Obsidian Vault + Official CLI Auto-Detection */}
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                <FolderOpen className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                <span>Obsidian Vault 连接与同步</span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isRefreshing}
                  onClick={() => void handleRefreshDetection()}
                  title="刷新本地 Obsidian CLI 状态"
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] font-medium text-[#475569] transition hover:bg-[#F8FAFC] hover:text-[#0F172A] disabled:opacity-50 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-300"
                >
                  <RefreshCw className={`h-3 w-3 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>
                <button
                  type="button"
                  disabled={isConnectingObsidian}
                  onClick={() => void handleAutoDetectConnect()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0284C7] px-2.5 py-1 text-[11.5px] font-semibold text-white shadow-sm transition hover:bg-[#0369A1] disabled:cursor-wait disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  {isConnectingObsidian ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  <span>通过 Obsidian CLI 自动检测仓库</span>
                </button>
              </div>
            </div>

            {/* Detected Vault Pills */}
            {detectedVaults.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#64748B] dark:text-slate-400">
                  <span>已通过 Obsidian CLI 发现以下仓库（点击快速选用）：</span>
                  <span className="rounded bg-[#F0F9FF] px-1.5 py-0.5 text-[10px] font-medium text-[#0369A1] dark:bg-sky-950/60 dark:text-sky-300">
                    CLI 可用
                  </span>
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
                        className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                          selected
                            ? 'border-[#0284C7] bg-[#F0F9FF] font-medium text-[#0369A1] dark:border-sky-500 dark:bg-sky-950/50 dark:text-sky-300'
                            : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#BAE6FD] hover:bg-white dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-300'
                        }`}
                      >
                        <span className="font-semibold">{v.name}</span>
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
              <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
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
                className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
              />

              {/* Live Vault Validation Status */}
              <div className="mt-2">
                {!vaultPath.trim() ? (
                  <p className="text-[11px] text-[#94A3B8] dark:text-slate-500">
                    点击上方按钮自动检测，或填写本地 Obsidian Vault 的绝对路径。
                  </p>
                ) : !pathUnchanged ? (
                  <p className="inline-flex items-center gap-1 text-[11px] text-[#64748B] dark:text-slate-400">
                    <Info className="h-3.5 w-3.5" />
                    点击下方“保存配置”后立即验证目录与 <code className="font-mono">.obsidian</code>{' '}
                    状态
                  </p>
                ) : config?.vault_exists && config?.is_obsidian_vault ? (
                  <p className="inline-flex items-center gap-1.5 rounded-lg border border-[#BAE6FD]/80 bg-[#F0F9FF] px-2.5 py-1 text-[11.5px] font-medium text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-300">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                    已连接有效 Obsidian Vault（已检测到 .obsidian 目录）
                  </p>
                ) : config?.vault_exists ? (
                  <p className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11.5px] font-medium text-[#475569] dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
                    <Info className="h-3.5 w-3.5 text-[#64748B] dark:text-slate-400" />
                    目录存在（未检测到 .obsidian 文件夹，仍可正常直写与同步笔记）
                  </p>
                ) : (
                  <p className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200/80 bg-rose-50/70 px-2.5 py-1 text-[11.5px] font-medium text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300">
                    <AlertCircle className="h-3.5 w-3.5" />
                    目录不存在，请确认绝对路径是否正确
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
                  笔记子目录（OBSIDIAN_SUBDIR）
                </label>
                <input
                  type="text"
                  value={subdir}
                  onChange={(e) => setSubdir(e.target.value)}
                  placeholder="AI复习笔记"
                  className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
                  笔记存储模式
                </label>
                <select
                  value={storageMode}
                  onChange={(e) => setStorageMode(e.target.value as StorageMode)}
                  className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
                >
                  <option value="obsidian_direct">直连 Obsidian 仓库（推荐）</option>
                  <option value="local_workspace">本地工作区 notes/ 目录</option>
                </select>
              </div>
            </div>

            <label className="flex w-full cursor-pointer items-center justify-between rounded-xl border border-[#E5EAF0] bg-[#F8FAFC] px-3 py-2 dark:border-slate-800 dark:bg-[#0F172A]">
              <span className="text-xs font-medium text-[#334155] dark:text-slate-300">
                保存笔记时自动刷新 Obsidian 学科 MOC 与总览 Dashboard
              </span>
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => setAutoSync(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-[#0284C7] focus:ring-[#0284C7]"
              />
            </label>

            {/* Calm Obsidian Hierarchy & Safe Preservation Preview */}
            <div className="space-y-2 rounded-xl border border-[#BAE6FD]/80 bg-[#F0F9FF] p-3 text-xs leading-relaxed text-[#1E3A5F] dark:border-sky-800/50 dark:bg-sky-950/35 dark:text-sky-100">
              <div className="flex items-start gap-2">
                <FolderTree className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0284C7] dark:text-sky-400" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[#0F172A] dark:text-white">
                    自适应学科分层目录预览
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono text-[11px] text-[#334155] dark:text-slate-200">
                    <div className="break-all">
                      单章 PPT / 讲义：&lt;Vault&gt;/{subdir.trim() || 'AI复习笔记'}/&lt;具体学科&gt;/&lt;标题&gt;.md
                    </div>
                    <div className="break-all text-[10.5px] text-[#64748B] dark:text-slate-400">
                      整本教材：&lt;Vault&gt;/{subdir.trim() || 'AI复习笔记'}/&lt;具体学科&gt;/&lt;教材&gt;/
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2 border-t border-[#BAE6FD]/60 pt-2 text-[11.5px] text-[#334155] dark:border-sky-800/40 dark:text-sky-100/90">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0284C7] dark:text-sky-400" />
                <span>
                  <strong className="font-semibold text-[#0F172A] dark:text-white">
                    无损批注保护：
                  </strong>
                  自动保留你在 Obsidian 中修改的{' '}
                  <code className="rounded bg-white/80 px-1 py-0.5 font-mono text-[10.5px] text-[#0369A1] dark:bg-sky-950/60 dark:text-sky-300">
                    mastery
                  </code>{' '}
                  与{' '}
                  <code className="rounded bg-white/80 px-1 py-0.5 font-mono text-[10.5px] text-[#0369A1] dark:bg-sky-950/60 dark:text-sky-300">
                    ## 个人批注与错题补充
                  </code>{' '}
                  区块内容。
                </span>
              </div>
            </div>
          </div>

          {/* Section 2: Detected Local Terminal CLIs + Default CLI Selector */}
          <div className="space-y-3 border-t border-[#E5EAF0] pt-5 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                <Terminal className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                <span>本地终端 CLI 引擎</span>
              </div>
              <span className="rounded-full bg-[#F0F9FF] px-2.5 py-0.5 text-[10.5px] font-medium text-[#0369A1] dark:bg-sky-950/50 dark:text-sky-300">
                已就绪 {clis.filter((c) => c.installed && c.id !== 'manual').length} 个引擎
              </span>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
                默认 CLI 引擎（可在对话栏随时切换）
              </label>
              <select
                value={defaultCliAgent}
                onChange={(e) => setDefaultCliAgent(e.target.value)}
                className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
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

            {/* Detected CLIs Status List */}
            {clis.length > 0 && (
              <div className="divide-y divide-[#EDF1F5] overflow-hidden rounded-xl border border-[#E5EAF0] bg-[#FAFBFD] dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0D1525]">
                {clis.map((driver) => {
                  const modelInfo = resolveDriverModel(driver, cliModels, config);
                  const showModelBadge = Boolean(
                    driver.id !== 'manual' &&
                      driver.installed &&
                      modelInfo.pillLabel
                  );
                  return (
                    <div
                      key={driver.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-[#0F172A] dark:text-slate-100">
                            {driver.name}
                          </span>
                          {showModelBadge && (
                            <span
                              title={
                                modelInfo.isOverride
                                  ? `已指定模型：${modelInfo.effectiveModelId}`
                                  : `本机默认模型：${modelInfo.defaultFullLabel}`
                              }
                              className="inline-flex max-w-[200px] items-center truncate rounded-md border border-[#BAE6FD]/80 bg-[#F0F9FF] px-1.5 py-0.5 text-[10px] font-medium text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-300"
                            >
                              {modelInfo.pillLabel}
                            </span>
                          )}
                          {driver.command && driver.id !== 'manual' && driver.id !== 'llm_api' && (
                            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-[#475569] dark:bg-slate-800 dark:text-slate-300">
                              {driver.command}
                            </code>
                          )}
                          {driver.version_hint && (
                            <span className="font-mono text-[10px] text-[#94A3B8] dark:text-slate-500">
                              {driver.version_hint}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[#64748B] dark:text-slate-400">
                          {driver.description}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {driver.supports_resume && driver.installed && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-[#64748B] dark:bg-slate-800 dark:text-slate-400">
                            多轮续接
                          </span>
                        )}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            driver.installed
                              ? 'border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-300'
                              : 'bg-slate-100 text-[#94A3B8] dark:bg-slate-800 dark:text-slate-500'
                          }`}
                        >
                          {driver.installed ? '已就绪' : '未安装'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section 3: PDF/PPT & OCR Defaults */}
          <div className="space-y-3 border-t border-[#E5EAF0] pt-5 dark:border-slate-800">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
              PDF / PPT 解析与离线 OCR 默认设置
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
                  默认 OCR 模式
                </label>
                <select
                  value={defaultOcr}
                  onChange={(e) => setDefaultOcr(e.target.value as OcrMode)}
                  className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
                >
                  <option value="auto">自动 OCR（推荐，仅扫描页触发）</option>
                  <option value="always">强制 OCR（全书每页识别）</option>
                  <option value="off">关闭 OCR（仅提取文本层）</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
                  原页渲染清晰度 (DPI)
                </label>
                <select
                  value={renderDpi}
                  onChange={(e) => setRenderDpi(Number(e.target.value))}
                  className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
                >
                  <option value={120}>120 DPI（轻量快速）</option>
                  <option value={160}>160 DPI（推荐均衡）</option>
                  <option value={220}>220 DPI（超清公式核对）</option>
                </select>
              </div>
            </div>
          </div>

          {/* Section 4: Optional OpenAI-Compatible LLM */}
          <div className="space-y-3.5 border-t border-[#E5EAF0] pt-5 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                <KeyRound className="h-3.5 w-3.5 text-[#0284C7] dark:text-sky-400" />
                <span>云端 / Ollama 流式 API（可选）</span>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${
                  config?.llm_configured
                    ? 'border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0369A1] dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-300'
                    : 'bg-slate-100 text-[#64748B] dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {config?.llm_configured ? '已配置云端 API' : '未配置（直用本地 CLI）'}
              </span>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-[#BAE6FD]/80 bg-[#F0F9FF] p-3 text-xs leading-relaxed text-[#1E3A5F] dark:border-sky-800/50 dark:bg-sky-950/35 dark:text-sky-100">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />
              <div>
                <strong className="font-semibold text-[#0F172A] dark:text-white">
                  API Key 完全可选：
                </strong>
                可直接选择本机已安装的 Claude Code / Codex / Antigravity CLI 运行，无需额外 API
                Key。若需使用云端 OpenAI / DeepSeek 或本地 Ollama 接口，可在此补充配置。
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
                  Base URL
                </label>
                <input
                  type="text"
                  value={llmBaseUrl}
                  onChange={(e) => setLlmBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300">
                  Model 名称
                </label>
                <input
                  type="text"
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                  placeholder="gpt-4o / deepseek-chat / qwen2.5"
                  className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
                />
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-medium text-[#334155] dark:text-slate-300">
                  API Key
                </label>
                {config?.llm_has_key && !clearApiKey && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="font-mono text-[#64748B] dark:text-slate-400">
                      已保存：{config.llm_api_key_masked}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setClearApiKey(true);
                        setLlmApiKey('');
                      }}
                      className="inline-flex items-center gap-0.5 text-rose-600 hover:underline dark:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                      清除
                    </button>
                  </div>
                )}
                {clearApiKey && (
                  <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                    将在保存后清除已存密钥
                  </span>
                )}
              </div>
              <input
                type="password"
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
                className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
              />
            </div>
          </div>

          {/* Modal Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-[#E5EAF0] pt-4 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-medium text-[#475569] transition hover:bg-[#F8FAFC] hover:text-[#0F172A] dark:border-slate-700 dark:bg-transparent dark:text-slate-300 dark:hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0284C7] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0369A1] disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>保存配置</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
