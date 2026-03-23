#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "..");
const OUTPUT_DIR = path.join(ROOT_DIR, "public", "dados", "cnpj");
const MUNICIPIOS_IBGE_PATH = path.join(ROOT_DIR, "public", "dados", "municipios_ibge.json");
const SHARD_IDS = Array.from({ length: 10 }, (_, i) => String(i));
const ESTAB_SHARD_PREFIX = "cnpj_estab_shard_";
const EMP_SHARD_PREFIX = "cnpj_empresas_shard_";
const LEGACY_SHARD_PREFIX = "cnpj_mg_shard_";

const MUNICIPIO_ALIASES = {
  "AMPARO DA SERRA": "AMPARO DO SERRA",
  BRASOPOLIS: "BRAZOPOLIS",
};

function toDigits(value, maxLen = Infinity) {
  const digits = String(value || "").replace(/\D/g, "");
  return Number.isFinite(maxLen) && maxLen > 0 ? digits.slice(0, maxLen) : digits;
}

function cleanText(value) {
  return String(value || "").trim();
}

function normalizeName(value) {
  return cleanText(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .toUpperCase();
}

function normalizeSecondaryList(value) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
    ? value.split(",")
    : [];
  const result = [];
  const seen = new Set();

  source.forEach((item) => {
    const isObject = item && typeof item === "object";
    const code = toDigits(isObject ? item?.codigo || item?.code || item?.cnae : item, 7);
    if (!code || seen.has(code)) return;
    seen.add(code);
    result.push(code);
  });

  return result;
}

function loadMunicipioNameToCodeMap() {
  const raw = JSON.parse(fs.readFileSync(MUNICIPIOS_IBGE_PATH, "utf8"));
  const index = new Map();

  Object.entries(raw || {}).forEach(([name, code]) => {
    const key = normalizeName(name);
    const value = toDigits(code, 6);
    if (key && value) index.set(key, value);
  });

  Object.entries(MUNICIPIO_ALIASES).forEach(([alias, target]) => {
    const targetKey = normalizeName(target);
    const aliasKey = normalizeName(alias);
    if (index.has(targetKey)) {
      index.set(aliasKey, index.get(targetKey));
    }
  });

  return index;
}

function normalizeRecord(raw, municipioNameToCode) {
  const cnpj = toDigits(raw?.cnpj || raw?.CNPJ, 14);
  if (cnpj.length !== 14) return null;

  const uf = cleanText(raw?.uf || raw?.estado || raw?.endereco?.uf).toUpperCase();
  if (uf && uf !== "MG") return null;

  const basico = cnpj.slice(0, 8);
  const municipioNome = cleanText(
    raw?.municipio || raw?.municipio_nome || raw?.municipioNome || raw?.endereco?.municipio
  );
  const municipioIbge = municipioNameToCode.get(normalizeName(municipioNome)) || "";
  const cnaesSecundarios = normalizeSecondaryList(raw?.cnaesSecundarios || raw?.cnaes_secundarios || raw?.cnaes);
  const cnaeFiscal = toDigits(raw?.cnaeFiscal || raw?.cnae_fiscal || raw?.cnaePrincipal || raw?.cnae_principal, 7);

  const normalized = {
    cnpj,
    basico,
    razaoSocial: cleanText(raw?.razaoSocial || raw?.razao_social || raw?.razao || raw?.nome_empresarial),
    municipioIbge,
    cnaeFiscal: cnaeFiscal || cnaesSecundarios[0] || "",
    cnaesSecundarios,
  };

  if (!normalized.razaoSocial) return null;
  return normalized;
}

function readInputRecords(filePath) {
  const source = JSON.parse(fs.readFileSync(filePath, "utf8"));

  if (Array.isArray(source)) {
    return source;
  }

  if (source && typeof source === "object") {
    if (Array.isArray(source.registros)) return source.registros;
    if (Array.isArray(source.data)) return source.data;

    // formato mapa por CNPJ
    return Object.entries(source).map(([cnpj, value]) => ({ cnpj, ...(value || {}) }));
  }

  return [];
}

