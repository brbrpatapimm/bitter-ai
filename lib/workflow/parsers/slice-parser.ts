import { validateTaskPlanItems } from "@/lib/workflow/task-plan";

export interface ValidatedSliceSpec {
  id: string;
  role: string;
  dependsOn: string[];
  files: string[];
  prompt: string;
}

export function parseValidatedSliceSpecs(
  rawText: string,
  fallbackPrompt: string
): { ok: boolean; slices: ValidatedSliceSpec[]; errors: string[] } {
  const clean = (rawText || "").trim();
  const jsonMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(clean);
  const unclosedFence = !jsonMatch && /```(?:json)?\s*[\s\S]*$/i.test(clean);
  if (unclosedFence) {
    return {
      ok: false,
      slices: [],
      errors: ["Truncated or unclosed JSON slice plan block; refusing unsafe partial dispatch."],
    };
  }
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]) as {
        slices?: Array<{
          id?: string;
          role?: string;
          dependsOn?: string[];
          files?: string[];
          prompt?: string;
        }>;
      };
      if (parsed && Array.isArray(parsed.slices) && parsed.slices.length > 0) {
        const slices: ValidatedSliceSpec[] = parsed.slices.slice(0, 6).map((s, idx) => ({
          id: String(s.id ?? `slice-${idx + 1}`).trim(),
          role: String(s.role ?? `Slice Coder ${idx + 1}`).trim(),
          dependsOn: Array.isArray(s.dependsOn)
            ? s.dependsOn.map((d) => String(d).trim()).filter(Boolean)
            : [],
          files: Array.isArray(s.files)
            ? s.files.map((f) => String(f).trim()).filter(Boolean)
            : [],
          prompt: String(s.prompt ?? "").trim(),
        }));
        const validation = validateTaskPlanItems(
          slices.map((s) => ({ id: s.id, goal: s.prompt, dependsOn: s.dependsOn }))
        );
        if (!validation.valid) {
          return { ok: false, slices: [], errors: validation.errors };
        }
        return { ok: true, slices, errors: [] };
      }
      if (parsed && "slices" in parsed) {
        return {
          ok: false,
          slices: [],
          errors: ["Slice plan JSON contains an empty or invalid 'slices' array."],
        };
      }
    } catch {
      return {
        ok: false,
        slices: [],
        errors: ["Malformed JSON in slice plan block; refusing fallback dispatch."],
      };
    }
  }
  return {
    ok: true,
    slices: [
      {
        id: "slice-1",
        role: "Primary Slice Coder",
        dependsOn: [],
        files: [],
        prompt: fallbackPrompt,
      },
    ],
    errors: [],
  };
}

export function parseParallelSliceSpecs(
  rawText: string,
  fallbackPrompt: string
): Array<{ role: string; prompt: string }> {
  const jsonMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText || "");
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[1]) as {
        slices?: Array<{ role?: string; prompt?: string; files?: string[] }>;
      };
      if (parsed && Array.isArray(parsed.slices)) {
        const specs = parsed.slices
          .map((s, idx) => ({
            role: String(s.role ?? `Slice Coder ${idx + 1}`).trim(),
            prompt: [
              String(s.prompt ?? "").trim(),
              Array.isArray(s.files) && s.files.length > 0
                ? `Owned files (do not touch other slices): ${s.files.join(", ")}`
                : "",
            ]
              .filter(Boolean)
              .join("\n"),
          }))
          .filter((s) => s.prompt.length > 0)
          .slice(0, 4);
        if (specs.length > 0) return specs;
      }
    } catch {
      // Fallback below
    }
  }
  return [
    {
      role: "Primary Slice Coder",
      prompt: fallbackPrompt,
    },
  ];
}
