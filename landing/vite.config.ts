import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** Fills `%SITE%` in index.html, which only the social tags use.
 *
 *  Link previews want absolute URLs, so set SITE_URL at build time (Dokploy:
 *  Environment → build). Vite's own `%VITE_*%` substitution is not used here
 *  because an unset variable is left in the HTML verbatim; this falls back to a
 *  root-relative URL instead, which most scrapers still resolve.
 */
function siteUrl() {
  const site = (process.env.SITE_URL ?? '').replace(/\/$/, '');
  return {
    name: 'site-url',
    transformIndexHtml: (html: string) => html.replaceAll('%SITE%', site),
  };
}

export default defineConfig({
  plugins: [react(), siteUrl()],
  server: { port: 5273, host: true },
});
