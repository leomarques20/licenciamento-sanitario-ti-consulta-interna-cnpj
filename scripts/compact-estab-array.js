#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const ROOT_DIR = path.resolve(__dirname, "..");
const CNPJ_DIR = path.join(ROOT_DIR, "public", "dados", "cnpj");
const ESTAB_SHARDS = Array.from({ length: 10 }, (_, i) =>
  path.join(CNPJ_DIR, `cnpj_estab_shard_${i}.json`)
);
const MANIFEST_PATH = path.join(CNPJ_DIR, "manifest.json");

function toDigits(value, maxLen = Infinity) {
  const digits = String(value || "").replace(/\D/g, "");
  return Number.isFinite(maxLen) && maxLen > 0 ? digits.slice(0, maxLen) : digits;
}

function normalizeSecCodes(value) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
    ? value.split(",")
    : [];
  const out = [];
  const seen = new Set();
  source.forEach((item) => {
    const code = toDigits(item, 7);
    if (!code || seen.has(code)) return;
    seen.add(code);
    out.push(code);
  });
  return out;
}

function compactEstabValue(rawValue) {
  if (Array.isArray(rawValue)) {
    const m = Number.isFinite(Number(rawValue[0])) ? Number(rawValue[0]) : null;
    const p = toDigits(rawValue[1], 7);
    const sec = normalizeSecCodes(rawValue[2]);
    const out = [m, p];
    if (sec.length > 0) out.push(sec.join(","));
    return out;
  }

  if (!rawValue || typeof rawValue !== "object") {
    return [null, ""];
  }

  const mCode = toDigits(
    rawValue.m || rawValue.municipio_ibge || rawValue.municipioCodigoIbge || rawValue.municipio_codigo_ibge,
    6
  );
  const pCode = toDigits(rawValue.p || rawValue.cnaeFiscal || rawValue.cnae_fiscal, 7);
  const sec = normalizeSecCodes(rawValue.s || rawValue.cnaesSecundarios || rawValue.cnaes_secundarios || rawValue.cnaes);
  const out = [mCode ? Number(mCode) : null, pCode || (sec[0] || "")];
  if (sec.length > 0) out.push(sec.join(","));
  return out;
}

async function compactShard(filePath) {
  if (!fs.existsSync(filePath)) return { before: 0, after: 0, records: 0 };

  const tmpPath = `${filePath}.tmp`;
  const inStream = fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: inStream, crlfDelay: Infinity });
  const out = fs.createWriteStream(tmpPath, { encoding: "utf8" });

  out.write("{\n");
  let first = true;
  let records = 0;

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === "{" || trimmed === "}") continue;

    const noComma = trimmed.endsWith(",") ? trimmed.slice(0, -1) : trimmed;
    const sepIdx = noComma.indexOf(":");
    if (sepIdx < 0) continue;

    const key = noComma.slice(0, sepIdx).trim();
    const valueText = noComma.slice(sepIdx + 1).trim();
    if (!key || !valueText) continue;

    let parsed;
    try {
      parsed = JSON.parse(valueText);
    } catch (err) {
      throw new Error(`Falha ao parsear ${path.basename(filePath)}: ${err.message}`);
    }

    const compacted = compactEstabValue(parsed);
    if (!first) out.write(",\n");
    first = false;
    out.write(`  ${key}: ${JSON.stringify(compacted)}`);
    records += 1;
  }

  out.write("\n}\n");
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));

  const before = fs.statSync(filePath).size;
  const after = fs.statSync(tmpPath).size;
  fs.renameSync(tmpPath, filePath);
  return { before, after, records };
}

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v.toFixed(u === 0 ? 0 : 2)} ${units[u]}`;
}

function updateManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) return;
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  manifest.schemaVersion = 3;
  manifest.format = "deduplicated-v2";
  manifest.fields = manifest.fields || {};
  manifest.fields.estabelecimento = {
    value: "[m, p, s?]",
    m: "municipio IBGE (6 digitos, inteiro ou null)",
    p: "CNAE principal (7 digitos)",
    s: "CNAEs secundarios em string csv (opcional)",
  };
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function main() {
  let totalBefore = 0;
  let totalAfter = 0;
  let totalRecords = 0;

  for (const filePath of ESTAB_SHARDS) {
    const result = await compactShard(filePath);
    totalBefore += result.before;
    totalAfter += result.after;
    totalRecords += result.records;
    if (result.before > 0) {
      console.log(
        `${path.basename(filePath)} | registros=${result.records} | antes=${formatBytes(
          result.before
        )} | depois=${formatBytes(result.after)} | reducao=${formatBytes(result.before - result.after)}`
      );
    }
  }

  updateManifest();
  console.log(
    `TOTAL ESTAB | registros=${totalRecords} | antes=${formatBytes(totalBefore)} | depois=${formatBytes(
      totalAfter
    )} | reducao=${formatBytes(totalBefore - totalAfter)}`
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
