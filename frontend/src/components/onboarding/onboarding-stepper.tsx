import { cn } from "@/lib/utils";
import {
  ONBOARDING_STEPS,
  type OnboardingStepId,
  stepIndex,
} from "./onboarding-steps";

interface OnboardingStepperProps {
  currentStep: OnboardingStepId;
}

export function OnboardingStepper({ currentStep }: OnboardingStepperProps) {
  const currentIndex = stepIndex(currentStep);

  return (
    <nav aria-label="Onboarding progress" className="mb-8">
      <ol className="flex items-center justify-between gap-1">
        {ONBOARDING_STEPS.map((step, index) => {
          const done = index < currentIndex;
          const active = index === currentIndex;

          return (
            <li key={step.id} className="flex flex-1 flex-col items-center gap-1">
              <span
                className={cn(
                  "flex h-8 w-8 items-center justify-center rounded-full text-xs font-medium ring-1 transition-colors",
                  done && "bg-[#07c7aa] text-slate-950 ring-[#07c7aa]",
                  active &&
                    "bg-[#07c7aa]/20 text-[#07c7aa] ring-[#07c7aa]/60",
                  !done &&
                    !active &&
                    "bg-slate-900 text-slate-500 ring-slate-700"
                )}
              >
                {done ? "✓" : index + 1}
              </span>
              <span
                className={cn(
                  "text-[10px] font-medium uppercase tracking-wide",
                  active ? "text-[#07c7aa]" : "text-slate-500"
                )}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
