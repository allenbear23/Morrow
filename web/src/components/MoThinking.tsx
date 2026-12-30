'use client';

import { useEffect, useRef, useState } from 'react';
import { Mo } from './Scene';

export interface MoThinkingProps {
  /** Heading shown next to the animated dots. */
  title?: string;
  /** Progressive status phrases rotated while waiting for Gemini. */
  steps?: readonly string[];
  /** Live streamed thought summary from Gemini when available. */
  thoughts?: string;
  /** Optional cancel handler to abort an in-flight AI request. */
  onCancel?: () => void;
}

const DEFAULT_STEPS = [
  '正在閱讀你的內容…',
  '正在比對課表與 Google Classroom 資料…',
  '正在整理回覆與待辦事項…',
  '快好了，正在確認細節…',
] as const;

/**
 * Animated Apple-HIG thinking indicator for Mo AI requests:
 * breathing Mo sun icon, bouncing dots, progressive status phrases,
 * live streaming thought summary (or shimmer lines before thoughts arrive),
 * and a live elapsed timer.
 */
export function MoThinking({
  title = 'Mo 正在思考',
  steps = DEFAULT_STEPS,
  thoughts = '',
  onCancel,
}: MoThinkingProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const streamRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const ms = Date.now() - startedAt;
      setElapsedMs(ms);
      if (ms >= 6500) setStepIndex(Math.min(3, steps.length - 1));
      else if (ms >= 3500) setStepIndex(Math.min(2, steps.length - 1));
      else if (ms >= 1500) setStepIndex(Math.min(1, steps.length - 1));
      else setStepIndex(0);
    }, 200);
    return () => window.clearInterval(timer);
  }, [steps]);

  const trimmedThoughts = thoughts.trim();
  useEffect(() => {
    const el = streamRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [trimmedThoughts]);

  const currentStep = steps[stepIndex] ?? steps[steps.length - 1] ?? 'Mo 正在思考…';
  const showElapsed = elapsedMs >= 1200;

  return (
    <div className="mo-thinking" role="status" aria-live="polite" aria-busy="true">
      <div className="mo-thinking-head">
        <span className="mo-thinking-avatar" aria-hidden="true">
          <Mo mood="thinking" />
        </span>
        <div className="mo-thinking-copy">
          <div className="mo-thinking-title">
            <span>{title}</span>
            <span className="mo-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
          <span key={stepIndex} className="mo-thinking-step">
            {currentStep}
          </span>
        </div>
        {showElapsed && (
          <span className="mo-thinking-time" aria-hidden="true">
            {`${(elapsedMs / 1000).toFixed(1)}s`}
          </span>
        )}
        {onCancel && (
          <button type="button" className="link-button" onClick={onCancel}>
            {'取消'}
          </button>
        )}
      </div>
      {trimmedThoughts ? (
        <div ref={streamRef} className="mo-thinking-stream">
          {trimmedThoughts}
        </div>
      ) : (
        <div className="mo-thinking-lines" aria-hidden="true">
          <span className="mo-shimmer-line is-long" />
          <span className="mo-shimmer-line is-short" />
        </div>
      )}
    </div>
  );
}
