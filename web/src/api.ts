import type {
  BookSummary,
  BookTaxonomyUpdatePayload,
  ChapterContent,
  ChatMessage,
  ChatMode,
  CliFileChangedEvent,
  CliMetaEvent,
  ClisResponse,
  CliStatusEvent,
  CliToolEvent,
  ConfigUpdatePayload,
  ContextPackSummary,
  ExtraContextRef,
  JobRecord,
  LinkBooksBatchPayload,
  LocalPickFilesResult,
  MergeBooksPayload,
  MergeBooksResult,
  NoteDocument,
  NoteFileMeta,
  ObsidianConnectPayload,
  ObsidianConnectResult,
  ObsidianOpenResult,
  ObsidianStatus,
  ObsidianSyncResult,
  OcrMode,
  ParsedLearnPlan,
  PersistedQuestionAnswer,
  ProbeSummary,
  PublicConfig,
  SnapshotMeta,
  SplitSupplementResult,
  SubjectDirectory,
  SubjectLearnerMemory,
  TaxonomyConfig,
  TeachPhase,
  TemplateProfile,
  ThreadMeta,
  ThreadMode,
  ThreadRecord,
  UploadSourceKind,
} from './types';

async function parseError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === 'string') return data.detail;
    if (typeof data?.message === 'string') return data.message;
  } catch {
    // fallback to statusText
  }
  return `请求失败 (${res.status} ${res.statusText})`;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return (await res.json()) as T;
}

export function stripLeadingFolder(path: string, folder: string): string {
  const clean = path.replace(/^\/+/, '');
  const prefix = `${folder}/`;
  const withoutPrefix = clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
  const parts = withoutPrefix.split('/');
  return parts[parts.length - 1] || withoutPrefix;
}

export function getPageImageUrl(slug: string, pageImage: string): string {
  const filename = stripLeadingFolder(pageImage, 'pages');
  return `/api/books/${encodeURIComponent(slug)}/pages/${encodeURIComponent(filename)}`;
}

export function getSupplementPageImageUrl(
  slug: string,
  supplementId: string,
  pageImage: string
): string {
  const filename = stripLeadingFolder(pageImage, 'pages');
  return `/api/books/${encodeURIComponent(slug)}/supplements/${encodeURIComponent(
    supplementId
  )}/pages/${encodeURIComponent(filename)}`;
}

export function getAssetImageUrl(slug: string, assetPath: string): string {
  const filename = stripLeadingFolder(assetPath, 'assets');
  return `/api/books/${encodeURIComponent(slug)}/assets/${encodeURIComponent(filename)}`;
}

export async function fetchHealth(): Promise<{ status: string; version: string }> {
  return apiFetch('/api/health');
}

export async function fetchConfig(): Promise<PublicConfig> {
  return apiFetch('/api/config');
}

export async function fetchTaxonomy(): Promise<TaxonomyConfig> {
  return apiFetch('/api/taxonomy');
}

export async function fetchAvailableClis(refresh = false): Promise<ClisResponse> {
  const qs = refresh ? '?refresh=true' : '';
  return apiFetch(`/api/clis${qs}`);
}

export async function fetchClis(refresh = false): Promise<ClisResponse> {
  return fetchAvailableClis(refresh);
}

export async function fetchObsidianStatus(): Promise<ObsidianStatus> {
  return apiFetch('/api/obsidian/status');
}

