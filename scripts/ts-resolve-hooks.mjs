/**
 * Node ESM resolver for --experimental-strip-types tests.
 * Adds .ts to extensionless relative imports and maps @/ to src/.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function withTs(filePath) {
  if (existsSync(filePath)) return filePath;
  if (existsSync(`${filePath}.ts`)) return `${filePath}.ts`;
  if (existsSync(`${filePath}.tsx`)) return `${filePath}.tsx`;
  if (existsSync(`${filePath}.mjs`)) return `${filePath}.mjs`;
  if (existsSync(`${filePath}.js`)) return `${filePath}.js`;
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const mapped = withTs(join(process.cwd(), "src", specifier.slice(2)));
    if (mapped) {
      return nextResolve(pathToFileURL(mapped).href, context);
    }
  }

  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    !/\.(ts|tsx|js|mjs|cjs|json)(\?|$)/.test(specifier)
  ) {
    const parent = context.parentURL
      ? fileURLToPath(context.parentURL)
      : join(process.cwd(), "scripts", "index.js");
    const mapped = withTs(join(dirname(parent), specifier));
    if (mapped) {
      return nextResolve(pathToFileURL(mapped).href, context);
    }
  }

  if (specifier.endsWith(".json") && context.importAttributes?.type !== "json") {
    return nextResolve(specifier, {
      ...context,
      importAttributes: { ...context.importAttributes, type: "json" },
    });
  }

  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (
      error?.code === "ERR_MODULE_NOT_FOUND" &&
      !specifier.startsWith(".") &&
      !specifier.startsWith("@/") &&
      !specifier.endsWith(".js")
    ) {
      return nextResolve(`${specifier}.js`, context);
    }
    throw error;
  }
}

export async function load(url, context, nextLoad) {
  if (url.endsWith(".json") && context.importAttributes?.type !== "json") {
    return nextLoad(url, {
      ...context,
      format: "json",
      importAttributes: { ...context.importAttributes, type: "json" },
    });
  }
  return nextLoad(url, context);
}
