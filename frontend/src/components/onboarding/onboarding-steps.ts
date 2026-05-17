import { isPhoneVerificationEnabled } from "@/lib/phone-verification";

const ALL_ONBOARDING_STEPS = [
  { id: "auth", label: "Account", href: "/onboarding" },
  { id: "phone", label: "Phone", href: "/onboarding/phone" },
  { id: "billing", label: "Billing", href: "/onboarding/billing" },
  { id: "done", label: "Done", href: "/onboarding/done" },
] as const;

export const ONBOARDING_STEPS = ALL_ONBOARDING_STEPS.filter(
  (step) => step.id !== "phone" || isPhoneVerificationEnabled()
);

export type OnboardingStepId = (typeof ALL_ONBOARDING_STEPS)[number]["id"];

export function stepIndex(stepId: OnboardingStepId): number {
  return ONBOARDING_STEPS.findIndex((s) => s.id === stepId);
}
