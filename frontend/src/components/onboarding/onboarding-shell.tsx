"use client";

import { OnboardingHeader } from "./onboarding-header";
import { OnboardingStepper } from "./onboarding-stepper";
import type { OnboardingStepId } from "./onboarding-steps";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface OnboardingShellProps {
  step: OnboardingStepId;
  title: string;
  description: string;
  children: React.ReactNode;
}

export function OnboardingShell({
  step,
  title,
  description,
  children,
}: OnboardingShellProps) {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-50">
      <OnboardingHeader />
      <main className="mx-auto w-full max-w-lg px-4 py-10">
        <OnboardingStepper currentStep={step} />
        <Card className="border-slate-800/80 bg-slate-900/50 ring-slate-800">
          <CardHeader>
            <CardTitle className="text-xl text-white">{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </main>
    </div>
  );
}
