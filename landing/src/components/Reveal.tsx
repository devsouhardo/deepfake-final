import { motion, type HTMLMotionProps } from 'framer-motion';
import type { ReactNode } from 'react';

const ease = [0.16, 1, 0.3, 1] as const;

type Tag = 'div' | 'li' | 'span' | 'p' | 'article' | 'ul' | 'ol' | 'section' | 'header' | 'figure';

type Props = {
  children: ReactNode;
  delay?: number;
  y?: number;
  as?: Tag;
} & Omit<HTMLMotionProps<'div'>, 'children'>;

/** Scroll-into-view reveal. Subtle transform + fade, fires once. In a real
 *  browser this enhances the layout; content is never permanently hidden
 *  because we animate to full opacity the first time it enters the viewport. */
export function Reveal({ children, delay = 0, y = 22, as = 'div', ...rest }: Props) {
  const Comp = motion[as] as typeof motion.div;
  return (
    <Comp
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '0px 0px -12% 0px' }}
      transition={{ duration: 0.75, ease, delay }}
      {...rest}
    >
      {children}
    </Comp>
  );
}
