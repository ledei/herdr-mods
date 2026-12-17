// Multi-segment ledger (<stateDir>/chats/<chat>.segments.json): records each
// provider segment when switching providers in-process.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./registry.ts";

export type SegmentRecord = {
  provider: string;
  sessionId: string | null;
  sessionFile: string | null;
  switchedAt: number;
};

export function segmentsPath(stateDir: string, chat: string): string {
  return join(stateDir, "chats", `${chat}.segments.json`);
}

export function readSegments(stateDir: string, chat: string): SegmentRecord[] {
  try {
    const raw = JSON.parse(readFileSync(segmentsPath(stateDir, chat), "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/**
 * Records a provider switch in `<stateDir>/chats/<chat>.segments.json`.
 * Updates the previous trailing segment if it already matches `oldSeg.provider`,
 * otherwise appends `oldSeg`, then appends `newSeg`.
 */
export function recordSegmentSwitch(
  stateDir: string | null | undefined,
  chat: string,
  oldSeg: SegmentRecord,
  newSeg: SegmentRecord,
): SegmentRecord[] {
  if (!stateDir) return [oldSeg, newSeg];
  const segments = readSegments(stateDir, chat);
  const last = segments.at(-1);
  if (last && last.provider === oldSeg.provider) {
    // Keep the original switchedAt for the segment, refreshing its final session coordinates.
    last.sessionId = oldSeg.sessionId;
    last.sessionFile = oldSeg.sessionFile;
  } else {
    segments.push(oldSeg);
  }
  segments.push(newSeg);
  atomicWrite(segmentsPath(stateDir, chat), JSON.stringify(segments, null, 2) + "\n");
  return segments;
}
