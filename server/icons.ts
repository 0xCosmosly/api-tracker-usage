import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { findSvgIconProblem, PLUGIN_SVG_ICON_MAX_BYTES } from "@getpaseo/plugin";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const GENERATED_MARKER = 'data-generated="harness-sync-mask"';
const SAFE_PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_SVG_BYTES = PLUGIN_SVG_ICON_MAX_BYTES - 1024;

export interface DiscoveredIconSpec {
  id: string;
  label?: string;
  icon: string;
}

export function resolvePluginRootDir(): string {
  // server/icons.ts sits directly under <pluginRoot>/server/
  // The plugin runtime may load this module bundled, where import.meta.dirname is undefined.
  const here =
    import.meta.dirname ??
    (import.meta.url?.startsWith("file:") ? path.dirname(fileURLToPath(import.meta.url)) : undefined);
  if (here && path.basename(here) === "server") return path.resolve(here, "..");
  const home = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
  return path.join(home, "plugins", "harness-sync-usage");
}

export function resolveHarnessSyncResourcesDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs: string[] = [];
  const custom = env.HARNESS_SYNC_RESOURCES_DIR?.trim();
  if (custom) dirs.push(path.resolve(custom));
  dirs.push("/Applications/Harness Sync.app/Contents/Resources");
  dirs.push(path.join(os.homedir(), "Applications", "Harness Sync.app", "Contents", "Resources"));
  return [...new Set(dirs)];
}

interface DecodedPng {
  width: number;
  height: number;
  mask: Uint8Array;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterScanlines(
  raw: Uint8Array,
  width: number,
  height: number,
  bytesPerPixel: number,
  stride: number,
): Uint8Array {
  const out = new Uint8Array(height * stride);
  let srcOffset = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[srcOffset++] ?? 0;
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcOffset++] ?? 0;
      const a = x >= bytesPerPixel ? out[rowStart + x - bytesPerPixel]! : 0;
      const b = y > 0 ? out[prevStart + x]! : 0;
      const c = y > 0 && x >= bytesPerPixel ? out[prevStart + x - bytesPerPixel]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      out[rowStart + x] = recon;
    }
  }
  return out;
}

/**
 * Decodes a standard 8-bit or 16-bit non-interlaced PNG into a binary alpha/foreground mask.
 */
export function decodePngMask(buffer: Buffer): DecodedPng | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) break;
    const chunk = buffer.subarray(dataStart, dataEnd);

    if (type === "IHDR" && length >= 13) {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8]!;
      colorType = chunk[9]!;
      const compression = chunk[10]!;
      const filterMethod = chunk[11]!;
      interlace = chunk[12]!;
      if (compression !== 0 || filterMethod !== 0 || interlace !== 0) return null;
      if (bitDepth !== 8 && bitDepth !== 16) return null;
    } else if (type === "PLTE") {
      palette = chunk;
    } else if (type === "tRNS") {
      trns = chunk;
    } else if (type === "IDAT") {
      idatChunks.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || width > 2048 || height > 2048 || idatChunks.length === 0) {
    return null;
  }

  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0) return null;
  if (colorType === 3 && bitDepth !== 8) return null;

  const bytesPerSample = bitDepth / 8;
  const bytesPerPixel = channels * bytesPerSample;
  const stride = width * bytesPerPixel;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }
  if (inflated.length < height * (stride + 1)) return null;

  const pixels = unfilterScanlines(inflated, width, height, bytesPerPixel, stride);
  const mask = new Uint8Array(width * height);
  const hasExplicitAlpha = colorType === 4 || colorType === 6 || (colorType === 3 && trns !== null);

  if (hasExplicitAlpha) {
    for (let y = 0; y < height; y++) {
      const row = y * stride;
      for (let x = 0; x < width; x++) {
        const px = row + x * bytesPerPixel;
        let alpha = 255;
        if (colorType === 4) {
          alpha = pixels[px + bytesPerSample]!;
        } else if (colorType === 6) {
          alpha = pixels[px + 3 * bytesPerSample]!;
        } else if (colorType === 3 && trns) {
          const idx = pixels[px]!;
          alpha = idx < trns.length ? trns[idx]! : 255;
        }
        mask[y * width + x] = alpha >= 128 ? 1 : 0;
      }
    }
    return { width, height, mask };
  }

  // Opaque PNG fallback: compare luminance against corner background.
  const lumAt = (x: number, y: number): number => {
    const px = y * stride + x * bytesPerPixel;
    if (colorType === 0) return pixels[px]!;
    if (colorType === 2) {
      const r = pixels[px]!;
      const g = pixels[px + bytesPerSample]!;
      const b = pixels[px + 2 * bytesPerSample]!;
      return 0.299 * r + 0.587 * g + 0.114 * b;
    }
    if (colorType === 3 && palette) {
      const idx = pixels[px]! * 3;
      if (idx + 2 < palette.length) {
        return 0.299 * palette[idx]! + 0.587 * palette[idx + 1]! + 0.114 * palette[idx + 2]!;
      }
    }
    return 255;
  };
  const cornerAvg =
    (lumAt(0, 0) + lumAt(width - 1, 0) + lumAt(0, height - 1) + lumAt(width - 1, height - 1)) / 4;
  const darkForeground = cornerAvg >= 128;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const lum = lumAt(x, y);
      mask[y * width + x] = (darkForeground ? lum < 128 : lum >= 128) ? 1 : 0;
    }
  }
  return { width, height, mask };
}

