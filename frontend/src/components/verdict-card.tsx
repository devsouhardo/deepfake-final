"use client";

import { motion } from "framer-motion";
import { VerdictStatus } from "@/types/verdict";
import { CheckCircle2, AlertTriangle, HelpCircle, RotateCcw } from "lucide-react";
import { Button } from "./ui/button";

interface VerdictCardProps {
  status: VerdictStatus;
  onReset: () => void;
}

export function VerdictCard({ status, onReset }: VerdictCardProps) {
  const config = {
    real: {
      color: "text-verdict-real",
      surface: "border-verdict-real/30 bg-verdict-real/10",
      icon: <CheckCircle2 className="h-16 w-16 text-verdict-real" />,
      title: "Verdict: Real",
      description: "No strong deepfake signal was found in the analyzed video.",
    },
    deepfake: {
      color: "text-verdict-fake",
      surface: "border-verdict-fake/30 bg-verdict-fake/10",
      icon: <AlertTriangle className="h-16 w-16 text-verdict-fake" />,
      title: "Verdict: Deepfake",
      description:
        "The video contains visual patterns commonly linked with synthetic or manipulated content.",
    },
    unsure: {
      color: "text-verdict-unsure",
      surface: "border-verdict-unsure/30 bg-verdict-unsure/10",
      icon: <HelpCircle className="h-16 w-16 text-verdict-unsure" />,
      title: "Verdict: Not Sure",
      description:
        "The system could not make a confident decision. Please treat this video carefully.",
    },
  };

  const current = config[status];

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98, y: 12 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className={`relative mx-auto w-full max-w-lg overflow-hidden rounded-2xl border p-8 text-center shadow-lg ${current.surface}`}
    >
      <motion.div
        initial={{ scale: 0.9, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.2, delay: 0.05 }}
        className="mb-6 flex justify-center"
      >
        <div className={`rounded-full border p-4 ${current.surface}`}>{current.icon}</div>
      </motion.div>

      <h2 className={`mb-4 text-3xl font-bold ${current.color}`}>{current.title}</h2>

      <p className="mb-8 text-lg text-muted-foreground">{current.description}</p>

      {status === "unsure" ? (
        <p className="mb-8 px-4 text-sm text-muted-foreground">
          Not Sure does not mean fake. It means the system did not find enough confidence to make a
          strong verdict.
        </p>
      ) : null}

      <Button onClick={onReset} variant="outline">
        <RotateCcw className="mr-2 h-4 w-4" />
        Analyze Another Video
      </Button>
    </motion.div>
  );
}
