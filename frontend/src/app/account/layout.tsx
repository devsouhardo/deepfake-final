import { Suspense } from "react";
import { OnboardingBackground } from "@/components/onboarding/onboarding-background";
import { OnboardingHeader } from "@/components/onboarding/onboarding-header";

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <OnboardingBackground />
      <OnboardingHeader />
      <main>
        <Suspense fallback={null}>{children}</Suspense>
      </main>
    </div>
  );
}
