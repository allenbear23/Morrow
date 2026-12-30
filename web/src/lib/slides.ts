import type { PresentationSession, PresentationSubmission } from '@shared/contracts';
import { ALLOWED_SLIDE_EXTENSIONS, SLIDE_MAX_FILE_BYTES } from '@shared/slideFiles';
import { API_BASE, ApiError } from './api';

export const SLIDE_ACCEPT_ATTR =
  '.pptx,.ppt,.pdf,.key,.odp,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint,application/vnd.oasis.opendocument.presentation';

export const SUBJECT_PRESETS = [
  '國文',
  '英文',
  '數學',
  '物理',
  '化學',
  '歷史',
  '地理',
  '公民',
  '音樂',
  '美術',
  '資訊',
  '彈性學習',
  '班會 / 其他',
] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 1 : 2)} MB`;
}

/** Parses an ISO-8601 or legacy SQLite UTC timestamp ("YYYY-MM-DD HH:MM:SS") safely in all browsers including Safari. */
export function parseTimestamp(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDateTimeTaipei(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = parseTimestamp(iso);
  if (!d) return iso;
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function formatDateKeyShort(dateKey: string | null | undefined): string {
  if (!dateKey) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  return `${Number(match[2])}/${Number(match[3])}`;
}

/** Converts an ISO timestamp into a `datetime-local` input value in Asia/Taipei (UTC+8). */
export function isoToTaipeiInput(iso: string | null | undefined): string {
  const d = parseTimestamp(iso);
  if (!d) return '';
  const taipei = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const yyyy = taipei.getUTCFullYear();
  const mm = String(taipei.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(taipei.getUTCDate()).padStart(2, '0');
  const hh = String(taipei.getUTCHours()).padStart(2, '0');
  const min = String(taipei.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/** Converts a `datetime-local` value (interpreted as Asia/Taipei UTC+8) into an ISO string. */
export function taipeiInputToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(`${trimmed}:00+08:00`);
  if (Number.isNaN(parsed)) {
    const fallback = Date.parse(`${trimmed}+08:00`);
    return Number.isNaN(fallback) ? null : new Date(fallback).toISOString();
  }
  return new Date(parsed).toISOString();
}

export function isPastDue(dueAt: string | null | undefined): boolean {
  if (!dueAt) return false;
  const ms = Date.parse(dueAt);
  return !Number.isNaN(ms) && Date.now() > ms;
}

export function canStudentSubmit(p: PresentationSession): { ok: boolean; reason: string } {
  if (p.status !== 'open') {
    return { ok: false, reason: '這場報告已關閉繳交。' };
  }
  if (!p.allowLate && isPastDue(p.dueAt)) {
    return { ok: false, reason: '已過截止時間，且未開放遲交。' };
  }
  return { ok: true, reason: '' };
}

export function validateSlideFile(file: File): string | null {
  const lower = file.name.toLowerCase();
  const okExt = ALLOWED_SLIDE_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (!okExt) {
    return `不支援此檔案格式，請上傳 ${ALLOWED_SLIDE_EXTENSIONS.join('、')} 簡報檔案。`;
  }
  if (file.size <= 0) {
    return '檔案是空的，請重新選擇有效的簡報檔案。';
  }
  if (file.size > SLIDE_MAX_FILE_BYTES) {
    return `「${file.name}」為 ${formatBytes(file.size)}，超過單檔 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB 上限；可壓縮圖片或改用「雲端連結」。`;
  }
  return null;
}

export function detectLinkProvider(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes('canva.com')) return 'Canva';
    if (host.includes('docs.google.com') || host.includes('drive.google.com')) return 'Google 簡報';
    if (host.includes('onedrive.live.com') || host.includes('sharepoint.com') || host.includes('1drv.ms')) {
      return 'PowerPoint / OneDrive';
    }
    if (host.includes('pitch.com')) return 'Pitch';
    if (host.includes('prezi.com')) return 'Prezi';
    if (host.includes('figma.com')) return 'Figma Slides';
    if (host.includes('gamma.app')) return 'Gamma';
    return host.replace(/^www\./, '');
  } catch {
    return '雲端簡報';
  }
}

export function slideFileUrl(
  presentationId: number,
  submissionId: number,
  options: { inline?: boolean; raw?: boolean } = {}
): string {
  const qs = new URLSearchParams();
  if (options.inline) qs.set('inline', '1');
  if (options.raw) qs.set('raw', '1');
  const query = qs.toString();
  return `${API_BASE}/api/presentations/${presentationId}/submissions/${submissionId}/file${query ? `?${query}` : ''}`;
}

export function submissionDisplayWho(
  submission: PresentationSubmission,
  mode: PresentationSession['mode']
): string {
  const seat = submission.seatNumber ? `${submission.seatNumber} 號` : '';
  if (mode === 'group') {
    if (submission.groupLabel) {
      return submission.groupLabel;
    }
    return [seat, submission.displayName].filter(Boolean).join(' ') || '未填組別';
  }
  return [seat, submission.displayName].filter(Boolean).join(' ') || '未具名同學';
}

export function buildBatchZipEntryName(
  presentation: PresentationSession,
  submission: PresentationSubmission
): string {
  const raw = (submission.fileName || 'slides.pptx').replace(/[\\/:*?"<>|]+/g, '_');
  const dot = raw.lastIndexOf('.');
  const ext = dot >= 0 ? raw.slice(dot) : '.pptx';
  const stem = dot >= 0 ? raw.slice(0, dot) : raw;

  const parts: string[] = [];
  if (presentation.mode === 'group') {
    if (submission.groupLabel.trim()) parts.push(submission.groupLabel.trim());
    else if (submission.seatNumber) parts.push(`${String(submission.seatNumber).padStart(2, '0')}號`);
    if (submission.title.trim()) parts.push(submission.title.trim());
    else if (stem) parts.push(stem);
  } else {
    if (submission.seatNumber) parts.push(`${String(submission.seatNumber).padStart(2, '0')}號`);
    if (submission.displayName.trim()) parts.push(submission.displayName.trim());
    if (submission.title.trim()) parts.push(submission.title.trim());
    else if (stem) parts.push(stem);
  }

  const base = parts
    .join('_')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 100);
  return `${base || stem || `slide_${submission.id}`}${ext}`;
}

export function quickSlideFileUrl(
  slideId: number,
  options: { inline?: boolean; raw?: boolean } = {}
): string {
  const qs = new URLSearchParams();
  if (options.inline) qs.set('inline', '1');
  if (options.raw) qs.set('raw', '1');
  const query = qs.toString();
  return `${API_BASE}/api/quick-slides/${slideId}/file${query ? `?${query}` : ''}`;
}

export function deskQuickSlideFileUrl(
  slideId: number,
  options: { inline?: boolean; raw?: boolean } = {}
): string {
  const qs = new URLSearchParams();
  if (options.inline) qs.set('inline', '1');
  if (options.raw) qs.set('raw', '1');
  const query = qs.toString();
  return `${API_BASE}/api/classroom-desk/quick-slides/${slideId}/file${query ? `?${query}` : ''}`;
}

export function deskSubmissionFileUrl(
  presentationId: number,
  submissionId: number,
  options: { inline?: boolean; raw?: boolean } = {}
): string {
  const qs = new URLSearchParams();
  if (options.inline) qs.set('inline', '1');
  if (options.raw) qs.set('raw', '1');
  const query = qs.toString();
  return `${API_BASE}/api/classroom-desk/presentations/${presentationId}/submissions/${submissionId}/file${query ? `?${query}` : ''}`;
}

export function quickSlideDisplayWho(slide: {
  seatNumber: number | null;
  displayName: string;
}): string {
  const seat = slide.seatNumber ? `${slide.seatNumber} 號` : '';
  return [seat, slide.displayName].filter(Boolean).join(' ') || '未具名同學';
}

export function buildQuickSlideZipEntryName(
  slide: {
    id: number;
    seatNumber: number | null;
    displayName: string;
    title: string;
    fileName: string;
  },
  orderIndex: number
): string {
  const raw = (slide.fileName || 'slides.pptx').replace(/[\\/:*?"<>|]+/g, '_');
  const dot = raw.lastIndexOf('.');
  const ext = dot >= 0 ? raw.slice(dot) : '.pptx';
  const stem = dot >= 0 ? raw.slice(0, dot) : raw;

  const parts: string[] = [String(orderIndex + 1).padStart(2, '0')];
  if (slide.seatNumber) parts.push(`${String(slide.seatNumber).padStart(2, '0')}號`);
  if (slide.displayName.trim()) parts.push(slide.displayName.trim());
  if (slide.title.trim()) parts.push(slide.title.trim());
  else if (stem) parts.push(stem);

  const base = parts
    .join('_')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 100);
  return `${base || stem || `quick_${slide.id}`}${ext}`;
}

export function formatRemainingTime(expiresAtMs: number | null | undefined, nowMs = Date.now()): string {
  if (!expiresAtMs) return '';
  const diffMs = expiresAtMs - nowMs;
  if (diffMs <= 0) return '已過期';
  const totalMin = Math.ceil(diffMs / 60_000);
  if (totalMin < 60) return `剩餘 ${totalMin} 分鐘`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `剩餘 ${hours} 小時 ${mins} 分` : `剩餘 ${hours} 小時`;
}

/** Compact remaining-time label for narrow 320px rows (e.g. ClassroomKeys). */
export function formatRemainingTimeShort(expiresAtMs: number | null | undefined, nowMs = Date.now()): string {
  if (!expiresAtMs) return '';
  const diffMs = expiresAtMs - nowMs;
  if (diffMs <= 0) return '已過期';
  const totalMin = Math.ceil(diffMs / 60_000);
  if (totalMin < 60) return `剩 ${totalMin} 分`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours}時${mins}分` : `剩 ${hours} 時`;
}

