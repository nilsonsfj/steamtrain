/** Small helpers shared by the adapters and their mappers. */

import type { ClaudeAssistant } from "../types/raw-claude";

/** Coerce a CLI "content" value (string | block[] | object) into display text. */
export function stringifyContent(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        if (typeof c === "string") return c;
        if (c && typeof c === "object" && "text" in c) {
          const t = (c as { text?: unknown }).text;
          if (typeof t === "string") return t;
        }
        return safeJson(c);
      })
      .join("\n");
  }
  if (typeof content === "object" && "text" in content) {
    const t = (content as { text?: unknown }).text;
    if (typeof t === "string") return t;
  }
  return safeJson(content);
}

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function firstLine(text: string): string {
  const idx = text.indexOf("\n");
  return (idx === -1 ? text : text.slice(0, idx)).trim();
}

/**
 * Pick a stderr line worth surfacing in a short error message.
 *
 * Some CLIs (notably kiro-cli with `--trust-all-tools`) print a multi-line
 * banner to stderr before the real failure. Using {@link firstLine} alone
 * hides quota / auth / model errors behind that noise.
 *
 * Prefer the first non-empty line that is not known banner fluff; if every
 * line is fluff (or stderr is empty), fall back to {@link firstLine}.
 */
export function stderrSummary(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";

  const useful = lines.find((line) => !isStderrBannerNoise(line));
  return useful ?? lines[0]!;
}

function isStderrBannerNoise(line: string): boolean {
  // kiro-cli --trust-all-tools preamble (order: trust notice, risk note, docs link).
  if (/^All tools are now trusted\b/i.test(line)) return true;
  if (/\bwill execute tools without asking\b/i.test(line)) return true;
  if (/^Agents can sometimes do unexpected things\b/i.test(line)) return true;
  if (/^Learn more at https?:\/\/kiro\.dev\b/i.test(line)) return true;
  return false;
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function humanizeAssistantError(a: ClaudeAssistant): string {
  const firstText = a.message.content?.find((b) => b.type === "text")?.text;
  const code = a.error;
  if (firstText && code) return `${firstText} (${code})`;
  return firstText ?? code ?? "assistant error";
}

/**
 * The latest running total each session reported in this process, bounded
 * (oldest evicted). Resume baselines read from a CLI's on-disk session record
 * can lag an attempt that just died before the CLI flushed it; the totals that
 * attempt already reported on stdout close that gap.
 */
export class RecentSessionTotals<T> {
  private readonly totals = new Map<string, T>();

  constructor(private readonly max = 256) {}

  get(sessionId: string): T | undefined {
    return this.totals.get(sessionId);
  }

  set(sessionId: string, total: T): void {
    this.totals.delete(sessionId);
    this.totals.set(sessionId, total);
    if (this.totals.size > this.max) {
      const oldest = this.totals.keys().next().value;
      if (oldest !== undefined) this.totals.delete(oldest);
    }
  }
}

const EFFORT_RANK: Record<string, number> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
  ultra: 7,
  thinking: 8,
};

/** Sort reasoning effort names in ascending intensity order (unknown names last, alphabetical). */
export function sortEfforts(efforts: Iterable<string>): string[] {
  const unique = [...new Set(efforts)];
  return unique.sort((a, b) => {
    const ra = EFFORT_RANK[a.toLowerCase()];
    const rb = EFFORT_RANK[b.toLowerCase()];
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a.localeCompare(b);
  });
}
