const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { URL } = require("url");
const fsp = fs.promises;

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.join(__dirname, "public");
const CNPJ_DATA_DIR = path.join(PUBLIC_DIR, "dados", "cnpj");
const CNPJ_MANIFEST_PATH = path.join(CNPJ_DATA_DIR, "manifest.json");
const MUNICIPIOS_IBGE_PATH = path.join(PUBLIC_DIR, "dados", "municipios_ibge.json");

const RATE_LIMIT_WINDOW_MS = toPositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
const RATE_LIMIT_MAX = toPositiveInt(process.env.RATE_LIMIT_MAX, 60);
const LOCAL_CNPJ_CACHE_TTL_MS = toPositiveInt(process.env.LOCAL_CNPJ_CACHE_TTL_MS, 300_000);
const LOCAL_CNPJ_REQUIRE_MG = !toBool(process.env.DISABLE_MG_ONLY_FILTER);
const TRUST_PROXY = toBool(process.env.TRUST_PROXY);
const FORCE_HSTS = toBool(process.env.FORCE_HSTS);
const CORS_ALLOW_ALL = toBool(process.env.CORS_ALLOW_ALL);
const CORS_ALLOWED_ORIGINS = new Set(
  String(process.env.CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
);
const ENABLE_CSP = !toBool(process.env.DISABLE_CSP);

const rateLimitStore = new Map();
const cnpjShardCache = new Map();
const cnpjMetaCache = {
  manifest: { value: null, expiresAt: 0 },
  municipioCodeNameMap: { value: null, expiresAt: 0 },
};

const SECURITY_HEADERS_BASE = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const CSP_HEADER =
  "default-src 'self'; " +
  "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://code.jquery.com https://cdnjs.cloudflare.com; " +
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com https://cdnjs.cloudflare.com; " +
  "font-src 'self' https://fonts.gstatic.com https://cdnjs.cloudflare.com data:; " +
  "img-src 'self' data: https://visadigital.saude.mg.gov.br https://www.gstatic.com; " +
  "connect-src 'self'; " +
  "object-src 'none'; " +
  "base-uri 'self'; " +
  "frame-ancestors 'none'; " +
  "form-action 'self';";

function toPositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function toBool(raw) {
  return /^(1|true|yes|on)$/i.test(String(raw || "").trim());
}

function contentTypeByExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "application/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".csv":
      return "text/csv; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  if (!TRUST_PROXY && !FORCE_HSTS) return false;
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  return FORCE_HSTS || proto === "https";
}

function normalizeIp(ip) {
  const value = String(ip || "").trim();
  if (value.startsWith("::ffff:")) return value.slice(7);
  return value || "unknown";
}

function getClientIp(req) {
  if (TRUST_PROXY) {
    const xff = String(req.headers["x-forwarded-for"] || "");
    if (xff) {
      const first = xff.split(",")[0].trim();
      if (first) return normalizeIp(first);
    }
  }
  return normalizeIp(req.socket?.remoteAddress || "");
}

function resolveCorsOrigin(req) {
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return null;
  if (CORS_ALLOW_ALL) return "*";
  if (CORS_ALLOWED_ORIGINS.has(origin)) return origin;
  return null;
}

function withBaseHeaders(req, extra = {}) {
  const headers = {
    ...SECURITY_HEADERS_BASE,
    ...extra,
  };

  if (ENABLE_CSP) {
    headers["Content-Security-Policy"] = CSP_HEADER;
  }

  if (isHttps(req)) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }

  const corsOrigin = resolveCorsOrigin(req);
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type, Accept";
    headers["Access-Control-Max-Age"] = "600";
    headers.Vary = "Origin";
  }

  return headers;
}

function sendJson(req, res, statusCode, body, extraHeaders = {}) {
  res.writeHead(
    statusCode,
    withBaseHeaders(req, {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    })
  );
  res.end(JSON.stringify(body));
}

function sendText(req, res, statusCode, text, extraHeaders = {}) {
  res.writeHead(
    statusCode,
    withBaseHeaders(req, {
      "Content-Type": "text/plain; charset=utf-8",
      ...extraHeaders,
    })
  );
  res.end(text);
}

function cleanupRateLimitStore(now) {
  if (rateLimitStore.size < 5000) return;
  for (const [ip, entry] of rateLimitStore) {
    if (entry.resetAt <= now) {
      rateLimitStore.delete(ip);
    }
  }
}

