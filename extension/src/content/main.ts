import { bootstrap } from './bootstrap';

bootstrap().catch((err) => {
  console.warn('[VERI-Real] bootstrap failed:', err);
});
