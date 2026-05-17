export function TrustSection() {
  return (
    <section className="border-y border-border bg-card/40 py-16">
      <div className="mx-auto max-w-4xl px-4 text-center">
        <h2 className="mb-6 text-2xl font-semibold text-foreground">
          Accuracy and Responsible Use
        </h2>
        <p className="text-lg leading-relaxed text-muted-foreground">
          Our system is built to detect deepfake signals with high reliability, but no automated tool should be treated as perfect. Designed for high-confidence verdict reliability in tested cases. If a video is marked &ldquo;Not Sure,&rdquo; users should avoid making strong conclusions from it.
        </p>
      </div>
    </section>
  );
}