function checkRateLimit(ip) {
  const now = Date.now();
  cleanupRateLimitStore(now);

  let entry = rateLimitStore.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
  }

  entry.count += 1;
  rateLimitStore.set(ip, entry);

  return {
    limited: entry.count > RATE_LIMIT_MAX,
    remaining: Math.max(0, RATE_LIMIT_MAX - entry.count),
    resetAt: entry.resetAt,
  };
}

function isValidCnpj(cnpj) {
  if (!/^\d{14}$/.test(cnpj)) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;

  const calc = (base, factors) => {
    let sum = 0;
    for (let i = 0; i < factors.length; i += 1) {
      sum += Number(base[i]) * factors[i];
    }
    const mod = sum % 11;
    return mod < 2 ? 0 : 11 - mod;
  };

  const d1 = calc(cnpj, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = calc(cnpj, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d1 === Number(cnpj[12]) && d2 === Number(cnpj[13]);
}

function normalizeDigits(value, maxLen = Infinity) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!Number.isFinite(maxLen) || maxLen <= 0) return digits;
  return digits.slice(0, maxLen);
}

function normalizeUf(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeText(value) {
  return String(value || "").trim();
}

function getLocalCnpjShardId(cnpj) {
  return String(cnpj || "").slice(0, 1) || "0";
}

function getEmpresaShardIdByBasico(basico) {
  return String(basico || "").slice(0, 1) || "0";
}

function getLegacyLocalCnpjShardPath(shardId) {
  return path.join(CNPJ_DATA_DIR, `cnpj_mg_shard_${shardId}.json`);
}

function getManifestShardName(manifest, key, shardId, fallbackPrefix) {
  const list = Array.isArray(manifest?.[key]) ? manifest[key] : null;
  const idx = Number(shardId);
  if (list && Number.isInteger(idx) && idx >= 0 && idx < list.length && list[idx]) {
    return String(list[idx]);
  }
  return `${fallbackPrefix}${shardId}.json`;
}

function getDedupEstabShardPath(manifest, shardId) {
  const name = getManifestShardName(manifest, "estabelecimentosShards", shardId, "cnpj_estab_shard_");
  return path.join(CNPJ_DATA_DIR, name);
}

function getDedupEmpresaShardPath(manifest, shardId) {
  const name = getManifestShardName(manifest, "empresasShards", shardId, "cnpj_empresas_shard_");
  return path.join(CNPJ_DATA_DIR, name);
}

async function readLocalCnpjCachedJson(cacheKey, filePath) {
  const now = Date.now();
  const cached = cnpjShardCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const candidates = [filePath, `${filePath}.br`, `${filePath}.gz`];
  let parsed = {};

  for (const candidate of candidates) {
    try {
      const rawBuffer = await fsp.readFile(candidate);
      let jsonText = "";
      if (candidate.endsWith(".br")) {
        jsonText = zlib.brotliDecompressSync(rawBuffer).toString("utf8");
      } else if (candidate.endsWith(".gz")) {
        jsonText = zlib.gunzipSync(rawBuffer).toString("utf8");
      } else {
        jsonText = rawBuffer.toString("utf8");
      }
      parsed = jsonText ? JSON.parse(jsonText) : {};
      break;
    } catch (err) {
      if (err && err.code === "ENOENT") {
        continue;
      }
      throw err;
    }
  }

  cnpjShardCache.set(cacheKey, { data: parsed, expiresAt: now + LOCAL_CNPJ_CACHE_TTL_MS });
  return parsed;
}

async function readLegacyLocalCnpjShard(shardId) {
  const cacheKey = `legacy:${shardId}`;
  return readLocalCnpjCachedJson(cacheKey, getLegacyLocalCnpjShardPath(shardId));
}

async function readLocalCnpjManifest() {
  const now = Date.now();
  if (cnpjMetaCache.manifest.value && cnpjMetaCache.manifest.expiresAt > now) {
    return cnpjMetaCache.manifest.value;
  }

  let manifest = {};
  try {
    const raw = await fsp.readFile(CNPJ_MANIFEST_PATH, "utf8");
    manifest = JSON.parse(raw);
  } catch (err) {
    if (!(err && err.code === "ENOENT")) throw err;
  }

  cnpjMetaCache.manifest = { value: manifest, expiresAt: now + LOCAL_CNPJ_CACHE_TTL_MS };
  return manifest;
}

function normalizeMunicipioCode(value) {
  return normalizeDigits(value, 6);
}

async function readMunicipioCodeNameMap() {
  const now = Date.now();
  if (cnpjMetaCache.municipioCodeNameMap.value && cnpjMetaCache.municipioCodeNameMap.expiresAt > now) {
    return cnpjMetaCache.municipioCodeNameMap.value;
  }

  let map = new Map();
  try {
    const raw = await fsp.readFile(MUNICIPIOS_IBGE_PATH, "utf8");
    const source = JSON.parse(raw);
    if (source && typeof source === "object") {
      map = new Map(
        Object.entries(source)
          .map(([name, code]) => [normalizeMunicipioCode(code), normalizeText(name)])
          .filter(([code, name]) => code && name)
      );
    }
  } catch (err) {
    if (!(err && err.code === "ENOENT")) throw err;
  }

  cnpjMetaCache.municipioCodeNameMap = { value: map, expiresAt: now + LOCAL_CNPJ_CACHE_TTL_MS };
  return map;
}

function isDeduplicatedManifest(manifest) {
  return (
    Number(manifest?.schemaVersion || 1) >= 2 &&
    Array.isArray(manifest?.estabelecimentosShards) &&
    Array.isArray(manifest?.empresasShards)
  );
}

function normalizeSecondaryCnaeList(value) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
    ? value.split(",")
    : [];

  const result = [];
  const seen = new Set();

  source.forEach((item) => {
    const isObject = item && typeof item === "object";
    const codigo = normalizeDigits(
      isObject ? item.codigo || item.code || item.cnae : item,
      7
    );
    if (!codigo || seen.has(codigo)) return;
    seen.add(codigo);

    const descricao = normalizeText(
      isObject ? item.descricao || item.description || item.desc : ""
    );
    result.push({ codigo, descricao });
  });

  return result;
}

