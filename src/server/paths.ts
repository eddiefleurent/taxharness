import { lstatSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

export {
  findLocalFormsDir,
  loadLocalTemplate,
  localTemplatePath,
  readLocalPdfTemplate,
  resolveLocalFormsDir,
  resolveLocalTemplate,
} from "../workspace/local-templates.js";

function staysInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("../") && !isAbsolute(rel);
}

export function isFileInside(distDir: string, candidate: string): boolean {
  const root = resolve(distDir);
  const target = resolve(candidate);
  if (!staysInside(root, target)) return false;
  try {
    const stat = lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    return staysInside(realpathSync(root), realpathSync(target));
  } catch {
    return false;
  }
}

export function distFilePath(distDir: string, pathname: string): string | null {
  const fallback = join(distDir, "index.html");
  const rel = pathname.replace(/^\/+|\/+$/g, "");
  if (rel !== "") {
    const candidates = [join(distDir, rel), join(distDir, rel, "index.html"), join(distDir, `${rel}.html`)];
    const match = candidates.find((candidate) => isFileInside(distDir, candidate));
    if (match !== undefined) return match;
    if (rel.startsWith("assets/") || extname(rel)) return null;
  }
  return isFileInside(distDir, fallback) ? fallback : null;
}
