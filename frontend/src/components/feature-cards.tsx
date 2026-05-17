import { Shield, Zap, Search, Target } from "lucide-react";

const features = [
  {
    icon: Shield,
    title: "Secure",
    description:
      "We do not ask for your account, password, or personal files. The system only checks the submitted video link.",
  },
  {
    icon: Zap,
    title: "Fast",
    description:
      "Known videos can be verified quickly, while new videos are analyzed through an optimized checking process.",
  },
  {
    icon: Search,
    title: "Clear",
    description:
      "You receive one simple verdict: Real, Deepfake, or Not Sure.",
  },
  {
    icon: Target,
    title: "Reliable",
    description:
      "Designed for high-confidence detection with careful handling of uncertain results.",
  },
];

export function FeatureCards() {
  return (
    <section className="mx-auto grid max-w-6xl grid-cols-1 gap-6 px-4 py-16 md:grid-cols-2 lg:grid-cols-4">
      {features.map((feature) => (
        <article
          key={feature.title}
          className="rounded-xl border border-border bg-card/80 p-6 text-center lg:text-left"
        >
          <div className="mb-4 inline-flex items-center justify-center rounded-lg bg-muted p-3">
            <feature.icon className="h-6 w-6 text-primary" aria-hidden />
          </div>
          <h3 className="mb-2 text-lg font-semibold text-card-foreground">{feature.title}</h3>
          <p className="text-sm text-muted-foreground">{feature.description}</p>
        </article>
      ))}
    </section>
  );
}
