export function HowItWorks() {
  const steps = [
    {
      step: "01",
      title: "Paste the Link",
      description: "Copy a YouTube video link and paste it into the scanner.",
    },
    {
      step: "02",
      title: "We Analyze the Video",
      description: "The system checks the video identity and visual signals.",
    },
    {
      step: "03",
      title: "Get the Verdict",
      description: "You receive a clear result: Real, Deepfake, or Not Sure.",
    },
  ];

  return (
    <section className="mx-auto max-w-5xl px-4 py-20">
      <div className="mb-12 text-center">
        <h2 className="mb-4 text-3xl font-bold text-foreground">How It Works</h2>
        <p className="text-muted-foreground">Three simple steps to verify a video.</p>
      </div>

      <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
        {steps.map((step) => (
          <div key={step.step} className="flex flex-col items-center text-center">
            <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-full border border-border bg-card text-2xl font-bold text-primary">
              {step.step}
            </div>
            <h3 className="mb-3 text-xl font-semibold text-foreground">{step.title}</h3>
            <p className="text-muted-foreground">{step.description}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
