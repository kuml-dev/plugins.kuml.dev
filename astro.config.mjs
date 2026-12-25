// @ts-check
import { defineConfig } from 'astro/config';
import csp from './src/integrations/csp.mjs';

export default defineConfig({
  output: 'static',
  site: 'https://plugins.kuml.dev',
  integrations: [csp()],
  // Astro 7 strips whitespace between inline siblings when compressing, which glues
  // adjacent links and labels together ("Version1.0.0") for copy/paste and screen readers.
  compressHTML: false,
  build: {
    // Keep CSS in files so the CSP can use style-src 'self' without 'unsafe-inline'.
    inlineStylesheets: 'never',
  },
});
