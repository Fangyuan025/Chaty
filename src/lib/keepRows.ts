/** `next`, with every row that says what it said in `prev` being the very same
 *  object: a list read again after each save — which moves one row — would
 *  otherwise draw all of its rows again. `prev` itself when nothing changed. */
export function keepRows<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const had = new Map(prev.map((r) => [r.id, r]));
  const rows = next.map((r) => {
    const old = had.get(r.id);
    return old && same(old, r) ? old : r;
  });
  return rows.length === prev.length && rows.every((r, i) => r === prev[i]) ? prev : rows;
}

function same<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}