export async function connectObsidian(
  payload: ObsidianConnectPayload
): Promise<ObsidianConnectResult> {
  return apiFetch('/api/obsidian/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function openNoteInObsidian(params: {
  book_slug?: string;
  filename?: string;
  rel_path?: string;
}): Promise<ObsidianOpenResult> {
  return apiFetch('/api/obsidian/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

export async function fetchSubjects(): Promise<SubjectDirectory[]> {
  const data = await apiFetch<{ subjects: SubjectDirectory[] }>('/api/subjects');
  return data.subjects ?? [];
}

export async function createSubject(
  name: string
): Promise<{ subject: SubjectDirectory; subjects: SubjectDirectory[] }> {
  return apiFetch('/api/subjects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

function encodePathSegments(path: string): string {
  return path
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export async function fetchSubjectNote(
  subject: string,
  filename: string,
  signal?: AbortSignal
): Promise<NoteDocument> {
  const data = await apiFetch<{ note: NoteDocument }>(
    `/api/subjects/${encodeURIComponent(subject)}/notes/${encodePathSegments(filename)}`,
    { signal }
  );
  return data.note;
}

export async function saveSubjectNote(
  subject: string,
  filename: string,
  content: string
): Promise<NoteDocument> {
  const data = await apiFetch<{ note: NoteDocument }>(
    `/api/subjects/${encodeURIComponent(subject)}/notes/${encodePathSegments(filename)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    }
  );
  return data.note;
}

export async function createSubjectFolder(
  subject: string,
  path: string
): Promise<{ folder: { subject: string; path: string; rel_path: string }; subjects: SubjectDirectory[] }> {
  return apiFetch(`/api/subjects/${encodeURIComponent(subject)}/folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

export async function renameSubjectFolder(
  subject: string,
  oldPath: string,
  newPath: string
): Promise<{ folder: { subject: string; old_path: string; new_path: string }; subjects: SubjectDirectory[] }> {
  return apiFetch(`/api/subjects/${encodeURIComponent(subject)}/folders/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ old_path: oldPath, new_path: newPath }),
  });
}

export async function deleteSubjectFolder(
  subject: string,
  folderPath: string,
  recursive = false
): Promise<{ result: { deleted: string; removed_notes: number }; subjects: SubjectDirectory[] }> {
  const qs = recursive ? '?recursive=true' : '';
  return apiFetch(
    `/api/subjects/${encodeURIComponent(subject)}/folders/${encodePathSegments(folderPath)}${qs}`,
    { method: 'DELETE' }
  );
}

export async function createSubjectNote(
  subject: string,
  path: string,
  title?: string
): Promise<{ note: NoteDocument; subjects: SubjectDirectory[] }> {
  return apiFetch(`/api/subjects/${encodeURIComponent(subject)}/notes/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, title }),
  });
}

export async function moveSubjectNote(
  subject: string,
  oldPath: string,
  newPath: string
): Promise<{ note: NoteDocument; subjects: SubjectDirectory[] }> {
  return apiFetch(`/api/subjects/${encodeURIComponent(subject)}/notes/move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ old_path: oldPath, new_path: newPath }),
  });
}

export async function deleteSubjectNote(
  subject: string,
  notePath: string
): Promise<{ result: { deleted: string }; subjects: SubjectDirectory[] }> {
  return apiFetch(
    `/api/subjects/${encodeURIComponent(subject)}/notes/${encodePathSegments(notePath)}`,
    { method: 'DELETE' }
  );
}

export async function createSourceFolder(
  subject: string,
  path: string
): Promise<{ folder: { subject: string; path: string }; subjects: SubjectDirectory[] }> {
  return apiFetch(`/api/subjects/${encodeURIComponent(subject)}/source-folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

export async function renameSourceFolder(
  subject: string,
  oldPath: string,
  newPath: string
): Promise<{
  folder: { subject: string; old_path: string; new_path: string };
  subjects: SubjectDirectory[];
  books: BookSummary[];
}> {
  return apiFetch(`/api/subjects/${encodeURIComponent(subject)}/source-folders/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ old_path: oldPath, new_path: newPath }),
  });
}

export async function deleteSourceFolder(
  subject: string,
  folderPath: string
): Promise<{
  result: { deleted: string; lifted_books: number };
  subjects: SubjectDirectory[];
  books: BookSummary[];
}> {
  return apiFetch(
    `/api/subjects/${encodeURIComponent(subject)}/source-folders/${encodePathSegments(folderPath)}`,
    { method: 'DELETE' }
  );
}

export async function moveBookSourceFolder(
  slug: string,
  folderPath: string
): Promise<{
  slug: string;
  source_folder: string;
  subjects: SubjectDirectory[];
  books: BookSummary[];
}> {
  return apiFetch(`/api/books/${encodeURIComponent(slug)}/source-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: folderPath }),
  });
}

export async function fetchSubjectChat(subject: string): Promise<ChatMessage[]> {
  const data = await apiFetch<{ chat_history: ChatMessage[] }>(
    `/api/subjects/${encodeURIComponent(subject)}/chat`
  );
  return data.chat_history ?? [];
}

export async function clearSubjectChat(subject: string): Promise<void> {
  await apiFetch(`/api/subjects/${encodeURIComponent(subject)}/chat`, {
    method: 'DELETE',
  });
}

export async function cancelSubjectChat(
  subject: string
): Promise<{ cancelled: boolean }> {
  return apiFetch(`/api/subjects/${encodeURIComponent(subject)}/chat/cancel`, {
    method: 'POST',
  });
}

export async function updateConfig(payload: ConfigUpdatePayload): Promise<PublicConfig> {
  return apiFetch('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchBooks(): Promise<BookSummary[]> {
  const data = await apiFetch<{ books: BookSummary[] }>('/api/books');
  return data.books ?? [];
}

export async function fetchBook(slug: string): Promise<BookSummary> {
  const data = await apiFetch<{ book: BookSummary }>(
    `/api/books/${encodeURIComponent(slug)}`
  );
  return data.book;
}

export async function uploadBook(params: {
  file: File;
  ocrMode: OcrMode;
  sourceKind?: UploadSourceKind;
  renderPages?: boolean;
  chunkPages?: number;
  title?: string;
  subject?: string;
  course?: string;
  templateProfile?: TemplateProfile | '';
}): Promise<BookSummary> {
  const form = new FormData();
  form.append('file', params.file);
  form.append('ocr_mode', params.ocrMode);
  form.append('source_kind', params.sourceKind ?? 'auto');
  form.append('render_pages', String(params.renderPages ?? true));
  if (params.chunkPages) {
    form.append('chunk_pages', String(params.chunkPages));
  }
  if (params.title?.trim()) {
    form.append('title', params.title.trim());
  }
  if (params.subject?.trim()) {
    form.append('subject', params.subject.trim());
  }
  if (params.course?.trim()) {
    form.append('course', params.course.trim());
  }
  if (params.templateProfile) {
    form.append('template_profile', params.templateProfile);
  }
  const data = await apiFetch<{ book: BookSummary }>('/api/books/upload', {
    method: 'POST',
    body: form,
  });
  return data.book;
}

export async function pickLocalFiles(mode: 'files' | 'folders' | 'mixed'): Promise<LocalPickFilesResult> {
  return apiFetch(`/api/local/pick-files?mode=${mode}`, {
    method: 'POST',
  });
}

export async function linkBooksBatch(
  payload: LinkBooksBatchPayload
): Promise<JobRecord[]> {
  const body: Record<string, unknown> = {
    paths: payload.paths,
    subject: payload.subject?.trim() || '未分类',
    course: payload.course?.trim() || '',
    source_kind: payload.source_kind ?? 'auto',
    ocr_mode: payload.ocr_mode ?? 'auto',
    render_pages: payload.render_pages ?? true,
    smart_merge: Boolean(payload.smart_merge),
    auto_generate: Boolean(payload.auto_generate),
    cli_agent: payload.cli_agent || 'auto',
  };
  if (payload.template_profile) {
    body.template_profile = payload.template_profile;
  }
  if (payload.chunk_pages) {
    body.chunk_pages = payload.chunk_pages;
  }
  const data = await apiFetch<{ jobs: JobRecord[] }>('/api/books/link-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return data.jobs ?? [];
}

export async function uploadBookSupplement(params: {
  slug: string;
  file: File;
  chapterId?: string;
  ocrMode: OcrMode;
  renderPages?: boolean;
  autoGenerate?: boolean;
  cliAgent?: string;
}): Promise<JobRecord> {
  const form = new FormData();
  form.append('file', params.file);
  form.append('chapter_id', params.chapterId || 'ch01');
  form.append('ocr_mode', params.ocrMode);
  form.append('render_pages', String(params.renderPages ?? true));
  form.append('auto_generate', params.autoGenerate ? 'true' : 'false');
  form.append('cli_agent', params.cliAgent || 'auto');
  form.append('async_mode', 'true');

  const data = await apiFetch<{ job: JobRecord }>(
    `/api/books/${encodeURIComponent(params.slug)}/supplements`,
    {
      method: 'POST',
      body: form,
    }
  );
  return data.job;
}

export async function fetchJobs(): Promise<JobRecord[]> {
  const data = await apiFetch<{ jobs: JobRecord[] }>('/api/jobs');
  return data.jobs ?? [];
}

export async function cancelJob(
  jobId: string
): Promise<{ cancelled: boolean; job: JobRecord | null }> {
  return apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  });
}

export async function updateBookTaxonomy(
  slug: string,
  payload: BookTaxonomyUpdatePayload
): Promise<BookSummary> {
  const data = await apiFetch<{ book: BookSummary }>(
    `/api/books/${encodeURIComponent(slug)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  return data.book;
}

export async function deleteBook(
  slug: string,
  deleteNotes = false
): Promise<{ deleted: boolean; slug: string }> {
  const qs = deleteNotes ? '?delete_notes=true' : '';
  return apiFetch(`/api/books/${encodeURIComponent(slug)}${qs}`, {
    method: 'DELETE',
  });
}

export async function mergeBooks(
  payload: MergeBooksPayload
): Promise<MergeBooksResult> {
  const body: MergeBooksPayload = {
    target_slug: payload.target_slug,
    source_slugs: payload.source_slugs,
  };
  if (payload.merged_title?.trim()) {
    body.merged_title = payload.merged_title.trim();
  }
  return apiFetch('/api/books/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function splitBookSupplement(
  slug: string,
  supplementId: string
): Promise<SplitSupplementResult> {
  return apiFetch(
    `/api/books/${encodeURIComponent(slug)}/supplements/${encodeURIComponent(
      supplementId
    )}/split`,
    {
      method: 'POST',
    }
  );
}

export async function fetchChapterBundle(
  slug: string,
  chapterId: string
): Promise<{
  chapter: ChapterContent;
  note: NoteDocument;
  chat_history: ChatMessage[];
}> {
  return apiFetch(
    `/api/books/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(chapterId)}`
  );
}

export async function fetchBookNotes(slug: string): Promise<NoteFileMeta[]> {
  const data = await apiFetch<{ notes: NoteFileMeta[] }>(
    `/api/books/${encodeURIComponent(slug)}/notes`
  );
  return data.notes ?? [];
}

export async function fetchNote(slug: string, filename: string): Promise<NoteDocument> {
  const data = await apiFetch<{ note: NoteDocument }>(
    `/api/books/${encodeURIComponent(slug)}/notes/${encodeURIComponent(filename)}`
  );
  return data.note;
}

export async function saveNoteContent(
  slug: string,
  filename: string,
  content: string,
  snapshotReason?: string
): Promise<{ note: NoteDocument; obsidian_sync: ObsidianSyncResult | null }> {
  const payload: Record<string, unknown> = { content };
  if (snapshotReason) {
    payload.snapshot_reason = snapshotReason;
  }
  return apiFetch(
    `/api/books/${encodeURIComponent(slug)}/notes/${encodeURIComponent(filename)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchNoteSnapshots(
  slug: string,
  filename: string
): Promise<SnapshotMeta[]> {
  const data = await apiFetch<{ snapshots: SnapshotMeta[] }>(
    `/api/books/${encodeURIComponent(slug)}/notes/${encodeURIComponent(filename)}/snapshots`
  );
  return data.snapshots ?? [];
}

export async function rollbackNoteSnapshot(
  slug: string,
  filename: string,
  snapshotId: string
): Promise<{
  note: NoteDocument;
  restored_snapshot_id: string;
  snapshots: SnapshotMeta[];
}> {
  return apiFetch(
    `/api/books/${encodeURIComponent(slug)}/notes/${encodeURIComponent(filename)}/rollback`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshot_id: snapshotId }),
    }
  );
}

export async function rebuildMoc(slug: string): Promise<NoteDocument> {
  const data = await apiFetch<{ note: NoteDocument }>(
    `/api/books/${encodeURIComponent(slug)}/moc`,
    { method: 'POST' }
  );
  return data.note;
}

export async function syncBookToObsidian(
  slug: string,
  opts?: { vault_path?: string; subdir?: string; preserve_user_edits?: boolean }
): Promise<ObsidianSyncResult> {
  const data = await apiFetch<{ sync: ObsidianSyncResult }>(
    `/api/books/${encodeURIComponent(slug)}/sync-obsidian`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    }
  );
  return data.sync;
}

export async function clearChapterChat(slug: string, chapterId: string): Promise<void> {
  await apiFetch(
    `/api/books/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(chapterId)}/chat`,
    { method: 'DELETE' }
  );
}

export async function cancelChapterChat(
  slug: string,
  chapterId: string
): Promise<{ cancelled: boolean }> {
  return apiFetch(
    `/api/books/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(chapterId)}/chat/cancel`,
    { method: 'POST' }
  );
}

export interface StreamChatCallbacks {
  onCliMeta?: (payload: CliMetaEvent) => void;
  onStatus?: (payload: CliStatusEvent) => void;
  onToolEvent?: (payload: CliToolEvent) => void;
  onToken?: (delta: string) => void;
  onFileChanged?: (payload: CliFileChangedEvent) => void;
  onTerminalPrompt?: (payload: { prompt: string; message: ChatMessage }) => void;
  onDone?: (payload: {
    message: ChatMessage;
    canvas_markdown: string | null;
    session_id?: string | null;
    note_updated_on_disk?: boolean;
    snapshot_id?: string | null;
    context_pack?: ContextPackSummary | null;
    model?: string | null;
    model_label?: string | null;
    cli_model?: string | null;
    cli_model_label?: string | null;
    thread?: ThreadMeta | null;
    learning_plan?: ParsedLearnPlan | null;
    probe_summary?: ProbeSummary | null;
    teach_phase?: TeachPhase;
  }) => void;
  onError?: (detail: string) => void;
}

function parseContextPack(raw: unknown): ContextPackSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const mode = obj.mode === 'precision' ? 'precision' : obj.mode === 'full' ? 'full' : null;
  if (!mode) return null;
  return {
    mode,
    matched_pages: Array.isArray(obj.matched_pages)
      ? obj.matched_pages.map((n) => Number(n)).filter((n) => Number.isFinite(n))
      : [],
    total_pages: Number(obj.total_pages ?? 0) || 0,
    summary_label: String(obj.summary_label ?? ''),
  };
}

