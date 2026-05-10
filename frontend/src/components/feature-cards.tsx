import { Shield, Zap, Search, Target } from "lucide-react";
import { Card, CardContent } from "./ui/card";

export function FeatureCards() {
  const features = [
    {
      icon: <Shield className="h-6 w-6 text-[#07c7aa]" />,
      title: "Secure",
      description:
        "We do not ask for your account, password, or personal files. The system only checks the submitted video link.",
    },
    {
      icon: <Zap className="h-6 w-6 text-[#07c7aa]" />,
      title: "Fast",
      description:
        "Known videos can be verified quickly, while new videos are analyzed through an optimized checking process.",
    },
    {
      icon: <Search className="h-6 w-6 text-[#07c7aa]" />,
      title: "Clear",
      description:
        "You receive one simple verdict: Real, Deepfake, or Not Sure.",
    },
    {
      icon: <Target className="h-6 w-6 text-[#07c7aa]" />,
      title: "Reliable",
      description:
        "Designed for high-confidence detection with careful handling of uncertain results.",
    },
  ];

  return (
    <section className="py-16 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 max-w-6xl mx-auto px-4">
      {features.map((feature, i) => (
        <Card key={i} className="bg-slate-900/50 border-slate-800 backdrop-blur-sm">
          <CardContent className="p-6 text-center lg:text-left">
            <div className="mb-4 inline-flex items-center justify-center p-3 bg-slate-800 rounded-lg">
              {feature.icon}
            </div>
            <h3 className="text-lg font-semibold text-white mb-2">{feature.title}</h3>
            <p className="text-slate-400 text-sm">{feature.description}</p>
          </CardContent>
        </Card>
      ))}
    </section>
  );
}
