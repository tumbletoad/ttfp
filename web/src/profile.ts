// The CPU side's stages with `profile` in the address: `performance.now()` around the
// work of each, nested as the calls nest, so each stage can be checked against the span
// it runs in. Without `profile` there is nothing to call.

/** A CPU stage over a record: its spans' times, ms, and what its children took of them. */
export interface CpuStage {
  name: string;
  /** The stages it ran inside, `null` for the top. */
  parents: (string | null)[];
  runs: number;
  totalMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  /** The time of the stages inside it, and the runs in which they took longer than it did. */
  childMs: number;
  over: number;
}

interface Stats {
  ms: number[];
  child: number;
  over: number;
  parents: Set<string | null>;
}

export class CpuSpans {
  private readonly stack: { name: string; t: number; child: number }[] = [];
  private readonly stats = new Map<string, Stats>();
  /** Spans closed before the first frame, as `name`, ms and the span it ran in, and when the first frame's GPU work was done. */
  readonly startup: { name: string; ms: number; parent: string | null }[] = [];
  /** Before the first frame, spans go to `startup`; after it, to the stats only while a record runs. */
  private phase: 'startup' | 'idle' | 'recording' = 'startup';

  open(name: string): void {
    this.stack.push({ name, t: performance.now(), child: 0 });
  }

  close(): void {
    const s = this.stack.pop();
    if (!s) return;
    const ms = performance.now() - s.t;
    const parent = this.stack[this.stack.length - 1];
    if (parent) parent.child += ms;
    if (this.phase === 'startup') {
      this.startup.push({ name: s.name, ms, parent: parent?.name ?? null });
      return;
    }
    if (this.phase === 'idle') return;
    let st = this.stats.get(s.name);
    if (!st) {
      st = { ms: [], child: 0, over: 0, parents: new Set() };
      this.stats.set(s.name, st);
    }
    st.ms.push(ms);
    st.child += s.child;
    if (s.child > ms) st.over++;
    st.parents.add(parent?.name ?? null);
  }

  /** The page's start is over: spans from now on count only inside a record. */
  started(): void {
    if (this.phase === 'startup') this.phase = 'idle';
  }

  /** A record's first frame: counts afresh. */
  begin(): void {
    this.phase = 'recording';
    this.stats.clear();
  }

  /** A record's end: the stages as they stand, and no more counting until the next. */
  end(): CpuStage[] {
    const stages = this.summary();
    this.phase = 'idle';
    this.stats.clear();
    return stages;
  }

  private summary(): CpuStage[] {
    return [...this.stats].map(([name, st]) => ({ name, parents: [...st.parents], runs: st.ms.length, childMs: st.child, over: st.over, ...spread(st.ms) }));
  }
}

/** Total, mean, median, 95th percentile and most of `ms`. */
export function spread(ms: number[]): { totalMs: number; meanMs: number; p50Ms: number; p95Ms: number; maxMs: number } {
  const s = ms.slice().sort((a, b) => a - b);
  const total = s.reduce((a, b) => a + b, 0);
  const at = (p: number): number => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN;
  return { totalMs: total, meanMs: s.length ? total / s.length : NaN, p50Ms: at(0.5), p95Ms: at(0.95), maxMs: s[s.length - 1] ?? NaN };
}

/** The CPU stages, when the address has `profile`. */
export const cpu: CpuSpans | undefined = new URLSearchParams(globalThis.location?.search ?? '').has('profile') ? new CpuSpans() : undefined;
