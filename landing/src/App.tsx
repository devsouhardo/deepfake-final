import { Nav } from './components/Nav';
import { Hero } from './components/Hero';
import {
  Problem,
  HowItWorks,
  Verdicts,
  Proof,
  Provenance,
  Pricing,
  CallToAction,
  Footer,
} from './components/Sections';
import { useReducedMotion } from './lib/useReducedMotion';
import { useReveals } from './lib/useReveals';
import { useSmoothScroll } from './lib/useSmoothScroll';

export function App() {
  const reduced = useReducedMotion();
  useSmoothScroll(!reduced);
  useReveals(!reduced);

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="grain" aria-hidden="true" />
      <Nav />
      <main id="main">
        <Hero still={reduced} />
        <Problem />
        <HowItWorks />
        <Verdicts />
        <Proof still={reduced} />
        <Provenance />
        <Pricing />
        <CallToAction still={reduced} />
      </main>
      <Footer />
    </>
  );
}
