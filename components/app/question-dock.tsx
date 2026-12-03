"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  MessageCircleQuestion,
  Send,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { press, springs } from "@/lib/motion";
import type { UserQuestionItem } from "@/lib/types";

interface QuestionDockProps {
  item: UserQuestionItem | null;
  disabled?: boolean;
  onSubmitAnswer: (formattedAnswer: string) => void;
  onDismiss: () => void;
}

function stripRecommendedTag(opt: string): { label: string; recommended: boolean } {
  const m = /\(recommended\)/i.test(opt);
  const label = opt.replace(/\s*\(recommended\)\s*/gi, " ").replace(/\s+/g, " ").trim();
  return { label, recommended: m };
}

export function QuestionDock({
  item,
  disabled,
  onSubmitAnswer,
  onDismiss,
}: QuestionDockProps) {
  const [stepIdx, setStepIdx] = React.useState(0);
  const [answers, setAnswers] = React.useState<Record<number, string[]>>({});
  const [otherOpen, setOtherOpen] = React.useState(false);
  const [otherDraft, setOtherDraft] = React.useState("");
  const otherInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    setStepIdx(0);
    setAnswers({});
    setOtherOpen(false);
    setOtherDraft("");
  }, [item?.id]);

  const questions = React.useMemo(() => item?.questions ?? [], [item?.questions]);
  const total = questions.length;
  const current = questions[stepIdx];
  const isSingleInstant = total === 1 && !current?.isMultiSelect;

  const formatAllAnswers = React.useCallback(
    (finalMap: Record<number, string[]>) => {
      if (questions.length === 1) {
        const picked = finalMap[0] ?? [];
        return picked.join(", ");
      }
      return questions
        .map((q, idx) => {
          const picked = finalMap[idx] ?? [];
          if (picked.length === 0) return null;
          return `${idx + 1}. ${q.question}\n→ ${picked.join(", ")}`;
        })
        .filter(Boolean)
        .join("\n\n");
    },
    [questions]
  );

  const handleSelectOption = React.useCallback(
    (optionRaw: string) => {
      if (!current || disabled) return;
      const { label } = stripRecommendedTag(optionRaw);

      if (isSingleInstant) {
        onSubmitAnswer(label);
        return;
      }

      setAnswers((prev) => {
        const curList = prev[stepIdx] ?? [];
        if (current.isMultiSelect) {
          const exists = curList.includes(label);
          const nextList = exists
            ? curList.filter((x) => x !== label)
            : [...curList, label];
          return { ...prev, [stepIdx]: nextList };
        }
        return { ...prev, [stepIdx]: [label] };
      });
    },
    [current, disabled, isSingleInstant, onSubmitAnswer, stepIdx]
  );

  const handleSubmitOther = React.useCallback(() => {
    const clean = otherDraft.trim();
    if (!clean || !current || disabled) return;

    if (isSingleInstant) {
      onSubmitAnswer(clean);
      return;
    }

    const nextMap: Record<number, string[]> = {
      ...answers,
      [stepIdx]: current.isMultiSelect
        ? [...(answers[stepIdx] ?? []), clean]
        : [clean],
    };
    setAnswers(nextMap);
    setOtherDraft("");
    setOtherOpen(false);

    if (stepIdx < total - 1) {
      setStepIdx((i) => i + 1);
    } else if (!current.isMultiSelect) {
      const text = formatAllAnswers(nextMap);
      if (text) onSubmitAnswer(text);
    }
  }, [answers, current, disabled, formatAllAnswers, isSingleInstant, onSubmitAnswer, otherDraft, stepIdx, total]);

  const handlePrimarySubmit = React.useCallback(() => {
    if (!current || disabled) return;
    if (stepIdx < total - 1) {
      setOtherOpen(false);
      setStepIdx((i) => i + 1);
      return;
    }
    const text = formatAllAnswers(answers);
    if (text.trim()) {
      onSubmitAnswer(text);
    }
  }, [answers, current, disabled, formatAllAnswers, onSubmitAnswer, stepIdx, total]);

  // Keyboard shortcuts (1-9 select, Enter submit/next, Esc dismiss) when user isn't typing in an input/textarea
  React.useEffect(() => {
    if (!item || !current || disabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingField =
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "INPUT" ||
        target?.isContentEditable;

      if (e.key === "Escape") {
        if (otherOpen) {
          e.preventDefault();
          setOtherOpen(false);
          return;
        }
        if (!isTypingField) {
          e.preventDefault();
          onDismiss();
        }
        return;
      }

      if (isTypingField) return;

      if (/^[1-9]$/.test(e.key)) {
        const num = Number(e.key);
        if (num <= current.options.length) {
          e.preventDefault();
          handleSelectOption(current.options[num - 1]);
        } else if (num === current.options.length + 1) {
          e.preventDefault();
          setOtherOpen(true);
          window.requestAnimationFrame(() => otherInputRef.current?.focus());
        }
      } else if (e.key === "Enter" && !isSingleInstant) {
        const hasCurrentAnswer = (answers[stepIdx]?.length ?? 0) > 0;
        if (hasCurrentAnswer) {
          e.preventDefault();
          handlePrimarySubmit();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    answers,
    current,
    disabled,
    handlePrimarySubmit,
    handleSelectOption,
    isSingleInstant,
    item,
    onDismiss,
    otherOpen,
    stepIdx,
  ]);

  if (!item || !current || item.status !== "pending") return null;

  const selectedForStep = answers[stepIdx] ?? [];
  const hasAnyAnswer = Object.values(answers).some((arr) => arr.length > 0);

  return (
    <AnimatePresence>
      <motion.div
        key={item.id}
        initial={{ opacity: 0, y: 10, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 6, scale: 0.99 }}
        transition={springs.smooth}
        className="mx-auto mb-2.5 max-w-[680px]"
      >
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-[var(--elevation-floating)]">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/30 px-3.5 py-2">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <MessageCircleQuestion className="size-3.5 shrink-0 stroke-[1.6] text-foreground" />
              <span className="font-medium text-foreground">
                {total > 1 ? `Question ${stepIdx + 1} of ${total}` : "Bitter AI asks"}
              </span>
              {current.isMultiSelect && (
                <span className="rounded border border-border bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  Multi-select
                </span>
              )}
              {isSingleInstant && (
                <span className="hidden text-[11px] text-muted-foreground sm:inline">
                  · Click an option or press 1–{current.options.length}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {total > 1 && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={stepIdx === 0}
                    onClick={() => {
                      setOtherOpen(false);
                      setStepIdx((i) => Math.max(0, i - 1));
                    }}
                    aria-label="Previous question"
                  >
                    <ChevronLeft className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={stepIdx === total - 1}
                    onClick={() => {
                      setOtherOpen(false);
                      setStepIdx((i) => Math.min(total - 1, i + 1));
                    }}
                    aria-label="Next question"
                  >
                    <ChevronRight className="size-3.5" />
                  </Button>
                </>
              )}
              <button
                type="button"
                onClick={onDismiss}
                title="Dismiss (Esc)"
                aria-label="Dismiss question"
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>

          {/* Question + Options */}
          <div className="space-y-2.5 px-3.5 py-3">
            <p className="text-[13.5px] leading-snug font-medium text-foreground">
              {current.question}
            </p>

            <div className="space-y-1.5">
              {current.options.map((rawOpt, optIdx) => {
                const { label, recommended } = stripRecommendedTag(rawOpt);
                const isSelected = selectedForStep.includes(label);
                return (
                  <motion.button
                    key={`${stepIdx}-${optIdx}`}
                    type="button"
                    {...press}
                    disabled={disabled}
                    onClick={() => handleSelectOption(rawOpt)}
                    className={cn(
                      "group flex w-full items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-left text-[13px] transition-colors duration-150 disabled:opacity-50",
                      isSelected
                        ? "border-foreground/40 bg-secondary text-foreground"
                        : "border-border bg-background/60 text-foreground hover:border-control-border-hover hover:bg-secondary/60"
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span
                        className={cn(
                          "flex size-5 shrink-0 items-center justify-center rounded-md border font-mono text-[11px] transition-colors",
                          isSelected
                            ? "border-foreground bg-foreground text-background"
                            : "border-border bg-card text-muted-foreground group-hover:border-control-border-hover group-hover:text-foreground"
                        )}
                      >
                        {isSelected ? (
                          <Check className="size-3 stroke-[2.2]" />
                        ) : (
                          optIdx + 1
                        )}
                      </span>
                      <span className="min-w-0 flex-1 leading-snug break-words [overflow-wrap:anywhere]">
                        {label}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {recommended && (
                        <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-text-secondary">
                          Recommended
                        </span>
                      )}
                      {isSingleInstant && (
                        <ArrowRight className="size-3.5 text-muted-foreground opacity-0 transition-all duration-150 group-hover:translate-x-0.5 group-hover:opacity-100" />
                      )}
                    </div>
                  </motion.button>
                );
              })}

              {/* "Other..." custom answer row */}
              {!otherOpen ? (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setOtherOpen(true);
                    window.requestAnimationFrame(() => otherInputRef.current?.focus());
                  }}
                  className="group flex w-full items-center gap-2.5 rounded-lg border border-dashed border-border bg-transparent px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:border-control-border-hover hover:bg-secondary/40 hover:text-foreground"
                >
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-card font-mono text-[11px] text-muted-foreground">
                    {current.options.length + 1}
                  </span>
                  <span>Other... (type custom answer)</span>
                </button>
              ) : (
                <div className="flex items-center gap-1.5 rounded-lg border border-foreground/30 bg-background px-2.5 py-1.5">
                  <input
                    ref={otherInputRef}
                    data-bare-focus="true"
                    value={otherDraft}
                    onChange={(e) => setOtherDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleSubmitOther();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setOtherOpen(false);
                      }
                    }}
                    placeholder="Type your answer..."
                    className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                  <Button
                    type="button"
                    size="xs"
                    disabled={!otherDraft.trim() || disabled}
                    onClick={handleSubmitOther}
                    className="h-6 gap-1 px-2 text-[11px]"
                  >
                    <Send className="size-3" />
                    <span>{isSingleInstant ? "Send" : "Add"}</span>
                  </Button>
                </div>
              )}
            </div>

            {/* Footer bar for multi-select or multi-question sets */}
            {!isSingleInstant && (
              <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
                <span className="text-[11px] text-muted-foreground">
                  {selectedForStep.length > 0
                    ? `${selectedForStep.length} selected`
                    : "Choose an option to continue"}
                </span>
                <Button
                  type="button"
                  size="xs"
                  disabled={disabled || (stepIdx === total - 1 ? !hasAnyAnswer : selectedForStep.length === 0)}
                  onClick={handlePrimarySubmit}
                  className="h-7 gap-1.5 px-3 text-xs"
                >
                  <span>{stepIdx < total - 1 ? "Next" : "Submit answers"}</span>
                  <ArrowRight className="size-3.5" />
                </Button>
              </div>
            )}
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
