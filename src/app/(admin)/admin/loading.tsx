export default function AdminLoading() {
  return (
    <div className="min-h-dvh bg-muted">
      <div className="h-14 w-full bg-primary/90" />
      <main className="mx-auto max-w-6xl space-y-4 px-4 py-6">
        <div className="h-8 w-64 animate-pulse rounded-md bg-slate-200" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-xl border border-border bg-white"
            />
          ))}
        </div>
        <div className="h-64 animate-pulse rounded-xl border border-border bg-white" />
      </main>
    </div>
  );
}
