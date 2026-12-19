import type { ChatMessage, CliDriverInfo, CliModelOption, PublicConfig } from '../types';

export interface ResolvedCliModel {
  /** User's explicit override model ID (empty string means "follow CLI local default"). */
  overrideId: string;
  /** True when user pinned a specific model instead of following CLI default. */
  isOverride: boolean;
  /** Effective model ID sent to backend (empty string lets CLI use its own default). */
  effectiveModelId: string;
  /** Concise model display label suitable for the 48px header pill and badges. */
  pillLabel: string;
  /** Full human-readable label for the detected CLI local default model. */
  defaultFullLabel: string;
  /** Deduplicated list of selectable model options reported by the backend. */
  availableModels: CliModelOption[];
  /** Whether this driver supports choosing/overriding a model in the picker. */
  supportsModelSelect: boolean;
}

export function getMenuCliLabel(driver: Pick<CliDriverInfo, 'id' | 'name'>): string {
  switch (driver.id) {
    case 'claude':
      return 'Claude Code';
    case 'codex':
      return 'Codex';
    case 'agy':
      return 'Antigravity CLI';
    case 'gemini':
      return 'Gemini CLI';
    case 'llm_api':
      return '云端 API';
    case 'manual':
      return '手动复制';
    default:
      return driver.name;
  }
}

export function getPillCliLabelById(cliId?: string | null, fallbackName?: string | null): string {
  switch (cliId) {
    case 'claude':
      return 'Claude Code';
    case 'codex':
      return 'Codex';
    case 'agy':
      return 'Antigravity';
    case 'gemini':
      return 'Gemini';
    case 'llm_api':
      return '云端 API';
    case 'manual':
      return '手动复制';
    default:
      return fallbackName?.trim() || cliId || 'AI';
  }
}

export function getPillCliLabel(driver: Pick<CliDriverInfo, 'id' | 'name'>): string {
  return getPillCliLabelById(driver.id, driver.name);
}

export function formatCliWithModel(cliLabel?: string | null, modelLabel?: string | null): string {
  const cli = (cliLabel || '').trim();
  const model = (modelLabel || '').trim();
  if (cli && model) return `${cli} · ${model}`;
  return cli || model;
}

export function lookupModelOptionLabel(
  driver: CliDriverInfo | null | undefined,
  modelId?: string | null
): string {
  const id = (modelId || '').trim();
  if (!id) return '';
  const options = driver?.available_models ?? [];
  const matched = options.find((opt) => opt.id === id);
  if (matched?.label?.trim()) return matched.label.trim();
  if (driver?.selected_model === id && driver.selected_model_label?.trim()) {
    return driver.selected_model_label.trim();
  }
  if (driver?.default_model === id && driver.default_model_label?.trim()) {
    return driver.default_model_label.trim();
  }
  return id;
}

function compactDefaultPillLabel(rawLabel: string, hasExplicitDefaultId: boolean): string {
  const trimmed = rawLabel.trim();
  if (!trimmed) return '账号默认';
  if (!hasExplicitDefaultId) {
    if (trimmed.includes('账号')) return '账号默认';
    if (trimmed === '默认模型' || trimmed === '本机默认') return '本机默认';
  }
  return trimmed;
}

function dedupeModelOptions(options?: CliModelOption[]): CliModelOption[] {
  if (!options || options.length === 0) return [];
  const seen = new Set<string>();
  const result: CliModelOption[] = [];
  for (const item of options) {
    const id = (item?.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      label: (item?.label ?? '').trim() || id,
    });
  }
  return result;
}

export function resolveDriverModel(
  driver: CliDriverInfo | null | undefined,
  cliModels: Record<string, string>,
  config?: PublicConfig | null
): ResolvedCliModel {
  if (!driver || driver.id === 'manual') {
    return {
      overrideId: '',
      isOverride: false,
      effectiveModelId: '',
      pillLabel: '',
      defaultFullLabel: '',
      availableModels: [],
      supportsModelSelect: false,
    };
  }

  const availableModels = dedupeModelOptions(driver.available_models);

  if (driver.id === 'llm_api') {
    const cloudModel = (
      config?.llm_model ||
      driver.selected_model ||
      driver.default_model ||
      ''
    ).trim();
    return {
      overrideId: '',
      isOverride: false,
      effectiveModelId: cloudModel,
      pillLabel: cloudModel,
      defaultFullLabel: cloudModel || '未指定模型',
      availableModels,
      supportsModelSelect: Boolean(driver.supports_model_select),
    };
  }

  const hasMapEntry = Object.prototype.hasOwnProperty.call(cliModels, driver.id);
  const mapOverride = (cliModels[driver.id] ?? '').trim();
  const defaultId = (driver.default_model ?? '').trim();
  const backendSelectedId = (driver.selected_model ?? '').trim();

  // If the cliModels map explicitly tracks this CLI, trust it; otherwise infer override if backend reported one.
  const overrideId = hasMapEntry
    ? mapOverride
    : backendSelectedId && backendSelectedId !== defaultId
    ? backendSelectedId
    : '';
  const isOverride = Boolean(overrideId);

  const defaultMatched = defaultId
    ? availableModels.find((m) => m.id === defaultId)
    : undefined;
  const defaultFullLabel =
    (driver.default_model_label ?? '').trim() ||
    defaultMatched?.label ||
    defaultId ||
    '账号默认';

  const supportsModelSelect =
    typeof driver.supports_model_select === 'boolean'
      ? driver.supports_model_select
      : ['claude', 'codex', 'agy', 'gemini'].includes(driver.id);

  if (isOverride) {
    const overrideLabel = lookupModelOptionLabel(driver, overrideId);
    return {
      overrideId,
      isOverride: true,
      effectiveModelId: overrideId,
      pillLabel: overrideLabel,
      defaultFullLabel,
      availableModels,
      supportsModelSelect,
    };
  }

  return {
    overrideId: '',
    isOverride: false,
    effectiveModelId: '',
    pillLabel: compactDefaultPillLabel(defaultFullLabel, Boolean(defaultId)),
    defaultFullLabel,
    availableModels,
    supportsModelSelect,
  };
}

export function formatMessageModelCaption(
  msg: ChatMessage,
  clis: CliDriverInfo[]
): string | null {
  if (msg.role !== 'assistant' || msg.cli_agent === 'manual') return null;

  const driver = msg.cli_agent ? clis.find((c) => c.id === msg.cli_agent) : undefined;
  const cliName = msg.cli_agent
    ? getPillCliLabelById(msg.cli_agent, msg.cli_label || driver?.name || msg.cli_agent)
    : (msg.cli_label || '').trim();

  const rawModelLabel = (msg.cli_model_label || msg.model_label || '').trim();
  const rawModelId = (msg.cli_model || msg.model || '').trim();

  let modelLabel = rawModelLabel;
  if (!modelLabel && rawModelId) {
    modelLabel = lookupModelOptionLabel(driver, rawModelId);
  }

  const combined = formatCliWithModel(cliName, modelLabel);
  return combined || null;
}
