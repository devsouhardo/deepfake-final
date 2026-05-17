import Link from "next/link";

export function OnboardingHeader() {
  return (
    <header className="border-b border-slate-800/80 bg-slate-950/80 backdrop-blur-sm">
      <div className="mx-auto flex max-w-lg items-center justify-between px-4 py-4">
        <Link href="/" className="text-sm font-semibold tracking-tight text-white">
          DeepCheck AI
        </Link>
        <span className="text-xs text-slate-400">Account setup</span>
      </div>
    </header>
  );
}
