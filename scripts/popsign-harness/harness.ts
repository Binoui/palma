// Loaded by scripts/import-popsign.ts in headless Chromium. Runs the exact browser
// extractor contributors use, so seeded clips match /contribute output.
import { extractPoseFromVideoBlob } from "../../packages/web/src/extractor.ts";

declare global {
  interface Window {
    extractClip: (url: string) => Promise<unknown>;
  }
}

window.extractClip = async (url) => {
  const blob = await (await fetch(url)).blob();
  const out = await extractPoseFromVideoBlob(blob);
  return { clip: out.clip, extractor: out.extractorVersion, timing: out.timing };
};
document.body.dataset.ready = "1";