async function consumeSseChatStream(
  res: Response,
  callbacks: StreamChatCallbacks
): Promise<void> {
  if (!res.ok) {
    throw new Error(await parseError(res));
  }

  if (!res.body) {
    throw new Error('服务端未返回流式响应');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchEvent = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }

    if (eventName === 'cli_meta') {
      const rawModel =
        (typeof parsed.model === 'string' && parsed.model.trim()) ||
        (typeof parsed.cli_model === 'string' && parsed.cli_model.trim()) ||
        null;
      const rawModelLabel =
        (typeof parsed.model_label === 'string' && parsed.model_label.trim()) ||
        (typeof parsed.cli_model_label === 'string' && parsed.cli_model_label.trim()) ||
        null;
      callbacks.onCliMeta?.({
        cli: String(parsed.cli ?? ''),
        label: String(parsed.label ?? parsed.cli ?? ''),
        model: rawModel,
        model_label: rawModelLabel,
        cli_model: rawModel,
        cli_model_label: rawModelLabel,
        session_id: typeof parsed.session_id === 'string' ? parsed.session_id : null,
        resumed: Boolean(parsed.resumed),
        context_pack: parseContextPack(parsed.context_pack),
        snapshot_id:
          typeof parsed.snapshot_id === 'string' && parsed.snapshot_id
            ? parsed.snapshot_id
            : null,
      });
    } else if (eventName === 'status') {
      callbacks.onStatus?.({
        phase: String(parsed.phase ?? 'thinking'),
        label: String(parsed.label ?? ''),
      });
    } else if (eventName === 'tool_event') {
      callbacks.onToolEvent?.({
        tool: String(parsed.tool ?? 'tool'),
        summary: String(parsed.summary ?? ''),
        status: String(parsed.status ?? 'running'),
      });
    } else if (eventName === 'token') {
      callbacks.onToken?.(String(parsed.delta ?? ''));
    } else if (eventName === 'file_changed') {
      callbacks.onFileChanged?.({
        path: String(parsed.path ?? ''),
        filename: String(parsed.filename ?? ''),
        subject:
          typeof parsed.subject === 'string' && parsed.subject
            ? parsed.subject
            : undefined,
        book_slug:
          typeof parsed.book_slug === 'string' && parsed.book_slug
            ? parsed.book_slug
            : undefined,
        content: String(parsed.content ?? ''),
        snapshot_id:
          typeof parsed.snapshot_id === 'string' && parsed.snapshot_id
            ? parsed.snapshot_id
            : null,
      });
    } else if (eventName === 'terminal_prompt') {
      callbacks.onTerminalPrompt?.({
        prompt: String(parsed.prompt ?? ''),
        message: parsed.message as ChatMessage,
      });
    } else if (eventName === 'done') {
      const doneModel =
        (typeof parsed.cli_model === 'string' && parsed.cli_model.trim()) ||
        (typeof parsed.model === 'string' && parsed.model.trim()) ||
        null;
      const doneModelLabel =
        (typeof parsed.cli_model_label === 'string' && parsed.cli_model_label.trim()) ||
        (typeof parsed.model_label === 'string' && parsed.model_label.trim()) ||
        null;
      callbacks.onDone?.({
        message: parsed.message as ChatMessage,
        canvas_markdown:
          typeof parsed.canvas_markdown === 'string' ? parsed.canvas_markdown : null,
        session_id: typeof parsed.session_id === 'string' ? parsed.session_id : null,
        note_updated_on_disk: Boolean(parsed.note_updated_on_disk),
        snapshot_id:
          typeof parsed.snapshot_id === 'string' && parsed.snapshot_id
            ? parsed.snapshot_id
            : null,
        context_pack: parseContextPack(parsed.context_pack),
        model: doneModel,
        model_label: doneModelLabel,
        cli_model: doneModel,
        cli_model_label: doneModelLabel,
        thread:
          parsed.thread && typeof parsed.thread === 'object'
            ? (parsed.thread as ThreadMeta)
            : null,
        learning_plan:
          parsed.learning_plan && typeof parsed.learning_plan === 'object'
            ? (parsed.learning_plan as ParsedLearnPlan)
            : null,
        probe_summary:
          parsed.probe_summary && typeof parsed.probe_summary === 'object'
            ? (parsed.probe_summary as ProbeSummary)
            : null,
        teach_phase:
          parsed.teach_phase === 'probing' || parsed.teach_phase === 'teaching'
            ? parsed.teach_phase
            : undefined,
      });
    } else if (eventName === 'error') {
      callbacks.onError?.(String(parsed.detail ?? '生成回复失败'));
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        if (block.trim()) dispatchEvent(block);
      }
    }
    if (done) {
      if (buffer.trim()) {
        dispatchEvent(buffer);
      }
      break;
    }
  }
}