function normalizeSecondaryCnaeCodes(value) {
  return normalizeSecondaryCnaeList(value).map((item) => item.codigo);
}

function normalizeLocalCnpjRecord(rawRecord, cnpj) {
  if (!rawRecord || typeof rawRecord !== "object") return null;

  const uf = normalizeUf(rawRecord.uf || rawRecord.estado || rawRecord?.endereco?.uf || "MG");
  if (LOCAL_CNPJ_REQUIRE_MG && uf && uf !== "MG") return null;

  const municipality =
    normalizeText(rawRecord.municipio || rawRecord.municipioNome || rawRecord.municipio_nome || rawRecord?.endereco?.municipio);
  const cnaePrincipalCodigo = normalizeDigits(
    rawRecord.cnaeFiscal || rawRecord.cnae_fiscal || rawRecord.cnaePrincipal || rawRecord.cnae_principal,
    7
  );
  const cnaePrincipalDescricao = normalizeText(
    rawRecord.cnaeFiscalDescricao ||
      rawRecord.cnae_fiscal_descricao ||
      rawRecord.cnaePrincipalDescricao ||
      rawRecord.cnae_principal_descricao
  );

  const cnaesSecundarios = normalizeSecondaryCnaeList(
    rawRecord.cnaesSecundarios || rawRecord.cnaes_secundarios || rawRecord.cnaes || []
  );

  const response = {
    cnpj,
    razao_social: normalizeText(rawRecord.razaoSocial || rawRecord.razao_social || rawRecord.razao || rawRecord.nome_empresarial),
    nome_fantasia: normalizeText(rawRecord.nomeFantasia || rawRecord.nome_fantasia || rawRecord.fantasia),
    municipio: municipality,
    uf: uf || "MG",
    cnae_fiscal: cnaePrincipalCodigo,
    cnae_fiscal_descricao: cnaePrincipalDescricao,
    cnaes_secundarios: cnaesSecundarios,
  };

  if (!response.razao_social && !response.nome_fantasia) return null;
  if (!response.cnae_fiscal && response.cnaes_secundarios.length > 0) {
    response.cnae_fiscal = response.cnaes_secundarios[0].codigo;
    response.cnae_fiscal_descricao = response.cnaes_secundarios[0].descricao;
  }
  return response;
}

