'use client';

import { useEffect, useState } from 'react';
import { Mo } from './Scene';

export interface MoThinkingProps {
  /** Progressive status phrases rotated while waiting for Gemini. */
  steps?: readonly string[];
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
 * subtle skeleton shimmer lines, and a live elapsed timer.
 */
export function MoThinking({ steps = DEFAULT_STEPS }: MoThinkingProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);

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

  const currentStep = steps[stepIndex] ?? steps[steps.length - 1] ?? 'Mo 正在思考…';
  const showElapsed = elapsedMs >= 1200;

  return (
    <div className="mo-thinking" role="status" aria-live="polite" aria-busy="true">
      <div className="mo-thinking-head">
        <span className="mo-thinking-avatar" aria-hidden="true">
          <Mo thinking />
        </span>
        <div className="mo-thinking-copy">
          <div className="mo-thinking-title">
            <span>{'Mo 正在思考'}</span>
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
      </div>
      <div className="mo-thinking-lines" aria-hidden="true">
        <span className="mo-shimmer-line is-long" />
        <span className="mo-shimmer-line is-short" />
      </div>
    </div>
  );
}
