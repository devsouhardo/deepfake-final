export function StepLoading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="h-4 w-2/3 animate-pulse rounded-md bg-muted" />
      <div className="h-10 w-full animate-pulse rounded-lg bg-muted" />
      <div className="h-10 w-full animate-pulse rounded-lg bg-muted" />
      <div className="h-9 w-32 animate-pulse rounded-lg bg-muted" />
    </div>
  );
}