function ensureOutputFiles() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function buildShardMaps(records, municipioNameToCode) {
  const estabShards = new Map(SHARD_IDS.map((id) => [id, {}]));
  const empShards = new Map(SHARD_IDS.map((id) => [id, {}]));
  const unmatchedMunicipios = new Set();

  records.forEach((raw) => {
    const normalized = normalizeRecord(raw, municipioNameToCode);
    if (!normalized) return;

    if (!normalized.municipioIbge) {
      const name = cleanText(raw?.municipio || raw?.municipio_nome || raw?.municipioNome || raw?.endereco?.municipio);
      if (name) unmatchedMunicipios.add(name);
    }

    const estabShardId = normalized.cnpj.slice(0, 1);
    const empShardId = normalized.basico.slice(0, 1);
    if (!estabShards.has(estabShardId) || !empShards.has(empShardId)) return;

    const municipio = normalized.municipioIbge ? Number(normalized.municipioIbge) : null;
    const secundarios = normalized.cnaesSecundarios.length > 0 ? normalized.cnaesSecundarios.join(",") : "";
    const estabPayload = [municipio, normalized.cnaeFiscal || ""];
    if (secundarios) {
      estabPayload.push(secundarios);
    }

    estabShards.get(estabShardId)[normalized.cnpj] = estabPayload;

    const empShard = empShards.get(empShardId);
    if (!empShard[normalized.basico] || !empShard[normalized.basico].trim()) {
      empShard[normalized.basico] = normalized.razaoSocial;
    }
  });

  return { estabShards, empShards, unmatchedMunicipios: Array.from(unmatchedMunicipios).sort() };
}

function writeShards(shards, prefix) {
  return SHARD_IDS.reduce((acc, id) => {
    const payload = shards.get(id) || {};
    const shardPath = path.join(OUTPUT_DIR, `${prefix}${id}.json`);
    fs.writeFileSync(shardPath, `${JSON.stringify(payload)}\n`, "utf8");
    return acc + Object.keys(payload).length;
  }, 0);
}

function removeLegacyShards() {
  SHARD_IDS.forEach((id) => {
    const legacyPath = path.join(OUTPUT_DIR, `${LEGACY_SHARD_PREFIX}${id}.json`);
    if (fs.existsSync(legacyPath)) {
      fs.rmSync(legacyPath, { force: true });
    }
  });
}

function writeManifest(estabTotal, empTotal) {
  const manifest = {
    schemaVersion: 3,
    format: "deduplicated-v2",
    registrosMG: estabTotal,
    empresasMG: empTotal,
    estabelecimentosShards: SHARD_IDS.map((id) => `${ESTAB_SHARD_PREFIX}${id}.json`),
    empresasShards: SHARD_IDS.map((id) => `${EMP_SHARD_PREFIX}${id}.json`),
    fields: {
      estabelecimento: {
        value: "[m, p, s?]",
        m: "municipio IBGE (6 digitos, inteiro ou null)",
        p: "CNAE principal (7 digitos)",
        s: "CNAEs secundarios em string csv (opcional)",
      },
      empresa: {
        key: "basico (8 digitos)",
        value: "razao social",
      },
    },
  };
  fs.writeFileSync(path.join(OUTPUT_DIR, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error("Uso: node scripts/shard-cnpj-mg.js <arquivo-origem.json>");
    process.exit(1);
  }

  const absoluteInputPath = path.resolve(process.cwd(), inputPath);
  if (!fs.existsSync(absoluteInputPath)) {
    console.error(`Arquivo não encontrado: ${absoluteInputPath}`);
    process.exit(1);
  }

  ensureOutputFiles();
  const municipioNameToCode = loadMunicipioNameToCodeMap();
  const inputRecords = readInputRecords(absoluteInputPath);
  const { estabShards, empShards, unmatchedMunicipios } = buildShardMaps(inputRecords, municipioNameToCode);
  const estabTotal = writeShards(estabShards, ESTAB_SHARD_PREFIX);
  const empTotal = writeShards(empShards, EMP_SHARD_PREFIX);
  writeManifest(estabTotal, empTotal);
  removeLegacyShards();

  if (unmatchedMunicipios.length > 0) {
    const unmatchedPath = path.join(OUTPUT_DIR, "municipios_nao_mapeados.json");
    fs.writeFileSync(unmatchedPath, `${JSON.stringify(unmatchedMunicipios, null, 2)}\n`, "utf8");
    console.log(`Municipios nao mapeados: ${unmatchedMunicipios.length} (ver ${unmatchedPath})`);
  } else {
    console.log("Municipios nao mapeados: 0");
  }

  console.log(`Estabelecimentos MG gravados: ${estabTotal}`);
  console.log(`Empresas MG gravadas: ${empTotal}`);
  console.log(`Destino: ${OUTPUT_DIR}`);
}

main();
