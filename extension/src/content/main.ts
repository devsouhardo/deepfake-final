import { bootstrap } from './bootstrap';

bootstrap().catch((err) => {
  console.warn('[ODIN] bootstrap failed:', err);
});
