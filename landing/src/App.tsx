import { lazy, Suspense, useState } from 'react';
import { Cursor } from './components/Cursor';
import { Preloader } from './components/Preloader';
import { Nav } from './components/Nav';
import { Hero } from './components/Hero';
import { Stakes } from './components/Stakes';
import { HowItWorks } from './components/HowItWorks';
import { Demo } from './components/Demo';
import { Features } from './components/Features';
import { Verdicts } from './components/Verdicts';
import { Platforms } from './components/Platforms';
import { Evidence } from './components/Evidence';
import { CallToAction } from './components/CallToAction';
import { Footer } from './components/Footer';
import { SoundProvider } from './lib/sound';
import { useReducedMotion } from './lib/useReducedMotion';
import { useSmoothScroll } from './lib/useSmoothScroll';

// Three.js powers only the decorative background; load it after first paint so
// it never blocks the hero. The CSS gradient fallback shows immediately.
const OpticalField = lazy(() =>
  import('./three/OpticalField').then((m) => ({ default: m.OpticalField })),
);

export function App() {
  const reduced = useReducedMotion();
  useSmoothScroll(!reduced);
  const [revealed, setRevealed] = useState(reduced);

  return (
    <SoundProvider>
      <Suspense
        fallback={
          <div className="optical-bg" aria-hidden="true">
            <div className="optical-bg__fallback" />
          </div>
        }
      >
        <OpticalField />
      </Suspense>
      <div className="grain" aria-hidden="true" />
      <Cursor />
      {!reduced && <Preloader onDone={() => setRevealed(true)} />}
      <Nav />
      <main>
        <Hero revealed={revealed} />
        <Stakes />
        <HowItWorks />
        <Demo />
        <Features />
        <Verdicts />
        <Platforms />
        <Evidence />
        <CallToAction />
      </main>
      <Footer />
    </SoundProvider>
  );
}
