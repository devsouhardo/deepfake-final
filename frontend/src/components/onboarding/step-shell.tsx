"use client";

import Link from "next/link";
import { ONBOARDING_STEPS, type OnboardingStepId } from "@/components/onboarding/onboarding-steps";
import { cn } from "@/lib/utils";

export function OnboardingStepShell({
  active,
  title,
  description,
  meta,
  children,
}: {
  active: OnboardingStepId;
  title: string;
  description?: string;
  meta?: string;
  children: React.ReactNode;
}) {
  const activeIndex = ONBOARDING_STEPS.findIndex((s) => s.id === active);

  return (
    <div className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col justify-center px-4 py-12">
      <nav
        className="mb-8 flex items-center justify-between gap-2 text-xs text-muted-foreground"
        aria-label="Onboarding progress"
      >
        {ONBOARDING_STEPS.map((step, index) => (
          <div key={step.id} className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className={cn(
                "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium",
                index <= activeIndex
                  ? "border-primary/60 bg-primary/15 text-primary"
                  : "border-border text-muted-foreground"
              )}
            >
              {index + 1}
            </span>
            <Link
              href={step.href}
              className={cn(
                "hidden truncate sm:inline",
                index === activeIndex ? "text-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {step.label}
            </Link>
            {index < ONBOARDING_STEPS.length - 1 ? (
              <span className="ml-auto hidden h-px flex-1 bg-border sm:block" />
            ) : null}
          </div>
        ))}
      </nav>

      <div className="rounded-xl border border-border bg-card p-6 shadow-lg ring-1 ring-border/50">
        {meta ? (
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-primary">{meta}</p>
        ) : null}
        <h1 className="text-xl font-semibold text-card-foreground">{title}</h1>
        {description ? (
          <p className="mt-2 text-sm text-muted-foreground">{description}</p>
        ) : null}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}