export async function streamChapterChat(
  slug: string,
  chapterId: string,
  payload: {
    message: string;
    selected_text: string;
    cli_agent?: string;
    cli_model?: string;
    mode?: ChatMode;
    client_message_id?: string;
  },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(
    `/api/books/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(chapterId)}/chat`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal,
    }
  );
  await consumeSseChatStream(res, callbacks);
}

export async function streamSubjectChat(
  subject: string,
  payload: {
    message: string;
    selected_text?: string;
    cli_agent?: string;
    cli_model?: string;
    active_note_filename?: string;
    client_message_id?: string;
  },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`/api/subjects/${encodeURIComponent(subject)}/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  });
  await consumeSseChatStream(res, callbacks);
}

// ---------------------------------------------------------------------------
// File-Independent Conversation Threads API (/api/threads)
// ---------------------------------------------------------------------------

export interface ThreadChatPayload {
  message: string;
  selected_text?: string;
  cli_agent?: string;
  cli_model?: string;
  subject?: string;
  book_slug?: string;
  chapter_id?: string;
  note_filename?: string;
  attach_active_context?: boolean;
  extra_refs?: ExtraContextRef[];
  screenshots?: string[];
  client_message_id?: string;
  mode?: ThreadMode;
}

export async function fetchThreads(): Promise<ThreadMeta[]> {
  const data = await apiFetch<{ threads: ThreadMeta[] }>('/api/threads');
  return data.threads ?? [];
}

export async function createThread(payload?: {
  title?: string;
  subject?: string;
  mode?: ThreadMode;
}): Promise<ThreadRecord> {
  const data = await apiFetch<{ thread: ThreadRecord }>('/api/threads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
  return data.thread;
}

export async function fetchThread(threadId: string): Promise<ThreadRecord> {
  const data = await apiFetch<{ thread: ThreadRecord }>(
    `/api/threads/${encodeURIComponent(threadId)}`
  );
  return data.thread;
}

export async function renameThread(
  threadId: string,
  title: string
): Promise<ThreadMeta> {
  const data = await apiFetch<{ thread: ThreadMeta }>(
    `/api/threads/${encodeURIComponent(threadId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }
  );
  return data.thread;
}

