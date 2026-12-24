// timers.ts — when a repeated check is due.

/** U252: whether a check repeated every `every` (any unit, as `last` and `now`) is due for `key`: after a share of
 *  `every` fixed per key, between half of it and all of it. Many keys made due on the same tick (every Run read at a
 *  start) then come due again each at its own moment, not all together; none waits longer than `every`.
 *  `every` <= 0 is always due. */
export function spreadDue(key: string, last: number, now: number, every: number): boolean {
  if (every <= 0) return true;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619) >>> 0;
  return now - last >= every * (0.5 + (h % 1024) / 2048);
}
