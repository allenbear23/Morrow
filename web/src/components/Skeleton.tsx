export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="skeleton skeleton-list glass" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={i % 2 ? 'skeleton-line mid' : 'skeleton-line'} />
      ))}
    </div>
  );
}