export async function updateThreadMode(
  threadId: string,
  mode: ThreadMode
): Promise<ThreadMeta> {
  const data = await apiFetch<{ thread: ThreadMeta }>(
    `/api/threads/${encodeURIComponent(threadId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }
  );
  return data.thread;
}

export async function updateThreadPhase(
  threadId: string,
  teachPhase: TeachPhase
): Promise<ThreadMeta> {
  const data = await apiFetch<{ thread: ThreadMeta }>(
    `/api/threads/${encodeURIComponent(threadId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teach_phase: teachPhase }),
    }
  );
  return data.thread;
}

export async function saveThreadAnswer(
  threadId: string,
  questionKey: string,
  answer: PersistedQuestionAnswer
): Promise<{ thread: ThreadRecord; memory?: SubjectLearnerMemory }> {
  return apiFetch<{ thread: ThreadRecord; memory?: SubjectLearnerMemory }>(
    `/api/threads/${encodeURIComponent(threadId)}/answers`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question_key: questionKey, answer }),
    }
  );
}

// ---------------------------------------------------------------------------
// Persistent Subject Learner Memory & Side-Chat Clarification API
// ---------------------------------------------------------------------------

export async function fetchSubjectMemory(
  subject: string
): Promise<SubjectLearnerMemory> {
  const key = subject.trim() || '__general__';
  const data = await apiFetch<{ memory: SubjectLearnerMemory }>(
    `/api/subjects/${encodeURIComponent(key)}/memory`
  );
  return data.memory;
}