function normalizeDeduplicatedEstabRecord(rawRecord, cnpj) {
  if (!rawRecord || typeof rawRecord !== "object") return null;

  if (Array.isArray(rawRecord)) {
    const municipioIbge = normalizeMunicipioCode(rawRecord[0]);
    const cnaeFiscal = normalizeDigits(rawRecord[1], 7);
    const cnaesSecundarios = normalizeSecondaryCnaeCodes(rawRecord[2] || "");
    const basico = normalizeDigits(cnpj, 14).slice(0, 8);

    if (!basico) return null;
    return {
      cnpj,
      basico,
      municipioIbge,
      cnaeFiscal: cnaeFiscal || cnaesSecundarios[0] || "",
      cnaesSecundarios,
    };
  }

  const basico = normalizeDigits(rawRecord.b || rawRecord.basico || cnpj.slice(0, 8), 8);
  const municipioIbge = normalizeMunicipioCode(
    rawRecord.m || rawRecord.municipio_ibge || rawRecord.municipioCodigoIbge || rawRecord.municipio_codigo_ibge
  );
  const cnaeFiscal = normalizeDigits(rawRecord.p || rawRecord.cnaeFiscal || rawRecord.cnae_fiscal, 7);
  const cnaesSecundarios = normalizeSecondaryCnaeCodes(
    rawRecord.s || rawRecord.cnaesSecundarios || rawRecord.cnaes_secundarios || rawRecord.cnaes || []
  );

  if (!basico) return null;
  return {
    cnpj,
    basico,
    municipioIbge,
    cnaeFiscal: cnaeFiscal || cnaesSecundarios[0] || "",
    cnaesSecundarios,
  };
}

function findRawRecordInShard(shardData, cnpj) {
  if (Array.isArray(shardData)) {
    return (
      shardData.find((item) => normalizeDigits(item?.cnpj, 14) === cnpj) ||
      null
    );
  }

  if (!shardData || typeof shardData !== "object") return null;
  if (Object.prototype.hasOwnProperty.call(shardData, cnpj)) {
    return shardData[cnpj];
  }
  return null;
}

function findRazaoSocialByBasico(shardData, basico) {
  if (Array.isArray(shardData)) {
    const found = shardData.find((item) => normalizeDigits(item?.basico || item?.b, 8) === basico);
    if (!found) return "";
    return normalizeText(found.razaoSocial || found.razao_social || found.razao || found.nome_empresarial || found.valor);
  }

  if (!shardData || typeof shardData !== "object") return "";
  if (!Object.prototype.hasOwnProperty.call(shardData, basico)) return "";

  const value = shardData[basico];
  if (typeof value === "string") return normalizeText(value);
  if (value && typeof value === "object") {
    return normalizeText(value.razaoSocial || value.razao_social || value.razao || value.nome_empresarial || value.value);
  }
  return "";
}

async function buildLocalCnpjResponseFromDedup(cnpj, manifest) {
  const estabShardId = getLocalCnpjShardId(cnpj);
  const estabShardPath = getDedupEstabShardPath(manifest, estabShardId);
  const estabShard = await readLocalCnpjCachedJson(`estab:${estabShardId}`, estabShardPath);
  const rawEstab = findRawRecordInShard(estabShard, cnpj);
  const estab = normalizeDeduplicatedEstabRecord(rawEstab, cnpj);
  if (!estab) return null;

  const empShardId = getEmpresaShardIdByBasico(estab.basico);
  const empShardPath = getDedupEmpresaShardPath(manifest, empShardId);
  const empShard = await readLocalCnpjCachedJson(`emp:${empShardId}`, empShardPath);
  const razaoSocial = findRazaoSocialByBasico(empShard, estab.basico);

  const municipioMap = await readMunicipioCodeNameMap();
  const municipioNome = municipioMap.get(estab.municipioIbge) || "";

  const cnaesSecundarios = estab.cnaesSecundarios.map((codigo) => ({ codigo, descricao: "" }));
  const response = {
    cnpj,
    razao_social: razaoSocial,
    nome_fantasia: "",
    municipio: municipioNome,
    uf: "MG",
    cnae_fiscal: estab.cnaeFiscal,
    cnae_fiscal_descricao: "",
    cnaes_secundarios: cnaesSecundarios,
  };

  if (!response.razao_social) return null;
  return response;
}

