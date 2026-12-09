import { defineConfig } from "astro/config";

// Served from GitHub Pages at sauravsid.github.io/devdock. On a custom domain, set base to "/".
export default defineConfig({
  site: "https://sauravsid.github.io",
  base: "/devdock",
  server: { port: 4321 },
});
