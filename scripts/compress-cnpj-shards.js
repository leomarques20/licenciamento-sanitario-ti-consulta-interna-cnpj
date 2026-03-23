#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");

const ROOT_DIR = path.resolve(__dirname, "..");
const CNPJ_DIR = path.join(ROOT_DIR, "public", "dados", "cnpj");
const MANIFEST_PATH = path.join(CNPJ_DIR, "manifest.json");
const KEEP_JSON = /^(1|true|yes|on)$/i.test(String(process.env.KEEP_JSON || ""));
const BROTLI_QUALITY = Number.isFinite(Number(process.env.BROTLI_QUALITY))
  ? Math.max(0, Math.min(11, Math.floor(Number(process.env.BROTLI_QUALITY))))
  : 11;

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

function listShardJsonFiles() {
  const names = fs.readdirSync(CNPJ_DIR);
  return names
    .filter((name) => /^cnpj_(estab|empresas)_shard_\d+\.json$/i.test(name))
    .map((name) => path.join(CNPJ_DIR, name))
    .sort();
}

async function compressFileToBrotli(sourcePath) {
  const outPath = `${sourcePath}.br`;
  await pipeline(
    fs.createReadStream(sourcePath),
    zlib.createBrotliCompress({
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
      },
    }),
    fs.createWriteStream(outPath)
  );
  return outPath;
}

async function main() {
  const files = listShardJsonFiles();
  if (!files.length) {
    console.log("Nenhum shard JSON encontrado para compressao.");
    return;
  }

  let totalJson = 0;
  let totalBr = 0;

  for (const filePath of files) {
    const before = fs.statSync(filePath).size;
    const outPath = await compressFileToBrotli(filePath);
    const after = fs.statSync(outPath).size;

    totalJson += before;
    totalBr += after;

    if (!KEEP_JSON) {
      fs.rmSync(filePath, { force: true });
    }

    console.log(
      `${path.basename(filePath)} -> ${path.basename(outPath)} | antes=${formatBytes(
        before
      )} | depois=${formatBytes(after)} | reducao=${formatBytes(before - after)}`
    );
  }

  if (fs.existsSync(MANIFEST_PATH)) {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
    manifest.shardCompression = "br";
    manifest.keepJson = KEEP_JSON;
    fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }

  console.log(
    `TOTAL | antes=${formatBytes(totalJson)} | depois=${formatBytes(totalBr)} | reducao=${formatBytes(
      totalJson - totalBr
    )} | keep_json=${KEEP_JSON}`
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
