export const PAGE_SIZE = 24;

export function FilePages({ count, start, change }: {
  count: number;
  start: number;
  change: (start: number) => void;
}) {
  if (count <= PAGE_SIZE) return null;
  return (
    <nav aria-label="Selected files" className="my-3 flex items-center justify-between gap-2 text-sm">
      <button disabled={!start} onClick={() => change(start - PAGE_SIZE)}
        className="rounded-lg border border-slate-200 bg-white px-3 py-2 disabled:opacity-40">Previous</button>
      <span>{start + 1}–{Math.min(count, start + PAGE_SIZE)} of {count}</span>
      <button disabled={start + PAGE_SIZE >= count} onClick={() => change(start + PAGE_SIZE)}
        className="rounded-lg border border-slate-200 bg-white px-3 py-2 disabled:opacity-40">Next</button>
    </nav>
  );
}
