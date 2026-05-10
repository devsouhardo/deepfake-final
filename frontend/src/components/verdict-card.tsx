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
      color: "text-emerald-400",
      bgGlow: "bg-emerald-500/10",
      border: "border-emerald-500/30",
      icon: <CheckCircle2 className="w-16 h-16 text-emerald-400" />,
      title: "Verdict: Real",
      description: "No strong deepfake signal was found in the analyzed video.",
    },
    deepfake: {
      color: "text-rose-500",
      bgGlow: "bg-rose-500/10",
      border: "border-rose-500/30",
      icon: <AlertTriangle className="w-16 h-16 text-rose-500" />,
      title: "Verdict: Deepfake",
      description: "The video contains visual patterns commonly linked with synthetic or manipulated content.",
    },
    unsure: {
      color: "text-amber-400",
      bgGlow: "bg-amber-400/10",
      border: "border-amber-400/30",
      icon: <HelpCircle className="w-16 h-16 text-amber-400" />,
      title: "Verdict: Not Sure",
      description: "The system could not make a confident decision. Please treat this video carefully.",
    },
  };

  const current = config[status];

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95, y: 20 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      className={`relative overflow-hidden rounded-2xl border ${current.border} ${current.bgGlow} p-8 text-center backdrop-blur-md max-w-lg mx-auto w-full shadow-2xl`}
    >
      <motion.div
        initial={{ scale: 0 }}
        animate={{ scale: 1 }}
        transition={{ type: "spring", delay: 0.2 }}
        className="flex justify-center mb-6"
      >
        <div className={`p-4 rounded-full bg-slate-900/50 backdrop-blur-xl border ${current.border}`}>
          {current.icon}
        </div>
      </motion.div>
      
      <h2 className={`text-3xl font-bold mb-4 ${current.color}`}>
        {current.title}
      </h2>
      
      <p className="text-slate-300 text-lg mb-8">
        {current.description}
      </p>

      {status === "unsure" && (
        <p className="text-slate-400 text-sm mb-8 px-4">
          Not Sure does not mean fake. It means the system did not find enough confidence to make a strong verdict.
        </p>
      )}

      <Button
        onClick={onReset}
        variant="outline"
        className="border-slate-700 hover:bg-slate-800 text-slate-300"
      >
        <RotateCcw className="w-4 h-4 mr-2" />
        Analyze Another Video
      </Button>
    </motion.div>
  );
}