export function formatTimestampTaipei(ms: number | null | undefined): string {
  if (!ms) return '';
  return formatDateTimeTaipei(new Date(ms).toISOString());
}

function filenameFromDisposition(header: string | null, fallback: string): string {
  if (header) {
    const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(header);
    if (utf8Match?.[1]) {
      try {
        const decoded = decodeURIComponent(utf8Match[1].trim());
        if (decoded) return decoded;
      } catch {
        // Fall through to plain filename / fallback.
      }
    }
    const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i.exec(header);
    const candidate = (plainMatch?.[1] ?? plainMatch?.[2] ?? '').trim();
    if (candidate) return candidate;
  }
  return fallback || 'slides';
}

/**
 * Fetches a slide file, verifies HTTP status before triggering a Blob download so 401/404
 * JSON errors never hijack the page, and throws ApiError with server status/message on failure.
 */
export async function downloadSlideFile(
  url: string,
  fallbackName: string,
  { auth = true }: { auth?: boolean } = {}
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: API_BASE ? 'include' : 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('連不上伺服器，請檢查網路。', 0, 'OFFLINE');
  }

  if (!res.ok) {
    if (res.status === 401 && auth && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('morrow:unauthorized'));
    }
    const json = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    const fallback =
      res.status === 401
        ? auth
          ? '登入已失效，請重新登入。'
          : '金鑰過期了，再輸入一組。'
        : res.status === 404
          ? '找不到這個簡報檔案，可能已被清除或刪除。'
          : `下載失敗（${res.status}）。`;
    throw new ApiError(json?.error || fallback, res.status, json?.code);
  }

  const blob = await res.blob();
  const downloadName = filenameFromDisposition(res.headers.get('content-disposition'), fallbackName);
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = downloadName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}

