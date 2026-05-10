"use client";

import { useState } from "react";
import { AnimatedBackground } from "@/components/animated-background";
import { HeroScanner } from "@/components/hero-scanner";
import { AnalysisProgress } from "@/components/analysis-progress";
import { VerdictCard } from "@/components/verdict-card";
import { FeatureCards } from "@/components/feature-cards";
import { HowItWorks } from "@/components/how-it-works";
import { TrustSection } from "@/components/trust-section";
import { Footer } from "@/components/footer";
import { Button } from "@/components/ui/button";
import { analyzeVideo } from "@/lib/analyze-video";
import { VerdictStatus } from "@/types/verdict";

export default function Home() {
  const [appState, setAppState] = useState<"idle" | "analyzing" | "result" | "error">("idle");
  const [result, setResult] = useState<VerdictStatus | null>(null);
  const [submittedUrl, setSubmittedUrl] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const handleAnalyze = async (url: string) => {
    setSubmittedUrl(url);
    setErrorMessage("");
    setResult(null);
    setAppState("analyzing");

    try {
      const verdict = await analyzeVideo(url);
      setResult(verdict);
      setAppState("result");
    } catch {
      setErrorMessage("The video could not be analyzed right now. Please check the link or try again later.");
      setAppState("error");
    }
  };

  const handleReset = () => {
    setAppState("idle");
    setResult(null);
    setSubmittedUrl("");
    setErrorMessage("");
  };

  return (
    <main className="min-h-screen flex flex-col relative text-slate-200 selection:bg-[#07c7aa]/30 font-sans">
      <AnimatedBackground />

      <div className="flex-1 flex flex-col">
        <div className="flex-1 flex flex-col justify-center min-h-[70vh]">
          {appState === "idle" && (
            <HeroScanner onAnalyze={handleAnalyze} isLoading={false} />
          )}

          {appState === "analyzing" && (
            <div className="w-full max-w-6xl mx-auto px-4 py-20">
              <AnalysisProgress url={submittedUrl} images={[]} />
            </div>
          )}

          {appState === "result" && result && (
            <div className="w-full max-w-3xl mx-auto px-4 py-20">
              <VerdictCard status={result} onReset={handleReset} />
            </div>
          )}

          {appState === "error" && (
            <div className="w-full max-w-xl mx-auto px-4 py-20 text-center">
              <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-8 shadow-2xl backdrop-blur-md">
                <h2 className="text-3xl font-bold text-white mb-4">
                  Analysis could not be completed
                </h2>
                <p className="text-slate-300 mb-8">
                  {errorMessage}
                </p>
                <Button
                  onClick={handleReset}
                  variant="outline"
                  className="border-slate-700 hover:bg-slate-800 text-slate-300"
                >
                  Try Another Link
                </Button>
              </div>
            </div>
          )}
        </div>

        {appState === "idle" && (
          <div className="w-full">
            <FeatureCards />
            <HowItWorks />
            <TrustSection />
          </div>
        )}
      </div>

      <Footer />
    </main>
  );
}
