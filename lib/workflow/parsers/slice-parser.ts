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
