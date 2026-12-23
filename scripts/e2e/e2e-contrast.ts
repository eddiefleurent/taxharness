import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { BrowserSession } from "./e2e-browser.js";
import { openWorkbenchWithSample } from "./e2e-sample-flow.js";

interface ContrastProbe {
  label: string;
  selector: string;
  property: "color" | "border-top-color" | "background-color";
  minimum: number;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Rgba extends Rgb {
  a: number;
}

interface Measurement {
  target: string;
  background: Rgb;
}

const WORKSPACE_PROBES: ContrastProbe[] = [
  { label: "active workspace tab", selector: ".tabs button.active", property: "color", minimum: 4.5 },
  { label: "active filing-guide tab fill", selector: ".efile-tabs button.active", property: "background-color", minimum: 3 },
  { label: "topbar badge", selector: ".topbar .badge", property: "color", minimum: 4.5 },
  { label: "queued file size", selector: ".file-chip-size", property: "color", minimum: 4.5 },
];

function measure(session: BrowserSession, probe: ContrastProbe): Measurement {
  const result = z
    .union([
      z.object({ target: z.string(), background: z.object({ r: z.number(), g: z.number(), b: z.number() }) }),
      z.object({ missing: z.literal(true) }),
      z.object({ hidden: z.literal(true) }),
    ])
    .parse(
      JSON.parse(
        session.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(probe.selector)});
    if (!el) return { missing: true };
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rect.width <= 0 || rect.height <= 0 || (el.offsetParent === null && style.position !== "fixed")) return { hidden: true };
    const parse = (value) => {
      const match = value.match(/rgba?\\(([^)]+)\\)/);
      if (!match) return null;
      const parts = match[1].split(/[,/]/).map((part) => part.trim());
      const alpha = parts.length > 3 ? Number(parts[3]) : 1;
      return { r: Number(parts[0]), g: Number(parts[1]), b: Number(parts[2]), a: alpha };
    };
    const over = (front, behind) => ({
      r: front.r * front.a + behind.r * (1 - front.a),
      g: front.g * front.a + behind.g * (1 - front.a),
      b: front.b * front.a + behind.b * (1 - front.a),
    });
    const resolve = (node) => {
      const layers = [];
      for (let current = node; current; current = current.parentElement) {
        const layer = parse(getComputedStyle(current).backgroundColor);
        if (layer && layer.a > 0) layers.push(layer);
      }
      let resolved = { r: 255, g: 255, b: 255 };
      for (const layer of layers.reverse()) resolved = over(layer, resolved);
      return resolved;
    };
    const toRgb = (value) => "rgb(" + Math.round(value.r) + ", " + Math.round(value.g) + ", " + Math.round(value.b) + ")";
    if (${JSON.stringify(probe.property)} === "background-color") {
      const target = toRgb(resolve(el));
      const behind = resolve(el.parentElement);
      return { target, background: behind };
    }
    const target = getComputedStyle(el).getPropertyValue(${JSON.stringify(probe.property)});
    return { target, background: resolve(el) };
  })()`),
      ),
    );
  if ("missing" in result) throw new Error(`FAIL: contrast probe is missing its element: ${probe.selector}`);
  if ("hidden" in result) throw new Error(`FAIL: contrast probe found an element that is not rendered: ${probe.selector}`);
  return result;
}

function parseColor(value: string): Rgba {
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match?.[1]) throw new Error(`FAIL: could not parse computed colour ${JSON.stringify(value)}`);
  const parts = match[1]
    .split(/[,/]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return { r: Number(parts[0]), g: Number(parts[1]), b: Number(parts[2]), a: parts.length > 3 ? Number(parts[3]) : 1 };
}

function composite(foreground: Rgba, background: Rgb): Rgb {
  return {
    r: foreground.r * foreground.a + background.r * (1 - foreground.a),
    g: foreground.g * foreground.a + background.g * (1 - foreground.a),
    b: foreground.b * foreground.a + background.b * (1 - foreground.a),
  };
}

function luminance({ r, g, b }: Rgb): number {
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(foreground: Rgb, background: Rgb): number {
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function assertContrast(session: BrowserSession, probe: ContrastProbe): void {
  const measured = measure(session, probe);
  const foreground = composite(parseColor(measured.target), measured.background);
  const value = ratio(foreground, measured.background);
  console.log(`    ${probe.label}: ${value.toFixed(2)}:1 (minimum ${probe.minimum}:1)`);
  if (value < probe.minimum) {
    throw new Error(`FAIL: ${probe.label} is ${value.toFixed(2)}:1, below the ${probe.minimum}:1 WCAG minimum (colour ${measured.target})`);
  }
}

export function runContrastFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 12. Verifying WCAG contrast ratios in rendered states");
  const fixtureDir = mkdtempSync(join(tmpdir(), "taxharness-contrast-"));
  const fixturePath = join(fixtureDir, "contrast-probe.txt");
  writeFileSync(fixturePath, "contrast probe\n");
  try {
    session.run(["set", "viewport", "1280", "900"]);
    openWorkbenchWithSample(session, baseUrl);
    session.clickButton("4. File");
    session.waitFn("!!document.querySelector('.efile-tabs button.active')");
    for (const probe of WORKSPACE_PROBES.filter((entry) => entry.selector !== ".file-chip-size")) assertContrast(session, probe);

    session.clickButton("1. Documents");
    session.upload(".dropzone input[type=file][multiple]", [fixturePath]);
    session.waitFn("!!document.querySelector('.file-chip-size')");
    const fileChipProbe = WORKSPACE_PROBES.find((entry) => entry.selector === ".file-chip-size");
    if (fileChipProbe === undefined) throw new Error("FAIL: file chip probe is missing");
    assertContrast(session, fileChipProbe);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}