async function getLocalCnpjResponse(cnpj) {
  const manifest = await readLocalCnpjManifest();
  if (isDeduplicatedManifest(manifest)) {
    return buildLocalCnpjResponseFromDedup(cnpj, manifest);
  }

  const shardId = getLocalCnpjShardId(cnpj);
  const shardData = await readLegacyLocalCnpjShard(shardId);
  const rawRecord = findRawRecordInShard(shardData, cnpj);
  return normalizeLocalCnpjRecord(rawRecord, cnpj);
}

async function handleApiCnpj(req, res, parsedUrl) {
  if (req.method === "OPTIONS") {
    sendText(req, res, 204, "", { "Cache-Control": "no-store" });
    return;
  }

  if (req.method !== "GET") {
    sendJson(req, res, 405, { message: "Método não permitido." }, { "Cache-Control": "no-store" });
    return;
  }

  const ip = getClientIp(req);
  const rate = checkRateLimit(ip);
  const rateHeaders = {
    "X-RateLimit-Limit": String(RATE_LIMIT_MAX),
    "X-RateLimit-Remaining": String(rate.remaining),
    "X-RateLimit-Reset": String(Math.ceil(rate.resetAt / 1000)),
    "Cache-Control": "no-store",
  };

  if (rate.limited) {
    sendJson(req, res, 429, { message: "Limite de requisições excedido. Tente novamente em instantes." }, rateHeaders);
    return;
  }

  const cnpj = String(parsedUrl.searchParams.get("cnpj") || "").replace(/\D/g, "");
  if (!isValidCnpj(cnpj)) {
    sendJson(req, res, 400, { message: 'Parâmetro "cnpj" inválido.' }, rateHeaders);
    return;
  }

  try {
    const localPayload = await getLocalCnpjResponse(cnpj);
    if (localPayload) {
      sendJson(req, res, 200, localPayload, rateHeaders);
      return;
    }
    sendJson(req, res, 404, { message: "CNPJ não encontrado na base interna de MG." }, rateHeaders);
  } catch (err) {
    sendJson(req, res, 500, { message: "Falha ao consultar base interna de CNPJ." }, rateHeaders);
  }
}

function resolveStaticFile(pathname) {
  let decoded = pathname || "/";
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return null;
  }

  if (decoded === "/") decoded = "/index.html";

  const requestedPath = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!requestedPath.startsWith(PUBLIC_DIR)) return null;
  return requestedPath;
}

function getStaticCacheControl(decodedPath) {
  if (decodedPath === "/" || decodedPath === "/index.html") return "no-store";
  if (decodedPath.endsWith(".html")) return "no-store";
  if (decodedPath.includes("/dados/")) return "public, max-age=300";
  return "public, max-age=86400";
}

function serveStatic(req, res, parsedUrl) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(req, res, 405, "Method Not Allowed");
    return;
  }

  const requestedPath = resolveStaticFile(parsedUrl.pathname);
  if (!requestedPath) {
    sendText(req, res, 403, "Forbidden");
    return;
  }

  fs.stat(requestedPath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      sendText(req, res, 404, "Not Found");
      return;
    }

    const headers = withBaseHeaders(req, {
      "Content-Type": contentTypeByExt(requestedPath),
      "Cache-Control": getStaticCacheControl(parsedUrl.pathname || ""),
    });
    res.writeHead(200, headers);

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(requestedPath);
    stream.on("error", () => {
      if (!res.headersSent) {
        sendText(req, res, 500, "Internal Server Error");
        return;
      }
      res.end();
    });
    stream.pipe(res);
  });
}

function handleHealth(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(req, res, 405, { status: "method_not_allowed" });
    return;
  }
  sendJson(req, res, 200, { status: "ok" }, { "Cache-Control": "no-store" });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (parsedUrl.pathname === "/healthz" || parsedUrl.pathname === "/readyz") {
    handleHealth(req, res);
    return;
  }

  if (parsedUrl.pathname === "/api/cnpj") {
    await handleApiCnpj(req, res, parsedUrl);
    return;
  }

  serveStatic(req, res, parsedUrl);
});

server.headersTimeout = 15_000;
server.requestTimeout = 20_000;

server.listen(PORT, HOST, () => {
  console.log(`Servidor iniciado em http://${HOST}:${PORT}`);
});
