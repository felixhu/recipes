'use client';

import { useEffect, useState } from 'react';
import { IC } from '@/components/Icons';
import type { ProjectItem } from '@/lib/types';

interface ShareProjectSheetProps {
  project: ProjectItem;
  onProjectsRefresh: (projects: ProjectItem[]) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function ShareProjectSheet({
  project,
  onProjectsRefresh,
  onClose,
  onToast,
}: ShareProjectSheetProps) {
  const [token, setToken] = useState<string | null>(project.shareToken);
  const [busy, setBusy] = useState<'create' | 'rotate' | 'revoke' | null>(null);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState('');
  const [canNativeShare, setCanNativeShare] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
    setCanNativeShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  useEffect(() => {
    setToken(project.shareToken);
  }, [project.shareToken]);

  // Automatically create a share link if this project doesn't have one yet
  useEffect(() => {
    if (project.shareToken) return;
    let cancelled = false;
    setBusy('create');
    fetch(`/api/projects/${encodeURIComponent(project.id)}/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rotate: false }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (typeof data.shareToken === 'string') setToken(data.shareToken);
        if (Array.isArray(data.projects)) onProjectsRefresh(data.projects);
      })
      .catch(() => {
        if (!cancelled) onToast('Could not create share link');
      })
      .finally(() => {
        if (!cancelled) setBusy(null);
      });

    return () => {
      cancelled = true;
    };
  }, [project.id, project.shareToken, onProjectsRefresh, onToast]);

  const shareUrl = token ? `${origin}/share/${token}` : '';

  async function handleCopy() {
    if (!shareUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      onToast('Share link copied');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast('Could not copy link');
    }
  }

  async function handleNativeShare() {
    if (!shareUrl || !navigator.share) return;
    try {
      await navigator.share({
        title: `${project.title} · Kitchen`,
        text: `Shopping list & cooking timesheet for ${project.title}`,
        url: shareUrl,
      });
    } catch {
      // user cancelled share sheet
    }
  }

  async function handleRotate() {
    if (busy) return;
    setBusy('rotate');
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rotate: true }),
      });
      if (res.ok) {
        const data = await res.json();
        if (typeof data.shareToken === 'string') setToken(data.shareToken);
        if (Array.isArray(data.projects)) onProjectsRefresh(data.projects);
        setCopied(false);
        onToast('Share link reset');
      } else {
        onToast('Could not reset link');
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleRevoke() {
    if (busy) return;
    setBusy('revoke');
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/share`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const data = await res.json();
        setToken(null);
        if (Array.isArray(data.projects)) onProjectsRefresh(data.projects);
        onToast('Share link revoked');
        onClose();
      } else {
        onToast('Could not revoke link');
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="sheet-root">
      <div className="sheet-dim" onClick={onClose} />
      <div className="sheet as-drawer">
        <div className="sheet-grip" onClick={onClose}>
          <div />
        </div>
        <div className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <div className="kicker">Share project</div>
            <div className="h2" style={{ marginTop: 2 }}>
              {project.title}
            </div>
          </div>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
            {IC.close}
          </button>
        </div>

        <div className="sheet-body">
          <p className="share-lead">
            Anyone with this link can open just this project&apos;s <strong>Shopping</strong> and{' '}
            <strong>Cook</strong> tabs without signing in.
          </p>

          {busy === 'create' && !token ? (
            <div className="skel" style={{ height: 48, marginTop: 14 }} />
          ) : token ? (
            <>
              <div className="share-url-box">
                <input
                  className="share-url-input"
                  value={shareUrl}
                  readOnly
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label="Share link"
                />
              </div>

              <div className="share-primary-actions">
                <button
                  type="button"
                  className="btn-small primary"
                  style={{ padding: '9px 14px', fontSize: 11.5 }}
                  onClick={handleCopy}
                  disabled={busy !== null}
                >
                  {copied ? IC.check : IC.copy}
                  <span>{copied ? 'Copied' : 'Copy link'}</span>
                </button>

                {canNativeShare && (
                  <button
                    type="button"
                    className="btn-small"
                    style={{ padding: '9px 14px', fontSize: 11.5 }}
                    onClick={handleNativeShare}
                    disabled={busy !== null}
                  >
                    {IC.share}
                    <span>Share…</span>
                  </button>
                )}

                <a
                  href={`/share/${encodeURIComponent(token)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="link-btn"
                  style={{ marginLeft: 'auto' }}
                >
                  Preview ↗
                </a>
              </div>

              <ul className="share-notes">
                <li>Shopping checkoffs, added items, and cook step progress sync live with your project.</li>
                <li>Kitchen timers stay local to each viewer&apos;s device.</li>
                <li>Other projects, planning chat, and your personal recipe notes stay private.</li>
              </ul>

              <div className="share-manage">
                <div className="kicker" style={{ marginBottom: 10 }}>
                  Link access
                </div>
                <div className="share-manage-row">
                  <button
                    type="button"
                    className="btn-small"
                    onClick={handleRotate}
                    disabled={busy !== null}
                  >
                    {IC.refresh}
                    <span>{busy === 'rotate' ? 'Resetting…' : 'Reset link'}</span>
                  </button>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={handleRevoke}
                    disabled={busy !== null}
                  >
                    {busy === 'revoke' ? 'Revoking…' : 'Revoke link'}
                  </button>
                </div>
                <div className="card-meta" style={{ marginTop: 8 }}>
                  Resetting generates a new URL and immediately invalidates the previous link.
                </div>
              </div>
            </>
          ) : (
            <div className="empty-msg">Could not create a share link. Please try again.</div>
          )}
        </div>
      </div>
    </div>
  );
}
