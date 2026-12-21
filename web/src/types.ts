export type OcrMode = 'auto' | 'always' | 'off';

export type ChatMode = 'auto' | 'llm' | 'terminal';

export type TemplateProfile = 'stem_math' | 'cs_engineering' | 'concept_memory';

export type SourceKind = 'textbook' | 'slides' | 'single_chapter';

export type UploadSourceKind = 'auto' | SourceKind;

export type StorageMode = 'obsidian_direct' | 'local_workspace';

export type ImportMode = 'symlink' | 'upload';

export interface LocalPickFilesResult {
  supported: boolean;
  cancelled: boolean;
  paths: string[];
  detail?: string;
}

export interface LinkBooksBatchPayload {
  paths: string[];
  subject?: string;
  course?: string;
  source_kind?: UploadSourceKind;
  template_profile?: TemplateProfile | '';
  ocr_mode?: OcrMode;
  render_pages?: boolean;
  chunk_pages?: number;
  auto_generate?: boolean;
  cli_agent?: string;
  smart_merge?: boolean;
}

export interface TaxonomyTemplateOption {
  id: TemplateProfile;
  label: string;
  desc: string;
}

export interface TaxonomyConfig {
  vault_subjects?: string[];
  subjects: string[];
  templates: TaxonomyTemplateOption[];
}

export interface BookTaxonomyUpdatePayload {
  title?: string;
  subject?: string;
  course?: string;
  template_profile?: TemplateProfile;
}

export interface MergeBooksPayload {
  target_slug: string;
  source_slugs: string[];
  merged_title?: string;
}

export interface MergeBooksResult {
  book: BookSummary;
  subjects: SubjectDirectory[];
}

export interface SplitSupplementResult {
  parent_book: BookSummary;
  new_book: BookSummary;
  subjects: SubjectDirectory[];
}

export interface CliModelOption {
  id: string;
  label: string;
}

export interface CliDriverInfo {
  id: string;
  name: string;
  command: string;
  installed: boolean;
  version_hint?: string | null;
  supports_resume: boolean;
  description: string;
  default_model?: string;
  default_model_label?: string;
  selected_model?: string;
  selected_model_label?: string;
  available_models?: CliModelOption[];
  supports_model_select?: boolean;
}

export interface ClisResponse {
  clis: CliDriverInfo[];
  default_cli: string;
  cli_models?: Record<string, string>;
}

export interface ObsidianVaultInfo {
  name: string;
  path: string;
}

export interface ObsidianStatus {
  cli_available: boolean;
  obsidian_running: boolean;
  vaults: ObsidianVaultInfo[];
  active_vault: ObsidianVaultInfo | null;
  configured_vault_path: string;
  configured_vault_name: string;
  configured_subdir: string;
  storage_mode: StorageMode;
  connected: boolean;
  folders: string[];
}

export interface ObsidianConnectPayload {
  vault_path?: string;
  vault_name?: string;
  subdir?: string;
  auto_detect?: boolean;
}

export interface ObsidianConnectResult {
  status: ObsidianStatus;
  config: PublicConfig;
}

export interface ObsidianOpenResult {
  opened: boolean;
  path: string;
  detail: string;
}

export interface PublicConfig {
  obsidian_vault_path: string;
  obsidian_vault_name?: string;
  obsidian_subdir: string;
  storage_mode?: StorageMode;
  default_cli_agent?: string;
  cli_models?: Record<string, string>;
  obsidian_connected?: boolean;
  auto_sync_obsidian: boolean;
  vault_exists: boolean;
  is_obsidian_vault: boolean;
  llm_base_url: string;
  llm_model: string;
  llm_api_key_masked: string;
  llm_has_key: boolean;
  llm_configured: boolean;
  default_ocr_mode: OcrMode;
  render_dpi: number;
}

export interface ConfigUpdatePayload {
  obsidian_vault_path?: string;
  obsidian_vault_name?: string;
  obsidian_subdir?: string;
  storage_mode?: StorageMode;
  default_cli_agent?: string;
  cli_models?: Record<string, string>;
  auto_sync_obsidian?: boolean;
  llm_base_url?: string;
  llm_api_key?: string;
  clear_api_key?: boolean;
  llm_model?: string;
  default_ocr_mode?: OcrMode;
  render_dpi?: number;
}

export interface ChapterNoteStatus {
  chapter_id: string;
  index: number;
  title: string;
  start_page: number;
  end_page: number;
  note_filename: string;
  has_note: boolean;
  note_updated_at: string | null;
  note_char_count: number;
  scanned_pages: number[];
  formula_heavy_pages: number[];
  figures: string[];
  page_images: string[];
  char_count: number;
}

