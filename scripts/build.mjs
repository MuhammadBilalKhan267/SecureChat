import { build } from "esbuild";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile("public/manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
if (manifest.version !== pkg.version)
  throw Error("Manifest and package versions differ");
await mkdir("dist", { recursive: true });
await cp("public", "dist", { recursive: true });
const result = await build({
  entryPoints: {
    worker: "src/worker.ts",
    content: "src/content/index.ts",
    chat: "src/ui/chat.ts",
    settings: "src/ui/settings.ts",
  },
  platform: "browser",
  target: "chrome128",
  bundle: true,
  format: "iife",
  outdir: "dist",
  metafile: true,
  minifySyntax: true,
  legalComments: "eof",
  plugins: [
    {
      name: "exclude-unused-mls-suites",
      setup(build) {
        build.onResolve({ filter: /^(node:)?crypto$/ }, () => ({
          path: "crypto",
          namespace: "webcrypto",
        }));
        build.onLoad({ filter: /.*/, namespace: "webcrypto" }, () => ({
          contents: "export const webcrypto = globalThis.crypto",
        }));
        build.onResolve(
          {
            filter:
              /^@(hpke\/(dhkem-x448|chacha20poly1305|ml-kem)|noble\/curves\/)/,
          },
          (args) => {
            if (
              args.importer.includes("ts-mls") &&
              args.kind === "dynamic-import"
            )
              return { path: args.path, namespace: "unused-suite" };
          },
        );
        build.onLoad({ filter: /.*/, namespace: "unused-suite" }, () => ({
          contents: 'throw Error("Unsupported cipher suite")',
          loader: "js",
        }));
      },
    },
  ],
});
for (const output of Object.values(result.metafile.outputs)) {
  if (output.imports.length) throw Error("Unbundled import in extension");
}
const licenses = new Set();
for (const file of Object.keys(result.metafile.inputs)) {
  const match = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (match) licenses.add(match[1]);
}
const notices = [];
for (const dir of [...licenses].sort()) {
  for (const name of ["LICENSE", "LICENSE.txt", "LICENSE.md", "LICENSE-MIT"]) {
    const contents = await readFile(dir + "/" + name, "utf8").catch(() => null);
    if (contents) {
      notices.push(dir + "\n" + contents);
      break;
    }
  }
}
await writeFile("dist/NOTICE.txt", notices.join("\n\n"));
