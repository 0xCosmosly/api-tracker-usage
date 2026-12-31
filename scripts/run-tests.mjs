import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "hsu-test-run-"));

function rewriteRelativeImports(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") rewriteRelativeImports(full);
    } else if (entry.name.endsWith(".js")) {
      const src = readFileSync(full, "utf8");
      const patched = src.replace(/(from\s+["'])(\.\.?\/[^"']+?)(["'])/g, (_, pre, spec, post) => {
        return `${pre}${spec.endsWith(".js") ? spec : `${spec}.js`}${post}`;
      });
      if (patched !== src) writeFileSync(full, patched, "utf8");
    }
  }
}

try {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "package.json"), JSON.stringify({ type: "module" }));
  symlinkSync(path.join(root, "node_modules"), path.join(outDir, "node_modules"), "dir");

  const tscBin = path.join(root, "node_modules", ".bin", "tsc");
  const files = [
    "client/sidebar-sync.ts",
    "client/web.ts",
    "server/icons.ts",
    "server/routerplus.ts",
    "server/sidebar-sync.ts",
    "server/usage.ts",
    "shared/sidebar-sync.ts",
    "test/plugin.test.ts",
  ];
  execFileSync(
    tscBin,
    [
      "--noEmit",
      "false",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "bundler",
      "--skipLibCheck",
      "--outDir",
      outDir,
      ...files,
    ],
    { cwd: root, stdio: "inherit" },
  );

  rewriteRelativeImports(outDir);
  const res = spawnSync(process.execPath, ["--test", path.join(outDir, "test", "plugin.test.js")], {
    stdio: "inherit",
    env: {
      ...process.env,
      PASEO_HOME: path.join(outDir, "paseo-home"),
      API_TRACKER_ICLOUD_DRIVE_ROOT: path.join(outDir, "icloud-root"),
    },
  });
  process.exitCode = res.status ?? 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
