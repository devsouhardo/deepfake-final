"use client";

import Link from "next/link";
import { ONBOARDING_STEPS, type OnboardingStepId } from "@/components/onboarding/onboarding-steps";
import { cn } from "@/lib/utils";

type StepId = OnboardingStepId;

export function OnboardingStepShell({
  active,
  title,
  description,
  children,
}: {
  active: StepId;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  const activeIndex = ONBOARDING_STEPS.findIndex((s) => s.id === active);

  return (
    <div className="mx-auto flex min-h-[70vh] w-full max-w-lg flex-col justify-center px-4 py-12">
      <nav className="mb-8 flex items-center justify-between gap-2 text-xs text-slate-400">
        {ONBOARDING_STEPS.map((step, index) => (
          <div key={step.id} className="flex flex-1 items-center gap-2">
            <span
              className={cn(
                "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium",
                index <= activeIndex
                  ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-700 text-slate-500"
              )}
            >
              {index + 1}
            </span>
            <Link
              href={step.href}
              className={cn(
                "hidden truncate sm:inline",
                index === activeIndex ? "text-slate-100" : "text-slate-500 hover:text-slate-300"
              )}
            >
              {step.label}
            </Link>
            {index < ONBOARDING_STEPS.length - 1 && (
              <span className="ml-auto hidden h-px flex-1 bg-slate-800 sm:block" />
            )}
          </div>
        ))}
      </nav>

      <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl ring-1 ring-white/5">
        <h1 className="font-heading text-xl font-semibold text-slate-50">{title}</h1>
        {description ? (
          <p className="mt-2 text-sm text-slate-400">{description}</p>
        ) : null}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}
