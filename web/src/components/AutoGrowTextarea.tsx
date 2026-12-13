'use client';

import {
  forwardRef,
  type TextareaHTMLAttributes,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';

export interface AutoGrowTextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Optional explicit max height in px; otherwise uses computed CSS max-height. */
  maxHeight?: number;
}

const useIsoLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function resizeElement(el: HTMLTextAreaElement, maxHeightProp?: number) {
  // Skip while hidden (display: none -> scrollHeight is 0)
  if (el.offsetParent === null && el.clientWidth === 0) return;

  el.style.height = 'auto';
  const scrollH = el.scrollHeight;
  if (scrollH === 0) {
    el.style.height = '';
    return;
  }

  const cs = window.getComputedStyle(el);
  const borderY =
    cs.boxSizing === 'border-box'
      ? (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)
      : 0;
  const cssMax = parseFloat(cs.maxHeight);
  const limit =
    typeof maxHeightProp === 'number'
      ? maxHeightProp
      : Number.isFinite(cssMax)
        ? cssMax
        : Infinity;

  const needed = Math.ceil(scrollH + borderY);
  if (needed > limit) {
    el.style.height = `${limit}px`;
    el.style.overflowY = 'auto';
  } else {
    el.style.height = `${needed}px`;
    el.style.overflowY = 'hidden';
  }
}

export const AutoGrowTextarea = forwardRef<HTMLTextAreaElement, AutoGrowTextareaProps>(
  function AutoGrowTextarea({ maxHeight, value, onInput, rows = 1, ...rest }, forwardedRef) {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);

    const setRefs = useCallback(
      (node: HTMLTextAreaElement | null) => {
        innerRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    const sync = useCallback(() => {
      if (innerRef.current) {
        resizeElement(innerRef.current, maxHeight);
      }
    }, [maxHeight]);

    useIsoLayoutEffect(() => {
      sync();
    }, [value, sync]);

    useEffect(() => {
      const el = innerRef.current;
      if (!el || typeof ResizeObserver === 'undefined') return;
      let lastWidth = el.clientWidth;
      const ro = new ResizeObserver(() => {
        const w = el.clientWidth;
        if (w > 0 && w !== lastWidth) {
          lastWidth = w;
          resizeElement(el, maxHeight);
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    }, [maxHeight]);

    return (
      <textarea
        ref={setRefs}
        rows={rows}
        value={value}
        onInput={(e) => {
          resizeElement(e.currentTarget, maxHeight);
          onInput?.(e);
        }}
        {...rest}
      />
    );
  },
);