export async function resolveSubjectReviewItem(
  subject: string,
  itemId: string
): Promise<SubjectLearnerMemory> {
  const key = subject.trim() || '__general__';
  const data = await apiFetch<{ memory: SubjectLearnerMemory }>(
    `/api/subjects/${encodeURIComponent(key)}/memory/review/${encodeURIComponent(itemId)}/resolve`,
    { method: 'POST' }
  );
  return data.memory;
}

export async function deleteSubjectConcept(
  subject: string,
  conceptId: string
): Promise<SubjectLearnerMemory> {
  const key = subject.trim() || '__general__';
  const data = await apiFetch<{ memory: SubjectLearnerMemory }>(
    `/api/subjects/${encodeURIComponent(key)}/memory/concepts/${encodePathSegments(conceptId)}`,
    { method: 'DELETE' }
  );
  return data.memory;
}

export async function clearSubjectMemory(
  subject: string
): Promise<SubjectLearnerMemory> {
  const key = subject.trim() || '__general__';
  const data = await apiFetch<{ memory: SubjectLearnerMemory }>(
    `/api/subjects/${encodeURIComponent(key)}/memory`,
    { method: 'DELETE' }
  );
  return data.memory;
}

export async function streamSubjectSideChat(
  subject: string,
  payload: {
    question: string;
    cli_agent?: string;
    cli_model?: string;
    active_note_title?: string;
    recent_exchanges?: Array<{ role: string; content: string }>;
  },
  callbacks: {
    onToken?: (delta: string) => void;
    onDone?: (text: string) => void;
    onError?: (detail: string) => void;
  },
  signal?: AbortSignal
): Promise<void> {
  const key = subject.trim() || '__general__';
  const res = await fetch(`/api/subjects/${encodeURIComponent(key)}/side-chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  const reader = res.body?.getReader();
  if (!reader) {
    callbacks.onError?.('无法读取流式响应');
    return;
  }
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let receivedDone = false;

  const processBlock = (rawBlock: string) => {
    const lines = rawBlock.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
    } catch {
      return;
    }
    if (eventName === 'token') {
      const delta = typeof parsed.delta === 'string' ? parsed.delta : '';
      if (delta) callbacks.onToken?.(delta);
    } else if (eventName === 'done') {
      receivedDone = true;
      callbacks.onDone?.(typeof parsed.text === 'string' ? parsed.text : '');
    } else if (eventName === 'error') {
      receivedDone = true;
      callbacks.onError?.(
        typeof parsed.detail === 'string' ? parsed.detail : '旁路提问出错'
      );
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const block = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 2);
      if (block) processBlock(block);
      idx = buffer.indexOf('\n\n');
    }
  }
  if (buffer.trim()) {
    processBlock(buffer.trim());
  }
  if (!receivedDone) {
    callbacks.onDone?.('');
  }
}

export async function deleteThread(
  threadId: string
): Promise<{ deleted: boolean; id: string }> {
  return apiFetch(`/api/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
  });
}

export async function recallTurn(threadId: string, messageId: string, lastUserId: string) {
  const data = await apiFetch<{ thread: ThreadRecord }>(
    `/api/threads/${encodeURIComponent(threadId)}/recall`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_id: messageId, last_user_id: lastUserId }),
    }
  );
  return data.thread;
}

export async function cancelThreadChat(
  threadId: string
): Promise<{ cancelled: boolean }> {
  return apiFetch(`/api/threads/${encodeURIComponent(threadId)}/chat/cancel`, {
    method: 'POST',
  });
}

export async function streamThreadChat(
  threadId: string,
  payload: ThreadChatPayload,
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(payload),
    signal,
  });
  await consumeSseChatStream(res, callbacks);
}
