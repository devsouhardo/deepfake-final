export function OnboardingBackground() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 bg-background" aria-hidden>
      <div className="absolute inset-0 bg-[linear-gradient(to_right,oklch(0.32_0.02_250/0.25)_1px,transparent_1px),linear-gradient(to_bottom,oklch(0.32_0.02_250/0.25)_1px,transparent_1px)] bg-[size:14px_24px] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_0%,black_70%,transparent_100%)]" />
      <div className="absolute top-[-15%] left-[-10%] h-[35%] w-[35%] rounded-full bg-primary/15 blur-[100px]" />
    </div>
  );
}
