import { monotonicNow } from "./clock";
import type { ClientConfig, RetryOptions } from "../client/config";

interface RetryBudget {
  deposit(): void;
  tryWithdraw(): boolean;
}
const budgets = new WeakMap<ClientConfig, RetryBudget>();

/** A client-owned Finagle token budget. Both credits and debits expire lazily. */
export function retryBudgetFor(config: ClientConfig): RetryBudget {
  const existing = budgets.get(config);
  if (existing !== undefined) return existing;
  const budget = createBudget(config.retry?.budget);
  budgets.set(config, budget);
  return budget;
}
function createBudget(option: RetryOptions["budget"]): RetryBudget {
  if (option === false) return { deposit() {}, tryWithdraw: () => true };
  const {
    percentCanRetry: percent = 0.2,
    minRetriesPerSecond: minimum = 10,
    ttlMs: ttl = 10000,
  } = option ?? {};
  const deposit = percent === 0 ? 0 : 1000;
  const withdrawal =
    percent === 0 ? 1 : Math.min(0x7fffffff, Math.floor(1000 / percent));
  const reserve = minimum * Math.floor(ttl / 1000) * withdrawal;
  const sliceMs = ttl / 10;
  // 10-slot circular ring buffer keeps steady-state deposit/withdraw O(1) without Map iteration.
  const view = new DataView(new ArrayBuffer(80));
  let lastSlice = -1;
  let runningDelta = 0;
  function update(amount: number, withdraw: boolean): boolean {
    const slice = Math.floor(monotonicNow() / sliceMs);
    if (lastSlice < 0) {
      lastSlice = slice;
    } else if (slice > lastSlice) {
      const advance = slice - lastSlice;
      if (advance >= 10) {
        for (let i = 0; i < 10; i += 1) view.setFloat64(i * 8, 0);
        runningDelta = 0;
      } else {
        for (let step = 1; step <= advance; step += 1) {
          const offset = ((lastSlice + step) % 10) * 8;
          runningDelta -= view.getFloat64(offset);
          view.setFloat64(offset, 0);
        }
      }
      lastSlice = slice;
    }
    if (withdraw && reserve + runningDelta < withdrawal) return false;
    const currentOffset = (slice % 10) * 8;
    view.setFloat64(currentOffset, view.getFloat64(currentOffset) + amount);
    runningDelta += amount;
    return true;
  }
  return {
    deposit() {
      update(deposit, false);
    },
    tryWithdraw: () => update(-withdrawal, true),
  };
}
