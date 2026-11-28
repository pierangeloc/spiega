/* ============================================================
   Choosing a board's reading profile when it is opened (#223).

   `spiega open --profile NAME` and the MCP `board_open` tool's `profile`
   argument both end here, so they refuse the same names and say the same
   sentence. The choice is an op like any other, which is the whole mechanism:
   it lands in the board's state, in its op log, in a replay and in an export,
   and the audit reads it from there. Nothing is kept anywhere else.

   A name this build has no preset for is refused here, before anything is
   opened: from the command line a misspelling is a typo to be fixed, and the
   person is at a prompt to hear so. A raw `profile` op carrying one still lands
   and shows as a banner on the board, because that path has nobody to ask.
   ============================================================ */

import { profileNames, knownProfile, recordOf } from '../render/reading.js';

export type Chosen = { ok: true, warnings: string[] } | { ok: false, error: string };

/* Why a name cannot be chosen, or null. Asked before a board is even started,
   so a typo does not cost one. */
export const unknownProfile = (name: string): string | null => knownProfile(name)
  ? null
  : `unknown reading profile "${name}": the profiles are ${profileNames().join(', ')}; nothing was opened.`;

export async function chooseProfile(boardUrl: string, name: string): Promise<Chosen> {
  const record = knownProfile(name) ? recordOf(name) : null;
  if (!record) return { ok: false, error: unknownProfile(name) ?? `no such reading profile "${name}"` };
  const res = await fetch(boardUrl.replace(/\/?$/, '/') + 'op', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ops: [{ op: 'profile', name: record.name, values: record.values }] }),
  });
  const body: { errors?: string[], warnings?: string[] } = await res.json().catch(() => ({}));
  if (!res.ok || body.errors?.length) {
    return { ok: false, error: `could not set the reading profile: ${(body.errors ?? [res.statusText]).join('; ')}` };
  }
  return { ok: true, warnings: body.warnings ?? [] };
}
