import { ScanViewport } from './ScanViewport';
import { ResolveText } from './ResolveText';
import { Reveal } from './Reveal';
import { useInView } from '../lib/useInView';

export function Demo() {
  const [titleRef, titleIn] = useInView<HTMLHeadingElement>();

  return (
    <section className="section demo" id="demo">
      <div className="shell demo__inner">
        <header className="demo__head">
          <span className="kicker">Try it</span>
          <h2 className="demo__title" ref={titleRef}>
            <ResolveText text="Watch a clip resolve." active={titleIn} />
          </h2>
          <Reveal as="p" className="demo__sub" delay={0.05}>
            Pick a verdict below and watch Odin read the frames and land the
            call, exactly the way it does in the side panel while you browse.
          </Reveal>
        </header>

        <Reveal as="div" className="demo__stage" delay={0.1}>
          <ScanViewport interactive />
        </Reveal>
      </div>
    </section>
  );
}