export interface SupplementSource {
  supplement_id: string;
  file_name: string;
  title: string;
  source_kind: SourceKind;
  target_chapter_id: string;
  source_path?: string;
  source_is_symlink?: boolean;
  page_count: number;
  dump_rel?: string;
  json_rel?: string;
  page_images: string[];
  figures: string[];
  ocr_pages: number[];
  formula_heavy_pages: number[];
  char_count: number;
  added_at: string;
}

export type JobKind = 'ingest_new' | 'append_merge' | 'smart_ingest';

export type JobResolution = 'pending' | 'created_new' | 'auto_merged';

export type JobStatus =
  | 'queued'
  | 'parsing'
  | 'generating'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface JobRecord {
  job_id: string;
  kind: JobKind;
  status: JobStatus;
  import_mode?: ImportMode;
  file_name: string;
  subject: string;
  course: string;
  source_kind: string;
  target_slug: string;
  target_chapter_id: string;
  smart_merge?: boolean;
  resolution?: JobResolution;
  matched_title?: string;
  match_reason?: string;
  auto_generate: boolean;
  cli_agent: string;
  progress_current: number;
  progress_total: number;
  stage_label: string;
  book_slug: string;
  supplement_id: string;
  error: string;
  created_at: string;
  updated_at: string;
}

export interface SnapshotMeta {
  snapshot_id: string;
  book_slug: string;
  filename: string;
  reason: string;
  sha256: string;
  char_count: number;
  delta_chars: number;
  created_at: string;
}

export interface ContextPackSummary {
  mode: 'full' | 'precision';
  matched_pages: number[];
  total_pages: number;
  summary_label: string;
}

export interface BookSummary {
  slug: string;
  title: string;
  author: string;
  subject: string;
  course: string;
  source_folder?: string;
  template_profile: TemplateProfile;
  source_kind?: SourceKind;
  obsidian_rel_dir?: string;
  file_name: string;
  source_pdf?: string;
  source_is_symlink?: boolean;
  page_count: number;
  ocr_mode: string;
  ocr_pages_count: number;
  formula_pages_count: number;
  has_toc: boolean;
  has_moc: boolean;
  notes_completed: number;
  chapters_total: number;
  updated_at: string;
  chapters: ChapterNoteStatus[];
  supplements?: SupplementSource[];
}

export interface StandaloneNoteItem {
  filename: string;
  folder?: string;
  rel_path: string;
  updated_at: string;
  size: number;
}

export interface SubjectDirectory {
  name: string;
  template_profile: TemplateProfile;
  rel_dir: string;
  has_moc: boolean;
  moc_filename: string;
  folders?: string[];
  source_folders?: string[];
  books: BookSummary[];
  standalone_notes: StandaloneNoteItem[];
  total_notes: number;
}

export interface PageContent {
  page: number;
  text: string;
  ocr_text: string;
  ocr_engine: string;
  ocr_confidence: number;
  is_scanned: boolean;
  has_formulas: boolean;
  page_image: string | null;
  figures: string[];
}

export interface ChapterMeta {
  chapter_id: string;
  index: number;
  title: string;
  start_page: number;
  end_page: number;
  note_filename: string;
  source: string;
  scanned_pages: number[];
  formula_heavy_pages: number[];
  figures: string[];
  page_images: string[];
  char_count: number;
}

export interface ChapterContent {
  book_slug: string;
  chapter: ChapterMeta;
  pages: PageContent[];
}

export interface NoteDocument {
  book_slug: string;
  filename: string;
  path: string;
  exists: boolean;
  content: string;
  frontmatter: Record<string, unknown>;
  updated_at: string | null;
}

export interface NoteFileMeta {
  filename: string;
  size: number;
  updated_at: string;
  is_moc: boolean;
}

export interface ObsidianSyncResult {
  book_slug: string;
  book_title: string;
  subject: string;
  course: string;
  template_profile: string;
  vault_path: string;
  target_dir: string;
  copied_notes: string[];
  copied_assets: string[];
  preserved_notes: string[];
  subject_moc_path: string;
  dashboard_path: string;
  shelf_index_path: string;
  synced_at: string;
}

export interface CliMetaEvent {
  cli: string;
  label: string;
  model?: string | null;
  model_label?: string | null;
  cli_model?: string | null;
  cli_model_label?: string | null;
  session_id?: string | null;
  resumed: boolean;
  context_pack?: ContextPackSummary | null;
  snapshot_id?: string | null;
}

