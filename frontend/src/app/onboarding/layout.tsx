import { Suspense } from "react";
import { OnboardingBackground } from "@/components/onboarding/onboarding-background";
import { OnboardingHeader } from "@/components/onboarding/onboarding-header";
import { ExtensionBanner } from "@/components/onboarding/extension-banner";

export default function OnboardingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <OnboardingBackground />
      <Suspense fallback={null}>
        <ExtensionBanner />
      </Suspense>
      <OnboardingHeader />
      <main>
        <Suspense fallback={null}>{children}</Suspense>
      </main>
    </div>
  );
}
