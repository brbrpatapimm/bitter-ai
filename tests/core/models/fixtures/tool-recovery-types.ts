export interface ToolRecoveryCase {
  name: string;
  ctx: Parameters<typeof import("@/lib/harness-iq").buildToolRecoveryHint>[0];
  expectNull?: boolean;
  mustMatch?: RegExp[];
  mustNotMatch?: RegExp[];
}
