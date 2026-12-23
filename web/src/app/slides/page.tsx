'use client';

import {
  SLIDE_MAX_FILE_BYTES,
  type PresentationListResponse,
  type PresentationSession,
  type PresentationSubmissionSingleResponse,
  type QuickSlide,
  type QuickSlideListResponse,
  type QuickSlideSingleResponse,
  type SlideSubmissionType,
} from '@shared/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Note, useConfirm } from '../../components/Confirm';
import { InlineError } from '../../components/Controls';
import { Icon } from '../../components/Icon';
import { MoFace } from '../../components/MoFace';
import { StatusLine } from '../../components/Overlays';
import { PageHead } from '../../components/PageHead';
import { Sheet } from '../../components/Sheet';
import { api, ApiError, apiUpload } from '../../lib/api';
import {
  canStudentSubmit,
  detectLinkProvider,
  formatBytes,
  formatDateKeyShort,
  formatDateTimeTaipei,
  isPastDue,
  quickSlideFileUrl,
  SLIDE_ACCEPT_ATTR,
  slideFileUrl,
  validateSlideFile,
} from '../../lib/slides';
import { useApp } from '../../lib/store';

type SelectionTarget = 'quick' | number | null;

export default function SlidesPage() {
  const app = useApp();
  const [presentations, setPresentations] = useState<PresentationSession[] | null>(null);
  const [quickSlides, setQuickSlides] = useState<QuickSlide[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedTarget, setSelectedTarget] = useState<SelectionTarget>('quick');
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 900px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const load = useCallback(async () => {
    if (!app.user) return;
    setLoading(true);
    setError('');
    try {
      const [presRes, quickRes] = await Promise.all([
        api<PresentationListResponse>('/api/presentations'),
        api<QuickSlideListResponse>('/api/quick-slides').catch(
          (): QuickSlideListResponse => ({ success: true, data: [] })
        ),
      ]);
      setPresentations(presRes.data);
      setQuickSlides(quickRes.data);
      setSelectedTarget((prev) => {
        if (prev === 'quick') return 'quick';
        if (typeof prev === 'number' && presRes.data.some((p) => p.id === prev)) return prev;
        return 'quick';
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [app.user]);

  useEffect(() => {
    if (!app.sessionReady) return;
    if (!app.user) {
      setPresentations(null);
      setQuickSlides([]);
      setSelectedTarget('quick');
      setMobileSheetOpen(false);
      return;
    }
    void load();
  }, [app.sessionReady, app.user, load]);

  const openList = useMemo(
    () => (presentations ?? []).filter((p) => p.status === 'open'),
    [presentations]
  );
  const closedList = useMemo(
    () => (presentations ?? []).filter((p) => p.status === 'closed'),
    [presentations]
  );
  const selectedPresentation = useMemo(
    () =>
      typeof selectedTarget === 'number'
        ? (presentations ?? []).find((p) => p.id === selectedTarget) ?? null
        : null,
    [presentations, selectedTarget]
  );
  const submittedOpenCount = useMemo(
    () => openList.filter((p) => Boolean(p.mySubmission)).length,
    [openList]
  );

  const pickTarget = (target: SelectionTarget) => {
    setSelectedTarget(target);
    if (!isDesktop) {
      setMobileSheetOpen(true);
    }
  };

  return (
    <main>
      <PageHead
        title="簡報上傳"
        sub="可直接上傳簡報，或選擇老師／股長建立的指定報告場次"
        actions={
          <>
            <Link className="pill-link glass" href="/slides/desk/">
              <Icon name="key" />
              <span>{'班級電腦台'}</span>
            </Link>
            {app.isAdmin && (
              <Link className="pill-link glass" href="/slides/admin/">
                <Icon name="monitor" />
                <span>{'班級管理'}</span>
              </Link>
            )}
          </>
        }
      />

      <div className="page-body">
        <StatusLine />

        {!app.sessionReady ? (
          <div className="skeleton skeleton-list glass" aria-busy="true">
            <div className="skeleton-line short" />
            <div className="skeleton-line mid" />
            <div className="skeleton-line" />
          </div>
        ) : !app.user ? (
          <section className="signin-gate glass">
            <span className="signin-gate-icon" aria-hidden="true">
              <Icon name="slides" />
            </span>
            <h2 className="section-title">{'登入後即可上傳班級簡報'}</h2>
            <p className="hint">{'用 LINE 登入後會自動帶入你的姓名與座號，可直接上傳簡報或繳交指定報告。'}</p>
            <div className="button-row" style={{ justifyContent: 'center' }}>
              <button type="button" className="button primary" onClick={app.login}>
                {'用 LINE 登入'}
              </button>
              <Link href="/slides/desk/" className="button">
                <Icon name="key" />
                <span>{'班級電腦限時金鑰'}</span>
              </Link>
            </div>
          </section>
        ) : (
          <>
            <section className="slides-intro glass">
              <MoFace size={40} />
              <div className="slides-intro-body">
                <p className="slides-intro-title">
                  {openList.length > 0
                    ? `目前有 ${openList.length} 場開放繳交的報告（你已完成 ${submittedOpenCount} 場）`
                    : '你可以直接上傳簡報，班級電腦會依上傳順序顯示'}
                </p>
                <p className="hint">
                  {app.user.seatNumber
                    ? `登入身份：${app.user.seatNumber} 號 ${app.user.displayName}`
                    : `登入身份：${app.user.displayName}（還沒設定座號，`}
                  {!app.user.seatNumber && (
                    <>
                      <Link href="/me/" className="slides-inline-link">
                        {'去「我的」設定'}
                      </Link>
                      {'）'}
                    </>
                  )}
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => void load()}
                disabled={loading}
                aria-label="重新整理報告列表"
                title="重新整理"
              >
                <Icon name="undo" />
              </button>
            </section>

            {error && <InlineError message={error} onRetry={() => void load()} />}

            {loading && !presentations ? (
              <div className="skeleton skeleton-list glass" aria-busy="true">
                <div className="skeleton-line short" />
                <div className="skeleton-line mid" />
                <div className="skeleton-line" />
              </div>
            ) : (
              <div className="slides-layout">
                <div className="slides-list-col">
                  <section className="section" aria-labelledby="quick-slides-title">
                    <h2 id="quick-slides-title" className="section-title">
                      <span>{'直接上傳（免指定報告）'}</span>
                      <span className="section-note">{`你已上傳 ${quickSlides.length} 份`}</span>
                    </h2>
                    <button
                      type="button"
                      className={`slide-card glass quick-upload-hero${isDesktop && selectedTarget === 'quick' ? ' is-selected' : ''}`}
                      onClick={() => pickTarget('quick')}
                      aria-pressed={isDesktop && selectedTarget === 'quick'}
                    >
                      <div className="slide-card-top">
                        <div className="slide-badges">
                          <span className="badge tone-ok">{'即時投屏'}</span>
                          <span className="badge tone-muted">{'依上傳順序排序'}</span>
                        </div>
                        <Icon name="chevronRight" />
                      </div>
                      <p className="slide-card-title">{'直接上傳簡報（不用選報告場次）'}</p>
                      <p className="slide-card-desc">
                        {'隨時上傳檔案或 Canva / Google 簡報連結，班級電腦會直接按照大家的上傳順序顯示。'}
                      </p>
                      {quickSlides.length > 0 && (
                        <div className="slide-card-mine">
                          <Icon name="upload" />
                          <span className="slide-card-mine-text">
                            {`已直接上傳 ${quickSlides.length} 份簡報，點此新增或管理`}
                          </span>
                        </div>
                      )}
                    </button>
                  </section>

                  {openList.length > 0 && (
                    <section className="section" aria-labelledby="open-slides-title">
                      <h2 id="open-slides-title" className="section-title">
                        <span>{'指定報告場次（開放繳交）'}</span>
                        <span className="section-note">{`${openList.length} 場`}</span>
                      </h2>
                      <ul className="slides-cards">
                        {openList.map((p) => (
                          <li key={p.id}>
                            <PresentationCard
                              presentation={p}
                              selected={isDesktop && selectedTarget === p.id}
                              onSelect={() => pickTarget(p.id)}
                            />
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {closedList.length > 0 && (
                    <section className="section" aria-labelledby="closed-slides-title">
                      <h2 id="closed-slides-title" className="section-title">
                        <span>{'已結束 / 關閉'}</span>
                        <span className="section-note">{`${closedList.length} 場`}</span>
                      </h2>
                      <ul className="slides-cards">
                        {closedList.map((p) => (
                          <li key={p.id}>
                            <PresentationCard
                              presentation={p}
                              selected={isDesktop && selectedTarget === p.id}
                              onSelect={() => pickTarget(p.id)}
                            />
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </div>

                {isDesktop && (
                  <aside className="inspector-desktop glass" aria-label="簡報上傳工作區">
                    {selectedTarget === 'quick' ? (
                      <div className="inspector-scroll">
                        <QuickSlideUploadPanel
                          slides={quickSlides}
                          onChanged={() => void load()}
                        />
                      </div>
                    ) : selectedPresentation ? (
                      <div className="inspector-scroll">
                        <StudentSubmissionPanel
                          key={selectedPresentation.id}
                          presentation={selectedPresentation}
                          onChanged={() => void load()}
                        />
                      </div>
                    ) : (
                      <p className="empty">{'從左側選擇「直接上傳」或指定報告場次開始上傳簡報。'}</p>
                    )}
                  </aside>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {!isDesktop && mobileSheetOpen && selectedTarget === 'quick' && (
        <Sheet title="直接上傳簡報" onClose={() => setMobileSheetOpen(false)}>
          <QuickSlideUploadPanel slides={quickSlides} onChanged={() => void load()} />
        </Sheet>
      )}

      {!isDesktop && mobileSheetOpen && selectedPresentation && (
        <Sheet title={selectedPresentation.title} onClose={() => setMobileSheetOpen(false)}>
          <StudentSubmissionPanel
            key={selectedPresentation.id}
            presentation={selectedPresentation}
            onChanged={() => void load()}
          />
        </Sheet>
      )}
    </main>
  );
}

function PresentationCard({
  presentation: p,
  selected,
  onSelect,
}: {
  presentation: PresentationSession;
  selected: boolean;
  onSelect: () => void;
}) {
  const mine = p.mySubmission;
  const overdue = isPastDue(p.dueAt);
  const submitState = canStudentSubmit(p);

  return (
    <button
      type="button"
      className={`slide-card glass${selected ? ' is-selected' : ''}${p.status === 'closed' ? ' is-closed' : ''}`}
      onClick={onSelect}
      aria-pressed={selected}
    >
      <div className="slide-card-top">
        <div className="slide-badges">
          {p.subject && <span className="badge tone-muted">{p.subject}</span>}
          <span className="badge tone-muted">{p.mode === 'group' ? '分組' : '個人'}</span>
          {mine ? (
            <span className="badge tone-ok">{mine.presented ? '已報告' : '已繳交'}</span>
          ) : !submitState.ok ? (
            <span className="badge tone-muted">{p.status === 'closed' ? '已關閉' : '已截止'}</span>
          ) : overdue ? (
            <span className="badge tone-warn">{'可補交'}</span>
          ) : (
            <span className="badge">{'待上傳'}</span>
          )}
        </div>
        <Icon name="chevronRight" />
      </div>

      <p className="slide-card-title">{p.title}</p>

      {p.description && <p className="slide-card-desc">{p.description}</p>}

      <div className="slide-card-meta">
        {p.presentationDate && (
          <span>{`報告日 ${formatDateKeyShort(p.presentationDate)}`}</span>
        )}
        {p.dueAt && (
          <span className={overdue && !mine ? 'is-overdue' : undefined}>
            {`截止 ${formatDateTimeTaipei(p.dueAt)}`}
          </span>
        )}
        <span>{`全班已交 ${p.submissionCount} 份`}</span>
      </div>

      {mine && (
        <div className="slide-card-mine">
          <Icon name={mine.submissionType === 'link' ? 'link' : 'file'} />
          <span className="slide-card-mine-text">
            {mine.submissionType === 'link'
              ? `${detectLinkProvider(mine.linkUrl)} 連結`
              : mine.fileCleared
                ? `${mine.fileName}（檔案已清理）`
                : `${mine.fileName}（${formatBytes(mine.fileSize)}）`}
          </span>
        </div>
      )}
    </button>
  );
}

function StudentSubmissionPanel({
  presentation: p,
  onChanged,
}: {
  presentation: PresentationSession;
  onChanged: () => void;
}) {
  const app = useApp();
  const mine = p.mySubmission;
  const submitState = canStudentSubmit(p);
  const canEdit = submitState.ok || app.isAdmin;

  const [kind, setKind] = useState<SlideSubmissionType>(mine?.submissionType ?? 'file');
  const [groupLabel, setGroupLabel] = useState(mine?.groupLabel ?? '');
  const [membersText, setMembersText] = useState(mine?.membersText ?? '');
  const [title, setTitle] = useState(mine?.title ?? '');
  const [note, setNote] = useState(mine?.note ?? '');
  const [linkUrl, setLinkUrl] = useState(mine?.linkUrl ?? '');
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  useEffect(() => {
    setKind(mine?.submissionType ?? 'file');
    setGroupLabel(mine?.groupLabel ?? '');
    setMembersText(mine?.membersText ?? '');
    setTitle(mine?.title ?? '');
    setNote(mine?.note ?? '');
    setLinkUrl(mine?.linkUrl ?? '');
    setPickedFile(null);
    setFileError('');
  }, [mine?.id, mine?.updatedAt, p.id]);

  const handleFilePick = (list: FileList | null) => {
    setFileError('');
    setFeedback(null);
    const file = list?.[0];
    if (!file) return;
    const err = validateSlideFile(file);
    if (err) {
      setFileError(err);
      return;
    }
    setPickedFile(file);
  };

  const handleSubmit = async () => {
    if (busy || !canEdit) return;
    setFeedback(null);
    setFileError('');

    if (p.mode === 'group' && !groupLabel.trim()) {
      setFeedback({ ok: false, text: '請先填寫組別名稱（例如：第 3 組）。' });
      return;
    }

    setBusy(true);
    setUploadPct(null);
    try {
      if (kind === 'link') {
        const cleanUrl = linkUrl.trim();
        if (!cleanUrl) {
          setFeedback({ ok: false, text: '請貼上 https:// 開頭的簡報連結。' });
          setBusy(false);
          return;
        }
        await api<PresentationSubmissionSingleResponse>(`/api/presentations/${p.id}/submissions`, {
          method: 'POST',
          body: {
            title: title.trim(),
            groupLabel: groupLabel.trim(),
            membersText: membersText.trim(),
            note: note.trim(),
            linkUrl: cleanUrl,
          },
        });
      } else {
        if (!pickedFile) {
          setFeedback({ ok: false, text: '請先選擇要上傳的簡報檔案。' });
          setBusy(false);
          return;
        }
        const fd = new FormData();
        fd.append('file', pickedFile);
        fd.append('title', title.trim());
        fd.append('groupLabel', groupLabel.trim());
        fd.append('membersText', membersText.trim());
        fd.append('note', note.trim());

        setUploadPct(0);
        await apiUpload<PresentationSubmissionSingleResponse>(`/api/presentations/${p.id}/submissions`, fd, {
          onProgress: (pct) => setUploadPct(pct),
        });
      }

      setPickedFile(null);
      setFeedback({
        ok: true,
        text: mine ? '已更新並覆蓋你的簡報！' : '簡報已成功上傳！',
      });
      onChanged();
    } catch (e) {
      const err = e as ApiError;
      setFeedback({ ok: false, text: err.message || '上傳失敗，請再試一次。' });
    } finally {
      setBusy(false);
      setUploadPct(null);
    }
  };

  const handleWithdraw = async () => {
    if (!mine || deleting) return;
    if (
      !(await confirm(
        '收回這份簡報？',
        '收回後會刪除目前上傳的簡報檔案或連結，在截止前隨時可以重新繳交。',
        '確認收回',
        true
      ))
    ) {
      return;
    }
    setDeleting(true);
    setFeedback(null);
    try {
      await api(`/api/presentations/${p.id}/submissions/${mine.id}`, { method: 'DELETE' });
      setFeedback({ ok: true, text: '已收回你的簡報。' });
      onChanged();
    } catch (e) {
      setFeedback({ ok: false, text: (e as Error).message });
    } finally {
      setDeleting(false);
    }
  };

  const isPdf = mine?.fileMime === 'application/pdf';

  return (
    <div className="slide-workspace">
      <div className="slide-workspace-head">
        <div className="slide-badges">
          {p.subject && <span className="badge tone-muted">{p.subject}</span>}
          <span className="badge tone-muted">{p.mode === 'group' ? '分組報告' : '個人報告'}</span>
          {p.status === 'closed' ? (
            <span className="badge tone-muted">{'已關閉'}</span>
          ) : isPastDue(p.dueAt) ? (
            <span className="badge tone-warn">{p.allowLate ? '已過截止（可補交）' : '已截止'}</span>
          ) : (
            <span className="badge tone-ok">{'開放繳交'}</span>
          )}
        </div>
        <h2 className="slide-workspace-title">{p.title}</h2>
        {p.description && <p className="slide-workspace-desc">{p.description}</p>}
        <p className="hint">
          {[
            p.presentationDate ? `報告日期：${p.presentationDate}` : '',
            p.dueAt ? `截止時間：${formatDateTimeTaipei(p.dueAt)}` : '無截止時間限制',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>

      {mine && (
        <div className="glass-inset slide-mine-box">
          <div className="slide-mine-head">
            <span className="badge tone-ok">
              {mine.presented ? '已上台報告' : '目前已繳交'}
            </span>
            <span className="hint">{`更新於 ${formatDateTimeTaipei(mine.updatedAt)}`}</span>
          </div>

          {p.mode === 'group' && (mine.groupLabel || mine.membersText) && (
            <p className="slide-mine-meta">
              <strong>{mine.groupLabel || '未填組別'}</strong>
              {mine.membersText ? ` · ${mine.membersText}` : ''}
            </p>
          )}
          {mine.title && <p className="slide-mine-meta">{`主題：${mine.title}`}</p>}

          {mine.submissionType === 'link' ? (
            <div className="slide-mine-file">
              <Icon name="link" />
              <div className="row-main">
                <span className="row-title">{detectLinkProvider(mine.linkUrl)}</span>
                <span className="row-sub">{mine.linkUrl}</span>
              </div>
              <a
                href={mine.linkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="button small-button"
              >
                <Icon name="external" />
                <span>{'開啟'}</span>
              </a>
            </div>
          ) : (
            <div className="slide-mine-file">
              <Icon name="file" />
              <div className="row-main">
                <span className="row-title">{mine.fileName}</span>
                <span className="row-sub">
                  {mine.fileCleared
                    ? '檔案已被管理員清理釋放空間（保留繳交紀錄）'
                    : formatBytes(mine.fileSize)}
                </span>
              </div>
              {mine.hasFile && (
                <div className="slide-mine-actions">
                  {isPdf && (
                    <a
                      href={slideFileUrl(p.id, mine.id, { inline: true })}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="button small-button"
                    >
                      <Icon name="play" />
                      <span>{'預覽'}</span>
                    </a>
                  )}
                  <a
                    href={slideFileUrl(p.id, mine.id, { raw: true })}
                    className="button small-button"
                  >
                    <Icon name="download" />
                    <span>{'下載'}</span>
                  </a>
                </div>
              )}
            </div>
          )}

          {mine.note && <p className="hint">{`備註：${mine.note}`}</p>}

          {canEdit && (
            <div className="button-row">
              <button
                type="button"
                className="button danger small-button"
                disabled={deleting}
                onClick={() => void handleWithdraw()}
              >
                <Icon name="trash" />
                <span>{deleting ? '收回中…' : '收回簡報'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!canEdit ? (
        <div className="inline-error" role="status">
          <Icon name="warning" />
          <span>{submitState.reason}</span>
        </div>
      ) : (
        <form
          className="admin-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
        >
          <div className="segmented" role="tablist" aria-label="繳交方式">
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'file'}
              onClick={() => {
                setKind('file');
                setFeedback(null);
              }}
            >
              <Icon name="upload" />
              <span>{'上傳檔案'}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kind === 'link'}
              onClick={() => {
                setKind('link');
                setFeedback(null);
              }}
            >
              <Icon name="link" />
              <span>{'雲端連結'}</span>
            </button>
          </div>

          {p.mode === 'group' && (
            <>
              <label className="field">
                <span className="field-label">{'組別名稱（必填）'}</span>
                <input
                  className="input"
                  value={groupLabel}
                  onChange={(e) => setGroupLabel(e.target.value)}
                  placeholder="例如：第 3 組"
                  maxLength={40}
                  required
                />
              </label>
              <label className="field">
                <span className="field-label">{'組員名單（選填）'}</span>
                <input
                  className="input"
                  value={membersText}
                  onChange={(e) => setMembersText(e.target.value)}
                  placeholder="例如：05 王小明、12 李小華"
                  maxLength={200}
                />
              </label>
            </>
          )}

          <label className="field">
            <span className="field-label">{'簡報主題 / 標題（選填）'}</span>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：再生能源與台灣電網轉型"
              maxLength={120}
            />
          </label>

          {kind === 'file' ? (
            <div
              className={`mo-dropzone${dragging ? ' is-drag' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                handleFilePick(e.dataTransfer.files);
              }}
            >
              {pickedFile ? (
                <div className="slide-picked-file">
                  <Icon name="file" />
                  <div className="row-main">
                    <span className="row-title">{pickedFile.name}</span>
                    <span className="row-sub">{formatBytes(pickedFile.size)}</span>
                  </div>
                  <button
                    type="button"
                    className="icon-button small"
                    onClick={() => setPickedFile(null)}
                    aria-label="移除選擇的檔案"
                  >
                    <Icon name="close" />
                  </button>
                </div>
              ) : (
                <p className="hint" style={{ textAlign: 'center', padding: '6px 0' }}>
                  {mine?.submissionType === 'file'
                    ? '拖曳或選擇新檔案以覆蓋目前簡報'
                    : '把 PPTX / PDF / KEY 檔案拖到這裡，或點下方選擇檔案'}
                </p>
              )}

              <label className="button wide">
                <Icon name="upload" />
                <span>{pickedFile ? '重新選擇檔案' : '選擇簡報檔案'}</span>
                <input
                  type="file"
                  accept={SLIDE_ACCEPT_ATTR}
                  className="visually-hidden"
                  onChange={(e) => {
                    handleFilePick(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              <p className="hint">
                {`支援 .pptx、.ppt、.pdf、.key、.odp，單檔上限 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB；檔案較大建議改貼雲端連結。`}
              </p>
              {fileError && <InlineError message={fileError} />}
            </div>
          ) : (
            <label className="field">
              <span className="field-label">
                <span>{'雲端簡報網址（Canva / Google 簡報 / OneDrive）'}</span>
                {linkUrl.trim().startsWith('https://') && (
                  <span className="field-count">{detectLinkProvider(linkUrl.trim())}</span>
                )}
              </span>
              <input
                className="input"
                type="url"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder="https://www.canva.com/design/... 或 https://docs.google.com/presentation/..."
                maxLength={1024}
                required
              />
              <span className="hint">{'請確認分享權限已設為「知道連結的使用者皆可檢視」，以免班級電腦打不開。'}</span>
            </label>
          )}

          <label className="field">
            <span className="field-label">{'給老師／管理員的備註（選填）'}</span>
            <input
              className="input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：第 4 頁有聲音，或使用特別字體建議開 PDF"
              maxLength={500}
            />
          </label>

          {busy && uploadPct !== null && (
            <div className="slides-upload-progress" role="status" aria-live="polite">
              <div className="slides-upload-progress-head">
                <span>{uploadPct >= 99 ? '伺服器處理中…' : '正在上傳簡報…'}</span>
                <strong>{`${uploadPct}%`}</strong>
              </div>
              <div className="meter" aria-hidden="true">
                <span style={{ width: `${uploadPct}%` }} />
              </div>
            </div>
          )}

          <button
            type="submit"
            className="button primary wide"
            disabled={
              busy ||
              !app.online ||
              (kind === 'file' && !pickedFile) ||
              (kind === 'link' && !linkUrl.trim()) ||
              (p.mode === 'group' && !groupLabel.trim())
            }
          >
            <Icon name={kind === 'file' ? 'upload' : 'link'} />
            <span>
              {busy
                ? uploadPct !== null
                  ? `上傳中 ${uploadPct}%…`
                  : '上傳處理中…'
                : mine
                  ? '更新並覆蓋簡報'
                  : kind === 'file'
                    ? '上傳簡報'
                    : '送出簡報連結'}
            </span>
          </button>

          <Note note={feedback} />
        </form>
      )}

      {sheet}
    </div>
  );
}

function QuickSlideUploadPanel({
  slides,
  onChanged,
}: {
  slides: QuickSlide[];
  onChanged: () => void;
}) {
  const app = useApp();
  const [kind, setKind] = useState<SlideSubmissionType>('file');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const { confirm, sheet } = useConfirm();

  const handleFilePick = (list: FileList | null) => {
    setFileError('');
    setFeedback(null);
    const file = list?.[0];
    if (!file) return;
    const err = validateSlideFile(file);
    if (err) {
      setFileError(err);
      return;
    }
    setPickedFile(file);
  };

  const handleSubmit = async () => {
    if (busy) return;
    setFeedback(null);
    setFileError('');
    setBusy(true);
    setUploadPct(null);
    try {
      if (kind === 'link') {
        const cleanUrl = linkUrl.trim();
        if (!cleanUrl) {
          setFeedback({ ok: false, text: '請貼上 https:// 開頭的簡報連結。' });
          setBusy(false);
          return;
        }
        await api<QuickSlideSingleResponse>('/api/quick-slides', {
          method: 'POST',
          body: {
            title: title.trim(),
            note: note.trim(),
            linkUrl: cleanUrl,
          },
        });
        setFeedback({ ok: true, text: '已送出簡報連結，班級電腦馬上就可以看到！' });
        setTitle('');
        setNote('');
        setLinkUrl('');
      } else {
        if (!pickedFile) {
          setFileError('請先選擇簡報檔案。');
          setBusy(false);
          return;
        }
        const fd = new FormData();
        fd.append('file', pickedFile);
        if (title.trim()) fd.append('title', title.trim());
        if (note.trim()) fd.append('note', note.trim());

        setUploadPct(0);
        await apiUpload<QuickSlideSingleResponse>('/api/quick-slides', fd, {
          onProgress: (pct) => setUploadPct(pct),
        });
        setFeedback({ ok: true, text: `「${pickedFile.name}」上傳完成！班級電腦會依上傳順序顯示。` });
        setPickedFile(null);
        setTitle('');
        setNote('');
      }
      onChanged();
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : (e as Error).message;
      setFeedback({ ok: false, text: msg });
    } finally {
      setBusy(false);
      setUploadPct(null);
    }
  };

  const handleDelete = async (slide: QuickSlide) => {
    if (deletingId !== null) return;
    const label = slide.title || slide.fileName || detectLinkProvider(slide.linkUrl);
    if (
      !(await confirm(
        `刪除「${label}」？`,
        '會移除這筆直接上傳的簡報與檔案，班級電腦上將不再顯示。',
        '確認刪除',
        true
      ))
    ) {
      return;
    }
    setDeletingId(slide.id);
    setFeedback(null);
    try {
      await api(`/api/quick-slides/${slide.id}`, { method: 'DELETE' });
      setFeedback({ ok: true, text: '已刪除該筆簡報。' });
      onChanged();
    } catch (e) {
      setFeedback({ ok: false, text: (e as Error).message });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="slide-workspace">
      <div className="slide-workspace-head">
        <div className="slide-badges">
          <span className="badge tone-ok">{'免指定報告'}</span>
          <span className="badge tone-muted">{'依上傳順序排序'}</span>
        </div>
        <h3 className="slide-workspace-title">{'直接上傳簡報'}</h3>
        <p className="slide-workspace-desc">
          {'不需選擇特定報告場次，直接上傳檔案或貼上雲端簡報連結，老師與班級電腦即可依上傳順序立刻打開。'}
        </p>
      </div>

      <form
        className="admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="segmented" role="tablist" aria-label="直接上傳方式">
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'file'}
            onClick={() => {
              setKind('file');
              setFeedback(null);
            }}
          >
            <Icon name="upload" />
            <span>{'上傳檔案'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'link'}
            onClick={() => {
              setKind('link');
              setFeedback(null);
            }}
          >
            <Icon name="link" />
            <span>{'雲端連結'}</span>
          </button>
        </div>

        <label className="field">
          <span className="field-label">{'簡報主題 / 標題（選填）'}</span>
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：第 2 組 歷史報告、臨時分享簡報"
            maxLength={120}
          />
        </label>

        {kind === 'file' ? (
          <div
            className={`mo-dropzone${dragging ? ' is-drag' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFilePick(e.dataTransfer.files);
            }}
          >
            {pickedFile ? (
              <div className="slide-picked-file">
                <Icon name="file" />
                <div className="row-main">
                  <span className="row-title">{pickedFile.name}</span>
                  <span className="row-sub">{formatBytes(pickedFile.size)}</span>
                </div>
                <button
                  type="button"
                  className="icon-button small"
                  onClick={() => setPickedFile(null)}
                  aria-label="移除選擇的檔案"
                >
                  <Icon name="close" />
                </button>
              </div>
            ) : (
              <p className="hint" style={{ textAlign: 'center', padding: '6px 0' }}>
                {'把 PPTX / PDF / KEY 檔案拖到這裡，或點下方選擇檔案'}
              </p>
            )}

            <label className="button wide">
              <Icon name="upload" />
              <span>{pickedFile ? '重新選擇檔案' : '選擇簡報檔案'}</span>
              <input
                type="file"
                accept={SLIDE_ACCEPT_ATTR}
                className="visually-hidden"
                onChange={(e) => {
                  handleFilePick(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <p className="hint">
              {`支援 .pptx、.ppt、.pdf、.key、.odp，單檔上限 ${Math.round(SLIDE_MAX_FILE_BYTES / (1024 * 1024))} MB；可重複上傳多份簡報。`}
            </p>
            {fileError && <InlineError message={fileError} />}
          </div>
        ) : (
          <label className="field">
            <span className="field-label">
              <span>{'雲端簡報網址（Canva / Google 簡報 / OneDrive）'}</span>
              {linkUrl.trim().startsWith('https://') && (
                <span className="field-count">{detectLinkProvider(linkUrl.trim())}</span>
              )}
            </span>
            <input
              className="input"
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://www.canva.com/design/... 或 https://docs.google.com/presentation/..."
              maxLength={1024}
              required
            />
            <span className="hint">{'請確認分享權限已設為「知道連結的使用者皆可檢視」。'}</span>
          </label>
        )}

        <label className="field">
          <span className="field-label">{'備註（選填）'}</span>
          <input
            className="input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：第 3 頁有影片"
            maxLength={500}
          />
        </label>

        {busy && uploadPct !== null && (
          <div className="slides-upload-progress" role="status" aria-live="polite">
            <div className="slides-upload-progress-head">
              <span>{uploadPct >= 99 ? '伺服器處理中…' : '正在上傳簡報…'}</span>
              <strong>{`${uploadPct}%`}</strong>
            </div>
            <div className="meter" aria-hidden="true">
              <span style={{ width: `${uploadPct}%` }} />
            </div>
          </div>
        )}

        <button
          type="submit"
          className="button primary wide"
          disabled={
            busy ||
            !app.online ||
            (kind === 'file' && !pickedFile) ||
            (kind === 'link' && !linkUrl.trim())
          }
        >
          <Icon name={kind === 'file' ? 'upload' : 'link'} />
          <span>
            {busy
              ? uploadPct !== null
                ? `上傳中 ${uploadPct}%…`
                : '上傳處理中…'
              : kind === 'file'
                ? '立即直接上傳'
                : '送出簡報連結'}
          </span>
        </button>

        <Note note={feedback} />
      </form>

      {slides.length > 0 && (
        <div className="slide-workspace">
          <p className="field-label">{`我已直接上傳的簡報（共 ${slides.length} 份）`}</p>
          <ul className="quick-my-list">
            {slides.map((slide, idx) => {
              const isPdf = slide.fileMime === 'application/pdf';
              return (
                <li key={slide.id} className="glass-inset slide-mine-box">
                  <div className="slide-mine-head">
                    <div className="slide-badges">
                      <span className="slide-order-badge">{`#${idx + 1}`}</span>
                      <span className={`badge ${slide.presented ? 'tone-ok' : 'tone-muted'}`}>
                        {slide.presented ? '已報告' : '已上傳'}
                      </span>
                    </div>
                    <span className="hint">{formatDateTimeTaipei(slide.createdAt)}</span>
                  </div>

                  {slide.title && <p className="slide-mine-meta">{`主題：${slide.title}`}</p>}

                  {slide.submissionType === 'link' ? (
                    <div className="slide-mine-file">
                      <Icon name="link" />
                      <div className="row-main">
                        <span className="row-title">{detectLinkProvider(slide.linkUrl)}</span>
                        <span className="row-sub">{slide.linkUrl}</span>
                      </div>
                      <a
                        href={slide.linkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="button small-button"
                      >
                        <Icon name="external" />
                        <span>{'開啟'}</span>
                      </a>
                    </div>
                  ) : (
                    <div className="slide-mine-file">
                      <Icon name="file" />
                      <div className="row-main">
                        <span className="row-title">{slide.fileName}</span>
                        <span className="row-sub">
                          {slide.fileCleared
                            ? '檔案已被管理員清理釋放空間'
                            : formatBytes(slide.fileSize)}
                        </span>
                      </div>
                      {slide.hasFile && (
                        <div className="slide-mine-actions">
                          {isPdf && (
                            <a
                              href={quickSlideFileUrl(slide.id, { inline: true })}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="button small-button"
                            >
                              <Icon name="play" />
                              <span>{'預覽'}</span>
                            </a>
                          )}
                          <a
                            href={quickSlideFileUrl(slide.id, { raw: true })}
                            className="button small-button"
                          >
                            <Icon name="download" />
                            <span>{'下載'}</span>
                          </a>
                        </div>
                      )}
                    </div>
                  )}

                  {slide.note && <p className="hint">{`備註：${slide.note}`}</p>}

                  <div className="button-row">
                    <button
                      type="button"
                      className="button danger small-button"
                      disabled={deletingId === slide.id}
                      onClick={() => void handleDelete(slide)}
                    >
                      <Icon name="trash" />
                      <span>{deletingId === slide.id ? '刪除中…' : '刪除'}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {sheet}
    </div>
  );
}
