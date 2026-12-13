'use client';

import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { AutoGrowTextarea } from '@/components/AutoGrowTextarea';
import type { RecipeChatMessage } from '@/lib/types';

interface RecipeChatPanelProps {
  recipeId: number;
  projectId?: string | null;
  isOpen: boolean;
  hasAdjustment: boolean;
  hasNotes: boolean;
  messages: RecipeChatMessage[];
  loading: boolean;
  onMessagesChange: (updater: (prev: RecipeChatMessage[]) => RecipeChatMessage[]) => void;
  onBackToRecipe: () => void;
  onToast: (msg: string) => void;
}

const STARTERS = [
  "My result didn't turn out right — help me diagnose it",
  'What are the most common mistakes with this recipe?',
  'What can I substitute or prep ahead?',
];

function renderInline(text: string): ReactNode {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<Fragment key={key++}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={key++} className="rc-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(<Fragment key={key++}>{text.slice(lastIndex)}</Fragment>);
  }
  return parts.length > 0 ? parts : text;
}

function renderMarkdown(raw: string): ReactNode {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      blocks.push(
        <div key={key++} className="rc-md-heading">
          {renderInline(headingMatch[1].trim())}
        </div>,
      );
      i++;
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*•]\s+/, '');
        items.push(<li key={items.length}>{renderInline(content)}</li>);
        i++;
      }
      blocks.push(
        <ul key={key++} className="rc-md-list">
          {items}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+[.)]\s+/, '');
        items.push(<li key={items.length}>{renderInline(content)}</li>);
        i++;
      }
      blocks.push(
        <ol key={key++} className="rc-md-list is-ordered">
          {items}
        </ol>,
      );
      continue;
    }

    // Paragraph (join consecutive plain lines until blank or list/heading)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key++} className="rc-md-p">
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return blocks;
}

export function RecipeChatPanel({
  recipeId,
  projectId = null,
  isOpen,
  hasAdjustment,
  hasNotes,
  messages,
  loading,
  onMessagesChange,
  onBackToRecipe,
  onToast,
}: RecipeChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Scroll to bottom when opened or as messages/tokens arrive
  useEffect(() => {
    if (!isOpen) return;
    const sc = scrollRef.current;
    if (sc) {
      requestAnimationFrame(() => {
        sc.scrollTop = sc.scrollHeight;
      });
    }
  }, [isOpen, messages.length, streamText, sending]);

  // Focus input on open (on desktop always, on mobile only when starting fresh so saved replies remain readable)
  useEffect(() => {
    if (!isOpen) return;
    const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 860;
    if (isDesktop || messages.length === 0) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen]);

  async function sendMessage(raw: string) {
    const text = raw.trim();
    if (!text || sending || clearing) return;

    setDraft('');
    setChatError(null);
    setSending(true);
    setStreamText('');

    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;

    const tempUserId = `opt-${Date.now()}`;
    const optimisticUser: RecipeChatMessage = {
      id: tempUserId,
      recipeId,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    };
    onMessagesChange((prev) => [...prev, optimisticUser]);

    try {
      const res = await fetch(`/api/recipes/${recipeId}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          ...(projectId ? { projectId } : {}),
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || 'Could not reach recipe chat');
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let currentEvent = '';
      let receivedDone = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const payloadStr = line.slice(5).trim();
            if (!payloadStr) continue;
            try {
              const data = JSON.parse(payloadStr);
              if (currentEvent === 'token') {
                setStreamText((prev) => prev + (data.delta || ''));
              } else if (currentEvent === 'done') {
                receivedDone = true;
                onMessagesChange((prev) => {
                  const replaced = prev.map((m) =>
                    m.id === tempUserId && data.userMessage ? data.userMessage : m,
                  );
                  return data.assistantMessage
                    ? [...replaced, data.assistantMessage]
                    : replaced;
                });
                setStreamText('');
              } else if (currentEvent === 'error') {
                setChatError(data.error || 'Chat error');
              }
            } catch {
              // ignore partial SSE JSON
            }
          }
        }
      }

      if (!receivedDone && !controller.signal.aborted) {
        setChatError((prev) => prev || 'Response ended unexpectedly — try sending again');
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'Chat failed';
        setChatError(msg);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSending(false);
        setStreamText('');
      }
    }
  }

  async function clearContext() {
    if (clearing || (messages.length === 0 && !sending)) return;
    setClearing(true);
    setChatError(null);
    abortRef.current?.abort();
    abortRef.current = null;
    setSending(false);
    setStreamText('');

    try {
      const res = await fetch(`/api/recipes/${recipeId}/chat`, { method: 'DELETE' });
      if (!res.ok) {
        throw new Error('Could not clear context');
      }
      onMessagesChange(() => []);
      onToast('Chat context cleared');
      requestAnimationFrame(() => inputRef.current?.focus());
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not clear context');
    } finally {
      setClearing(false);
    }
  }

  const contextParts = [
    'ingredients & method',
    hasAdjustment ? 'project adjustment' : null,
    hasNotes ? 'your notes' : null,
  ].filter(Boolean);

  return (
    <div
      className={`recipe-chat-pane ${isOpen ? '' : 'is-hidden'}`}
      aria-hidden={!isOpen || undefined}
    >
      <div className="recipe-chat-bar">
        <button type="button" className="back-btn" onClick={onBackToRecipe}>
          ← Recipe
        </button>
        <button
          type="button"
          className="link-btn is-muted-danger"
          disabled={clearing || (messages.length === 0 && !sending)}
          onClick={clearContext}
          title="Clear saved chat history for this recipe"
        >
          {clearing ? 'Clearing…' : 'Clear context'}
        </button>
      </div>

      <div className="recipe-chat-scroll" ref={scrollRef}>
        {loading && messages.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="skel" style={{ height: 42, width: '70%', alignSelf: 'flex-end' }} />
            <div className="skel" style={{ height: 68, width: '88%' }} />
          </div>
        ) : messages.length === 0 && !sending ? (
          <div className="recipe-chat-empty">
            <div className="h2">Talk through this recipe</div>
            <p className="recipe-chat-sub">
              Has full context ({contextParts.join(', ')}). Saves your chat here until you press
              Clear context.
            </p>
            <div className="starter-list">
              {STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="starter-btn"
                  onClick={() => sendMessage(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="msg user">
                  {m.content}
                </div>
              ) : (
                <div key={m.id} className="msg assistant">
                  <div className="rc-md">{renderMarkdown(m.content)}</div>
                </div>
              ),
            )}

            {sending && (
              <div className="msg assistant">
                {!streamText ? (
                  <div className="tool-status">
                    <span className="tool-status-dot" />
                    <span>Thinking…</span>
                  </div>
                ) : (
                  <div className="rc-md">{renderMarkdown(streamText)}</div>
                )}
              </div>
            )}
          </>
        )}

        {chatError && <div className="recipe-chat-error">{chatError}</div>}
      </div>

      <div className="composer recipe-chat-composer">
        <AutoGrowTextarea
          ref={inputRef}
          className="composer-input"
          rows={1}
          placeholder="Ask about this recipe…"
          value={draft}
          disabled={clearing}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage(draft);
            }
          }}
        />
        <button
          type="button"
          className="composer-send"
          disabled={sending || clearing || !draft.trim()}
          onClick={() => sendMessage(draft)}
        >
          {sending ? '…' : 'Send'}
        </button>
      </div>
    </div>
  );
}
