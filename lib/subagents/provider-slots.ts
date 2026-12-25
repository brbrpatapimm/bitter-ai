import "server-only";
import { getProviderConcurrencyLimit, getProviderIdFromModel } from "./routing";

type Slot = { active: number; queue: Set<() => void> };
// Shared by sub-agent groups in this runtime. A fallback reserves its own
// provider, never a slot on the provider from the previous attempt.
const slots = new Map<string, Slot>();

export async function reserveProviderRequest(model: string, signal: AbortSignal): Promise<() => void> {
  signal.throwIfAborted();
  const id = getProviderIdFromModel(model);
  const slot: Slot = slots.get(id) ?? { active: 0, queue: new Set() };
  slots.set(id, slot);
  if (slot.active < getProviderConcurrencyLimit(model)) {
    slot.active++;
  } else {
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        slot.queue.delete(grant);
        reject(signal.reason ?? new Error("Sub-agent request aborted in queue"));
      };
      const grant = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      slot.queue.add(grant);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = slot.queue.values().next().value;
    if (next) {
      slot.queue.delete(next);
      next(); // Transfer the reservation without a window for another caller.
    } else if (--slot.active === 0) {
      slots.delete(id);
    }
  };
}
