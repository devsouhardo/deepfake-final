export function TrustSection() {
  return (
    <section className="py-16 bg-slate-900/30 border-t border-b border-slate-800 backdrop-blur-md">
      <div className="max-w-4xl mx-auto px-4 text-center">
        <h2 className="text-2xl font-semibold text-white mb-6">
          Accuracy and Responsible Use
        </h2>
        <p className="text-slate-400 text-lg leading-relaxed">
          Our system is built to detect deepfake signals with high reliability, but no automated tool should be treated as perfect. Designed for high-confidence verdict reliability in tested cases. If a video is marked &ldquo;Not Sure,&rdquo; users should avoid making strong conclusions from it.
        </p>
      </div>
    </section>
  );
}
