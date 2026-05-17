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
import { SiteHeader } from "@/components/site-header";
import { Button } from "@/components/ui/button";
import { analyzeVideo } from "@/lib/analyze-video";
import { VerdictStatus } from "@/types/verdict";

export default function Home() {
  const [appState, setAppState] = useState<"idle" | "analyzing" | "result" | "error">("idle");
  const [result, setResult] = useState<VerdictStatus | null>(null);
  const [submittedUrl, setSubmittedUrl] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const handleAnalyze = async (url: string) => {
    if (appState === "analyzing") {
      return;
    }
    setSubmittedUrl(url);
    setErrorMessage("");
    setResult(null);
    setAppState("analyzing");

    try {
      const verdict = await analyzeVideo(url);
      setResult(verdict);
      setAppState("result");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "The video could not be analyzed right now.";
      const isNetwork =
        message.toLowerCase().includes("fetch") || message.toLowerCase().includes("network");
      setErrorMessage(
        isNetwork
          ? "Could not reach the analysis service. Check your connection or try again later."
          : message.includes("Invalid")
            ? message
            : "The video could not be analyzed right now. Check the link or try again later."
      );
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
    <main className="relative flex min-h-screen flex-col font-sans text-foreground selection:bg-primary/30">
      <AnimatedBackground />
      <SiteHeader />

      <div className="flex flex-1 flex-col">
        <div className="flex min-h-[70vh] flex-1 flex-col justify-center">
          {appState === "idle" ? <HeroScanner onAnalyze={handleAnalyze} isLoading={false} /> : null}

          {appState === "analyzing" ? (
            <div className="mx-auto w-full max-w-6xl px-4 py-20">
              <AnalysisProgress url={submittedUrl} images={[]} />
            </div>
          ) : null}

          {appState === "result" && result ? (
            <div className="mx-auto w-full max-w-3xl px-4 py-20">
              <VerdictCard status={result} onReset={handleReset} />
            </div>
          ) : null}

          {appState === "error" ? (
            <div className="mx-auto w-full max-w-xl px-4 py-20 text-center">
              <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-8 shadow-lg">
                <h2 className="mb-4 text-3xl font-bold text-foreground">
                  Analysis could not be completed
                </h2>
                <p className="mb-8 text-muted-foreground">{errorMessage}</p>
                <Button onClick={handleReset} variant="outline">
                  Try Another Link
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        {appState === "idle" ? (
          <div className="w-full">
            <FeatureCards />
            <HowItWorks />
            <TrustSection />
          </div>
        ) : null}
      </div>

      <Footer />
    </main>
  );
}
