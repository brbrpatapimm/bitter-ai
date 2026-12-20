import type OpenAI from "openai";

export function buildFastSemanticSummarizer(opts: {
  modelId: string;
  getClient: (modelId: string) => { client: OpenAI; upstreamModel: string };
  signal?: AbortSignal;
  timeoutMs?: number;
}): (transcriptText: string, deterministicDraft: string) => Promise<string | null> {
  return async (transcriptText, deterministicDraft) => {
    const { client, upstreamModel } = opts.getClient(opts.modelId);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.min(Math.max(opts.timeoutMs ?? 10_000, 4_000), 18_000));
    const onParentAbort = () => ac.abort();
    opts.signal?.addEventListener("abort", onParentAbort, { once: true });
    try {
      const resp = await client.chat.completions.create(
        {
          model: upstreamModel,
          temperature: 0.1,
          max_tokens: 900,
          messages: [
            {
              role: "system",
              content:
                'You are a precision technical context compactor for an AI coding agent. Condense the earlier session into EXACTLY these 6 compact XML sections inside <context_summary tier="semantic-llm">: <goal>, <confirmed_findings> (exact path:line facts), <files_edited>, <failed_hypotheses> (dead ends — DO NOT RETRY), <active_errors>, and <next_action>. Preserve concrete file paths, line numbers, symbols, and error messages verbatim. Be ultra-terse (<1,800 chars total).',
            },
            {
              role: "user",
              content: `Deterministic baseline facts:\n${deterministicDraft}\n\nEarlier step transcript:\n${transcriptText}`,
            },
          ],
        },
        { signal: ac.signal }
      );
      return resp.choices?.[0]?.message?.content?.trim() || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onParentAbort);
    }
  };
}