export interface CliStatusEvent {
  phase: 'starting' | 'thinking' | 'tool' | 'writing' | 'done' | string;
  label: string;
}

export interface CliToolEvent {
  id?: string;
  tool: string;
  summary: string;
  status: 'running' | 'done' | string;
}

export interface CliFileChangedEvent {
  path: string;
  filename: string;
  subject?: string;
  book_slug?: string;
  content: string;
  snapshot_id?: string | null;
}

export interface LiveCliTrace {
  cli: string;
  label: string;
  model?: string | null;
  modelLabel?: string | null;
  sessionId?: string | null;
  resumed: boolean;
  phase: string;
  phaseLabel: string;
  toolEvents: CliToolEvent[];
  fileChangedFilename?: string | null;
  contextPack?: ContextPackSummary | null;
  snapshotId?: string | null;
}

export interface ChatMessage {
  screenshot_count?: number;
  retryImages?: File[];
  id: string;
  role: 'user' | 'assistant';
  content: string;
  error?: string;
  /** Generation was stopped mid-way; content is the partial answer. */
  stopped?: boolean;
  selected_text?: string;
  canvas_markdown?: string | null;
  terminal_prompt?: string | null;
  cli_agent?: string | null;
  cli_label?: string | null;
  cli_model?: string | null;
  cli_model_label?: string | null;
  model?: string | null;
  model_label?: string | null;
  tool_events?: CliToolEvent[];
  note_updated_on_disk?: boolean;
  context_pack?: ContextPackSummary | null;
  snapshot_id?: string | null;
  created_at: string;
}

export interface ExtraContextRef {
  kind?: 'source' | 'note';
  supplement_id?: string;
  book_slug?: string;
  chapter_id?: string;
  subject?: string;
  filename?: string;
  label?: string;
}

import type {
  ParsedLearnPlan,
  PersistedQuestionAnswer,
} from './utils/learnHarness';

export type { ParsedLearnPlan, PersistedQuestionAnswer };

export type ThreadMode = 'chat' | 'teach' | 'practice';

export type TeachPhase = 'probing' | 'teaching';

export interface ProbeSummary {
  goal: string;
  solid_ground: string[];
  gaps: string[];
  starting_point: string;
}

export type ConceptMasteryStatus = 'mastered' | 'fragile' | 'misconception' | 'learning';

export interface ConceptRecord {
  id: string;
  title: string;
  status: ConceptMasteryStatus;
  attempts: number;
  correct_count: number;
  avg_confidence: number | null;
  last_confidence: number | null;
  misconceptions: string[];
  last_thinking: string;
  source_threads: string[];
  updated_at: string;
}

export interface ReviewQueueItem {
  id: string;
  concept: string;
  question_text: string;
  kind: string;
  error_type: string;
  confidence: number | null;
  hints_used: number;
  thinking: string;
  takeaway: string;
  priority: number;
  resolved: boolean;
  thread_id: string;
  created_at: string;
  resolved_at: string | null;
}

export interface SubjectMemoryStats {
  total_concepts: number;
  mastered_count: number;
  fragile_count: number;
  misconception_count: number;
  learning_count: number;
  pending_reviews_count: number;
  high_priority_reviews_count: number;
}

export interface SubjectLearnerMemory {
  subject: string;
  updated_at: string;
  stats: SubjectMemoryStats;
  concepts: ConceptRecord[];
  review_queue: ReviewQueueItem[];
  recent_evidence: Array<{
    id: string;
    concept: string;
    kind: string;
    verdict: string;
    confidence: number | null;
    hints_used: number;
    error_type: string;
    thinking: string;
    thread_id: string;
    recorded_at: string;
  }>;
  latest_probe: (ProbeSummary & { thread_id?: string; updated_at?: string }) | null;
}

export interface SideChatExchange {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  error?: string;
}

export interface ThreadMeta {
  id: string;
  title: string;
  subject: string;
  mode?: ThreadMode;
  teach_phase?: TeachPhase;
  plan_summary?: { done: number; total: number } | null;
  message_count: number;
  last_cli: string;
  last_model_label: string;
  created_at: string;
  updated_at: string;
}

export interface ThreadRecord extends ThreadMeta {
  messages: ChatMessage[];
  cli_sessions?: Record<string, string>;
  learning_plan?: ParsedLearnPlan | null;
  probe_summary?: ProbeSummary | null;
  question_answers?: Record<string, PersistedQuestionAnswer>;
}

export interface FsChangeEvent {
  book_slug: string;
  filename: string;
  subject?: string;
  kind: 'note' | 'book' | string;
  timestamp: string;
}

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}
