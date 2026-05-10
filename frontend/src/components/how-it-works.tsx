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
    <section className="py-20 max-w-5xl mx-auto px-4">
      <div className="text-center mb-12">
        <h2 className="text-3xl font-bold text-white mb-4">How It Works</h2>
        <p className="text-slate-400">Three simple steps to verify a video.</p>
      </div>
      
      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        {steps.map((step, i) => (
          <div key={i} className="flex flex-col items-center text-center">
            <div className="w-16 h-16 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-2xl font-bold text-[#07c7aa] mb-6">
              {step.step}
            </div>
            <h3 className="text-xl font-semibold text-white mb-3">{step.title}</h3>
            <p className="text-slate-400">{step.description}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
