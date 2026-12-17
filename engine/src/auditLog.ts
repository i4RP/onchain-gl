import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** JSON with recursively sorted keys; bigints as decimal strings. Same input => same bytes. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(sortValue(v));
}

function sortValue(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.map(sortValue);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) out[k] = sortValue((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

export interface AuditSink {
  write(line: string, tsMs: number): void;
}

/** Appends to `<dir>/audit-YYYY-MM-DD.jsonl` (UTC date of the record). Synchronous: a record is on disk before the response leaves. */
export class FileSink implements AuditSink {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }
  write(line: string, tsMs: number) {
    const day = new Date(tsMs).toISOString().slice(0, 10);
    appendFileSync(join(this.dir, `audit-${day}.jsonl`), line + '\n');
  }
}

export class MemorySink implements AuditSink {
  readonly lines: string[] = [];
  write(line: string) { this.lines.push(line); }
  records(): Record<string, unknown>[] { return this.lines.map((l) => JSON.parse(l) as Record<string, unknown>); }
}

/**
 * Deterministic audit trail: every record carries the complete inputs (tick snapshots,
 * guard verdicts, order) and outputs (settlement, signature), so a verifier — or an
 * enclave re-running the same code — can reproduce each line byte for byte.
 */
export class AuditLog {
  constructor(private readonly sink: AuditSink) {}
  /** `ts` is the logical event time (t_order / t_settle / transition time), never wall-clock "now". */
  record(type: string, ts: number, data: Record<string, unknown>) {
    try {
      this.sink.write(canonicalJson({ ...data, ts, type }), ts);
    } catch (e) {
      // Fail closed: if we cannot log, we must not sign.
      throw new Error(`audit log write failed: ${(e as Error).message}`);
    }
  }
}