function downsampleMask(src: DecodedPng): DecodedPng {
  const width = Math.max(1, Math.floor(src.width / 2));
  const height = Math.max(1, Math.floor(src.height / 2));
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = x * 2;
      const sy = y * 2;
      let count = 0;
      for (let dy = 0; dy < 2 && sy + dy < src.height; dy++) {
        for (let dx = 0; dx < 2 && sx + dx < src.width; dx++) {
          count += src.mask[(sy + dy) * src.width + (sx + dx)]!;
        }
      }
      mask[y * width + x] = count >= 2 ? 1 : 0;
    }
  }
  return { width, height, mask };
}

function maskToSvg(decoded: DecodedPng): string | null {
  const { width, height, mask } = decoded;
  const filled = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;

  // Directed boundary edges on the integer grid (clockwise around filled pixels).
  type Point = [number, number];
  const keyOf = (x: number, y: number) => `${x},${y}`;
  const outgoing = new Map<string, Point[]>();
  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    const k = keyOf(x1, y1);
    const list = outgoing.get(k);
    if (list) list.push([x2, y2]);
    else outgoing.set(k, [[x2, y2]]);
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) addEdge(x, y, x + 1, y);
      if (!filled(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      if (!filled(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      if (!filled(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  if (outgoing.size === 0) return null;

  const loops: Point[][] = [];
  for (const [startKey, targets] of outgoing) {
    while (targets.length > 0) {
      const [sx, sy] = startKey.split(",").map(Number) as [number, number];
      let cx = sx;
      let cy = sy;
      let next = targets.pop()!;
      if (targets.length === 0) outgoing.delete(startKey);
      let dx = next[0] - cx;
      let dy = next[1] - cy;
      const pts: Point[] = [[cx, cy]];
      cx = next[0];
      cy = next[1];

      while (cx !== sx || cy !== sy) {
        pts.push([cx, cy]);
        const curKey = keyOf(cx, cy);
        const candidates = outgoing.get(curKey);
        if (!candidates || candidates.length === 0) break;

        // Prefer right/straight turn to avoid self-crossing at checkerboard corners.
        let pickIdx = 0;
        if (candidates.length > 1) {
          const rightDx = -dy;
          const rightDy = dx;
          const preferred = candidates.findIndex(
            ([nx, ny]) => nx - cx === rightDx && ny - cy === rightDy,
          );
          if (preferred !== -1) pickIdx = preferred;
        }
        next = candidates.splice(pickIdx, 1)[0]!;
        if (candidates.length === 0) outgoing.delete(curKey);
        dx = next[0] - cx;
        dy = next[1] - cy;
        cx = next[0];
        cy = next[1];
      }

      // Simplify collinear points.
      const simplified: Point[] = [];
      for (let i = 0; i < pts.length; i++) {
        const prev = pts[(i - 1 + pts.length) % pts.length]!;
        const curr = pts[i]!;
        const after = pts[(i + 1) % pts.length]!;
        const cross = (curr[0] - prev[0]) * (after[1] - curr[1]) - (curr[1] - prev[1]) * (after[0] - curr[0]);
        if (cross !== 0) simplified.push(curr);
      }
      if (simplified.length >= 3) loops.push(simplified);
    }
  }

  if (loops.length === 0) return null;
  const pathData = loops
    .map((loop) => `M${loop[0]![0]} ${loop[0]![1]}${loop.slice(1).map(([x, y]) => `L${x} ${y}`).join("")}Z`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" fill="currentColor" fill-rule="evenodd" ${GENERATED_MARKER}><path d="${pathData}"/></svg>`;
}

export function pngMaskBufferToSvg(buffer: Buffer): string | null {
  let decoded = decodePngMask(buffer);
  if (!decoded) return null;

  for (let attempt = 0; attempt < 4; attempt++) {
    const svg = maskToSvg(decoded);
    if (!svg) return null;
    if (Buffer.byteLength(svg, "utf8") <= MAX_SVG_BYTES && findSvgIconProblem(svg) === null) {
      return svg;
    }
    if (decoded.width <= 16 || decoded.height <= 16) break;
    decoded = downsampleMask(decoded);
  }
  return null;
}

function shouldRegenerateSvg(destPath: string, sourceMtimeMs: number): boolean {
  try {
    const destStat = statSync(destPath);
    if (destStat.mtimeMs >= sourceMtimeMs) return false;
    const existing = readFileSync(destPath, "utf8");
    return existing.includes(GENERATED_MARKER);
  } catch {
    // Missing destination file -> generate it.
    return true;
  }
}

function findSourceAsset(
  id: string,
  resourceDirs: readonly string[],
): { kind: "svg" | "mask"; path: string; mtimeMs: number } | null {
  const lowerId = id.toLowerCase();
  for (const dir of resourceDirs) {
    for (const candidate of [`${lowerId}.svg`, `${id}.svg`]) {
      const fullPath = path.join(dir, candidate);
      try {
        const st = statSync(fullPath);
        if (st.isFile()) return { kind: "svg", path: fullPath, mtimeMs: st.mtimeMs };
      } catch {
        // Ignore missing candidate.
      }
    }
    for (const candidate of [`${lowerId}-mask.png`, `${id}-mask.png`]) {
      const fullPath = path.join(dir, candidate);
      try {
        const st = statSync(fullPath);
        if (st.isFile()) return { kind: "mask", path: fullPath, mtimeMs: st.mtimeMs };
      } catch {
        // Ignore missing candidate.
      }
    }
  }
  return null;
}

/**
 * Ensures `icons/<id>.svg` exists inside the plugin directory whenever a source SVG or
 * `<id>-mask.png` is available in Harness Sync's app bundle. Returns a plugin-relative icon path.
 */
export function ensureProviderIcon(
  id: string,
  pluginRootDir = resolvePluginRootDir(),
  resourceDirs = resolveHarnessSyncResourcesDirs(),
): string {
  const safeId = id.trim().toLowerCase();
  if (!SAFE_PROVIDER_ID.test(safeId)) return "icon.svg";

  const iconsDir = path.join(pluginRootDir, "icons");
  const relPath = `icons/${safeId}.svg`;
  const destPath = path.join(iconsDir, `${safeId}.svg`);

  const source = findSourceAsset(safeId, resourceDirs);
  if (source && shouldRegenerateSvg(destPath, source.mtimeMs)) {
    try {
      let svg: string | null = null;
      if (source.kind === "svg") {
        const raw = readFileSync(source.path, "utf8");
        if (findSvgIconProblem(raw) === null) {
          svg = raw.replace(/<svg\b/i, `<svg ${GENERATED_MARKER}`);
          if (findSvgIconProblem(svg) !== null) svg = raw;
        }
      } else {
        svg = pngMaskBufferToSvg(readFileSync(source.path));
      }

      if (svg && findSvgIconProblem(svg) === null) {
        mkdirSync(iconsDir, { recursive: true });
        writeFileSync(destPath, svg, "utf8");
      }
    } catch (error) {
      console.error(`[harness-sync-usage] failed to generate icon for ${safeId}:`, error);
    }
  }

  try {
    const content = readFileSync(destPath, "utf8");
    if (findSvgIconProblem(content) === null) return relPath;
  } catch {
    // Fall back to the plugin's main icon.
  }
  return "icon.svg";
}

/**
 * Discovers provider IDs directly from Harness Sync's app Resources (`*-mask.png` / `*.svg`)
 * so newly shipped Harness Sync providers get dedicated sources and icons automatically.
 */
export function scanResourceProviderIds(resourceDirs = resolveHarnessSyncResourcesDirs()): string[] {
  const ids = new Set<string>();
  for (const dir of resourceDirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const lower = name.toLowerCase();
      if (lower.endsWith("-mask.png")) {
        const id = lower.slice(0, -"-mask.png".length);
        if (SAFE_PROVIDER_ID.test(id)) ids.add(id);
      } else if (lower.endsWith(".svg")) {
        const id = lower.slice(0, -".svg".length);
        if (SAFE_PROVIDER_ID.test(id)) ids.add(id);
      }
    }
  }
  return [...ids];
}
