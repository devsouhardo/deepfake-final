"use client";

import { motion, AnimatePresence } from "framer-motion";
import Image from "next/image";
import { useEffect, useState } from "react";
import { Scan, Activity, Eye, Focus, Binary, ShieldAlert } from "lucide-react";

interface AnalysisProgressProps {
  url?: string;
  images?: string[];
}

export function AnalysisProgress({ url = "https://www.youtube.com/watch?v=...", images = [] }: AnalysisProgressProps) {
  const steps = [
    { id: 1, title: "Checking video identity...", icon: Activity },
    { id: 2, title: "Scanning visual patterns...", icon: Eye },
    { id: 3, title: "Analyzing frame-level signals...", icon: Focus },
    { id: 4, title: "Comparing detection markers...", icon: Binary },
    { id: 5, title: "Preparing verdict...", icon: ShieldAlert },
  ];

  const [currentStep, setCurrentStep] = useState(0);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const totalTime = 4500;
    const intervalTime = 50;
    const stepsCount = totalTime / intervalTime;
    let currentCount = 0;

    const interval = setInterval(() => {
      currentCount++;
      const currentProgress = (currentCount / stepsCount) * 100;
      setProgress(Math.min(currentProgress, 100));

      if (currentProgress < 20) setCurrentStep(0);
      else if (currentProgress < 40) setCurrentStep(1);
      else if (currentProgress < 60) setCurrentStep(2);
      else if (currentProgress < 80) setCurrentStep(3);
      else setCurrentStep(4);

      if (currentCount >= stepsCount) {
        clearInterval(interval);
      }
    }, intervalTime);

    return () => clearInterval(interval);
  }, []);

  return (
    <div className="w-full p-8 md:p-10 rounded-3xl bg-[#0f1423] border border-slate-800 shadow-2xl overflow-hidden text-slate-300 font-sans grid grid-cols-1 xl:grid-cols-12 gap-12">
      {/* Left Column */}
      <div className="xl:col-span-5 flex flex-col justify-between">
        <div>
          <div className="w-14 h-14 rounded-xl bg-slate-800/50 border border-slate-700 flex items-center justify-center mb-8 shadow-inner">
            <Scan className="w-7 h-7 text-white" />
          </div>

          <h4 className="text-[#07c7aa] font-bold tracking-widest text-xs mb-4 uppercase">
            Analysis In Progress
          </h4>

          <div className="h-28">
            <AnimatePresence mode="wait">
              <motion.h2
                key={currentStep}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.3 }}
                className="text-3xl md:text-4xl font-extrabold text-white leading-tight"
              >
                {steps[currentStep].title}
              </motion.h2>
            </AnimatePresence>
          </div>

          <p className="text-slate-400 mt-4 text-sm md:text-base leading-relaxed max-w-sm">
            Reviewing important moments instead of overwhelming you with raw technical details.
          </p>
        </div>

        <div className="mt-12">
          <div className="bg-slate-900/50 border border-slate-800 rounded-xl p-5 shadow-inner">
            <h5 className="text-[10px] font-bold tracking-widest text-slate-500 uppercase mb-2">
              Submitted Link
            </h5>
            <p className="text-slate-300 text-sm truncate font-medium">
              {url}
            </p>
          </div>
        </div>
      </div>

      {/* Right Column */}
      <div className="xl:col-span-7 flex flex-col">
        {/* Frames Grid */}
        <div className="grid grid-cols-4 gap-3 md:gap-4 mb-8">
          {Array.from({ length: 12 }).map((_, i) => (
            <motion.div
              key={i}
              className="aspect-[4/3] rounded-xl bg-slate-800/40 border border-slate-800/50 overflow-hidden relative"
              animate={{
                backgroundColor: i % 3 === currentStep % 3 ? "rgba(30, 41, 59, 0.8)" : "rgba(30, 41, 59, 0.4)",
                borderColor: i % 3 === currentStep % 3 ? "rgba(7, 199, 170, 0.2)" : "rgba(30, 41, 59, 0.5)",
              }}
              transition={{ duration: 0.8, repeat: Infinity, repeatType: "reverse" }}
            >
               {images[i] ? (
                 <Image
                   src={images[i]}
                   alt={`Analyzed video frame ${i + 1}`}
                   fill
                   sizes="(max-width: 768px) 25vw, 160px"
                   className="object-cover opacity-60"
                   unoptimized
                 />
               ) : (
                 <div className="w-full h-full flex items-center justify-center">
                    <motion.div 
                      className="w-full h-full bg-gradient-to-tr from-transparent via-white/5 to-transparent"
                      animate={{ x: ["-100%", "100%"] }}
                      transition={{ duration: 2, repeat: Infinity, ease: "linear", delay: i * 0.1 }}
                    />
                 </div>
               )}
            </motion.div>
          ))}
        </div>

        {/* Progress Bar */}
        <div className="mb-8">
          <div className="flex justify-between items-center mb-3">
            <span className="text-sm font-semibold text-slate-300">Verification progress</span>
            <span className="text-sm font-bold text-[#07c7aa]">{Math.round(progress)}%</span>
          </div>
          <div className="w-full h-3 bg-slate-800 rounded-full overflow-hidden shadow-inner">
            <motion.div
              className="h-full bg-gradient-to-r from-indigo-500 via-[#07c7aa] to-[#07c7aa] rounded-full relative"
              style={{ width: `${progress}%` }}
              layout
            >
              <div className="absolute inset-0 bg-white/20 blur-[2px] animate-pulse" />
            </motion.div>
          </div>
        </div>

        {/* Steps Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {steps.map((step, index) => {
            const isActive = index === currentStep;
            const isPast = index < currentStep;
            const StepIcon = step.icon;

            return (
              <motion.div
                key={step.id}
                className={`p-4 rounded-xl border ${
                  isActive
                    ? "bg-slate-800/80 border-[#07c7aa]/40 shadow-[0_0_15px_rgba(7,199,170,0.1)]"
                    : isPast
                    ? "bg-slate-900/40 border-slate-800 text-slate-400"
                    : "bg-slate-900/20 border-slate-800/50 text-slate-600"
                } transition-colors duration-300 flex items-center min-h-[70px]`}
                animate={isActive ? { scale: [1, 1.02, 1] } : { scale: 1 }}
                transition={isActive ? { duration: 2, repeat: Infinity } : {}}
              >
                <StepIcon className={`w-5 h-5 mr-3 shrink-0 ${isActive ? "text-white" : isPast ? "text-slate-500" : "text-slate-700"}`} />
                <span className={`text-sm font-semibold leading-snug ${isActive ? "text-white" : isPast ? "text-slate-400" : "text-slate-600"}`}>
                  {step.title}
                </span>
              </motion.div>
            );
          })}
        </div>
      </div>
    </div>
  );
}