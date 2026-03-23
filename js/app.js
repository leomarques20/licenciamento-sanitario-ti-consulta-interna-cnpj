import { CONFIG } from './config.js?v=20260323-1';

const STORAGE = window.__safeStorage || window.localStorage;

const state = {
    municipiosPact: {},
    cnaesSelecionados: new Set(),
    cnaeCount: 0,
    combinedCnaes: [],
    cnaeByCode: new Map(),
    municipiosNormMap: new Map(),
    cnaeNotasExplicativas: {},
    dispensados: [],
    dispensaProjetoCondicional: {},
    cnaeKeywordIndex: new Map(),
    municipiosIbge: {},
    municipiosIbgeCodeNameMap: new Map(),
    roteiros: {},
    legislacoes: {},
    cnpjManifest: null,
    cnpjShardCache: new Map(),
    lastRenderedResult: null
};

const ELENCO_RANK = Object.freeze({
    A: 1,
    B: 2,
    C: 3
});

const RESULT_UI_TEXT = Object.freeze({
    disclaimer: '<i class="fas fa-exclamation-triangle me-2"></i>RESULTADO DE CARÁTER ORIENTATIVO, SEM VALIDADE LEGAL. CONFIRME COM A VISA LOCAL.',
    dadosInformados: 'Dados Informados',
    labelMunicipio: 'Município',
    labelAtividades: 'Atividades (CNAEs)',
    headerRisco: 'Nível de Risco',
    headerResponsabilidade: 'Responsabilidade',
    headerProjeto: 'Projeto Arquitetônico?',
    headerOrientacoes: 'Orientações e Próximos Passos',
    headerContatoVisa: 'Contato da Vigilância Sanitária',
    contatoLoading: 'Buscando dados de contato...',
    contatoLoadingBase: 'Buscando dados de contato da Vigilância Sanitária...',
    contatoFonte: 'Fonte: Cadastro Nacional de Estabelecimentos de Saúde (CNES/DataSUS)',
    roteirosTitulo: 'Roteiros',
    roteirosDescricao: 'Consulte os roteiros abaixo para verificar se o seu estabelecimento atende às normas sanitárias:',
    legislacaoTitulo: 'Legislação Sanitária Aplicável',
    legislacaoDescricao: 'Normas e regulamentos que o estabelecimento deve observar para o exercício da(s) atividade(s) selecionada(s):'
});

async function fetchWithCache(url, asJson = true) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status} for ${url}`);
    return asJson ? response.json() : response.text();
}

function parseMunicipiosPacto(municipiosPactoData) {
    if (Array.isArray(municipiosPactoData)) {
        return municipiosPactoData.reduce((acc, item) => {
            const municipio = String(item?.municipio || item?.nome || '').trim();
            const pacto = String(item?.pacto || item?.pact || '').trim().toUpperCase();
            if (!municipio || !pacto) return acc;
            acc[municipio] = pacto;
            return acc;
        }, {});
    }

    if (municipiosPactoData && typeof municipiosPactoData === 'object') {
        return Object.entries(municipiosPactoData).reduce((acc, [nome, valor]) => {
            if (valor && typeof valor === 'object') {
                const municipio = String(valor.municipio || valor.nome || nome || '').trim();
                const pacto = String(valor.pacto || valor.pact || '').trim().toUpperCase();
                if (!municipio || !pacto) return acc;
                acc[municipio] = pacto;
                return acc;
            }

            const municipio = String(nome || '').trim();
            const pacto = String(valor || '').trim().toUpperCase();
            if (!municipio || !pacto) return acc;
            acc[municipio] = pacto;
            return acc;
        }, {});
    }

    return {};
}

function formatarDescricao(str) {
    if (!str) return "";
    const exceptions = ["de", "da", "do", "das", "dos", "e", "para", "com", "a", "à", "as", "às", "em", "o", "os", "por"];
    return str.toLowerCase().split(" ").map((word, index) => {
        return (index === 0 || !exceptions.includes(word))
            ? word.charAt(0).toUpperCase() + word.slice(1)
            : word;
    }).join(" ");
}

function normalizarMunicipio(nome) {
    return String(nome || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toUpperCase();
}

function normalizeText(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function normalizeUpperText(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .trim();
}

function getContatoCategoria(contato) {
    const nome = normalizeUpperText(contato?.nome);
    const hasVisaSigla = /(^|[\s/-])(NUVISA|CREVISA|VISA)([\s/-]|$)/.test(nome);
    const hasVigil = nome.includes('VIGIL');
    const hasSanit = nome.includes('SANIT');
    const hasSaude = nome.includes('SAUDE');
    const hasSecretaria = nome.includes('SECRETARIA');
    const hasPrefeitura = nome.includes('PREFEITURA');

    if ((hasVigil && hasSanit) || hasVisaSigla) {
        return {
            priority: 1,
            badgeClass: 'bg-success',
            badgeText: 'Vigilância Sanitária'
        };
    }

    if (hasVigil && hasSaude) {
        return {
            priority: 2,
            badgeClass: 'bg-secondary',
            badgeText: 'Vigilância em Saúde'
        };
    }

    if (hasSecretaria && hasSaude) {
        return {
            priority: 3,
            badgeClass: 'bg-info text-dark',
            badgeText: 'Secretaria de Saúde'
        };
    }

    if (hasPrefeitura) {
        return {
            priority: 4,
            badgeClass: 'bg-primary',
            badgeText: 'Prefeitura Municipal'
        };
    }

    return {
        priority: 99,
        badgeClass: 'bg-secondary',
        badgeText: 'Vigilância em Saúde'
    };
}

function getContatoCompletenessScore(contato) {
    return ['endereco', 'cep', 'telefone', 'email', 'site']
        .reduce((score, field) => score + (contato?.[field] ? 1 : 0), 0);
}

function normalizeContatoCandidates(rawContatos) {
    if (Array.isArray(rawContatos)) {
        return rawContatos.filter((item) => item && typeof item === 'object');
    }

    if (!rawContatos || typeof rawContatos !== 'object') {
        return [];
    }

    if (Array.isArray(rawContatos.contatos)) {
        return normalizeContatoCandidates(rawContatos.contatos);
    }

    if (Array.isArray(rawContatos.candidatos)) {
        return normalizeContatoCandidates(rawContatos.candidatos);
    }

    if (rawContatos.nome || rawContatos.endereco || rawContatos.telefone || rawContatos.email || rawContatos.site) {
        return [rawContatos];
    }

    return [];
}

function selectPreferredContato(rawContatos) {
    const candidatos = normalizeContatoCandidates(rawContatos);

    candidatos.sort((a, b) => {
        const categoriaA = getContatoCategoria(a);
        const categoriaB = getContatoCategoria(b);
        const priorityDiff = categoriaA.priority - categoriaB.priority;

        if (priorityDiff !== 0) return priorityDiff;

        return getContatoCompletenessScore(b) - getContatoCompletenessScore(a);
    });

    return candidatos[0] || null;
}

function normalizarCnpj(valor) {
    return String(valor || '').replace(/\D/g, '');
}

function formatarCnpj(cnpjDigits) {
    const d = normalizarCnpj(cnpjDigits);
    if (d.length !== 14) return cnpjDigits || '';
    return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
}

function formatarCnaePorDigitos(digits7) {
    const d = String(digits7 || '').replace(/\D/g, '');
    if (d.length !== 7) return null;
    return d.replace(/(\d{4})(\d)(\d{2})/, '$1-$2/$3');
}

function normalizarDigitos(value, maxLen = Infinity) {
    const digits = String(value || '').replace(/\D/g, '');
    if (!Number.isFinite(maxLen) || maxLen <= 0) return digits;
    return digits.slice(0, maxLen);
}

function normalizarMunicipioCode(value) {
    return normalizarDigitos(value, 6);
}

function isCnpjValido(cnpj) {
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

function getCnpjShardId(cnpj) {
    return String(cnpj || '').slice(0, 1) || '0';
}

function getEmpresaShardIdByBasico(basico) {
    return String(basico || '').slice(0, 1) || '0';
}

function getManifestShardName(manifest, key, shardId, fallbackPrefix) {
    const list = Array.isArray(manifest?.[key]) ? manifest[key] : null;
    const idx = Number(shardId);
    if (list && Number.isInteger(idx) && idx >= 0 && idx < list.length && list[idx]) {
        return String(list[idx]);
    }
    return `${fallbackPrefix}${shardId}.json`;
}

function buildShardCandidates(fileName) {
    const base = String(fileName || '').trim();
    if (!base) return [];
    const candidates = [base];
    if (base.endsWith('.json')) {
        candidates.unshift(`${base}.gz`);
    }
    return [...new Set(candidates)];
}

async function parseJsonResponse(response, requestUrl) {
    if (requestUrl.endsWith('.gz')) {
        if (typeof DecompressionStream === 'undefined') {
            throw new Error('Navegador sem suporte para leitura de base de CNPJ compactada.');
        }
        const stream = response.body?.pipeThrough(new DecompressionStream('gzip'));
        if (!stream) {
            throw new Error('Falha ao ler base interna de CNPJ compactada.');
        }
        const jsonText = await new Response(stream).text();
        return jsonText ? JSON.parse(jsonText) : {};
    }
    return response.json();
}

async function fetchCnpjShardData(fileName) {
    const candidates = buildShardCandidates(fileName);
    let lastStatus = 404;

    for (const candidate of candidates) {
        if (state.cnpjShardCache.has(candidate)) {
            return state.cnpjShardCache.get(candidate);
        }

        const url = `${CONFIG.CNPJ_DADOS_BASE_URL}/${candidate}`;
        const response = await fetch(url, { cache: 'force-cache' });
        if (response.status === 404) {
            lastStatus = 404;
            continue;
        }
        if (!response.ok) {
            throw new Error(`Falha ao carregar base interna de CNPJ (HTTP ${response.status}).`);
        }

        const parsed = await parseJsonResponse(response, url);
        const safeParsed = parsed && typeof parsed === 'object' ? parsed : {};
        state.cnpjShardCache.set(candidate, safeParsed);
        return safeParsed;
    }

    if (lastStatus === 404) {
        return {};
    }
    throw new Error('Falha ao carregar base interna de CNPJ.');
}

function parseSecondaryCnaeCodes(value) {
    if (!value) return [];
    const source = Array.isArray(value) ? value : String(value).split(',');
    const result = [];
    const seen = new Set();

    source.forEach((item) => {
        const code = normalizarDigitos(
            item && typeof item === 'object' ? item.codigo || item.code || item.cnae : item,
            7
        );
        if (!code || seen.has(code)) return;
        seen.add(code);
        result.push(code);
    });

    return result;
}

function findRawRecordInShard(shardData, cnpj) {
    if (Array.isArray(shardData)) {
        return shardData.find((item) => normalizarDigitos(item?.cnpj, 14) === cnpj) || null;
    }
    if (!shardData || typeof shardData !== 'object') return null;
    return Object.prototype.hasOwnProperty.call(shardData, cnpj) ? shardData[cnpj] : null;
}

function findRazaoSocialByBasico(shardData, basico) {
    if (Array.isArray(shardData)) {
        const found = shardData.find((item) => normalizarDigitos(item?.basico || item?.b, 8) === basico);
        if (!found) return '';
        return String(found.razaoSocial || found.razao_social || found.razao || found.nome_empresarial || found.valor || '').trim();
    }

    if (!shardData || typeof shardData !== 'object') return '';
    if (!Object.prototype.hasOwnProperty.call(shardData, basico)) return '';

    const value = shardData[basico];
    if (typeof value === 'string') return value.trim();
    if (value && typeof value === 'object') {
        return String(value.razaoSocial || value.razao_social || value.razao || value.nome_empresarial || value.value || '').trim();
    }
    return '';
}

function normalizeDeduplicatedEstabRecord(rawRecord, cnpj) {
    if (!rawRecord || typeof rawRecord !== 'object') return null;

    if (Array.isArray(rawRecord)) {
        const municipioIbge = normalizarMunicipioCode(rawRecord[0]);
        const cnaeFiscal = normalizarDigitos(rawRecord[1], 7);
        const cnaesSecundarios = parseSecondaryCnaeCodes(rawRecord[2] || '');
        const basico = normalizarDigitos(cnpj, 14).slice(0, 8);
        if (!basico) return null;
        return {
            basico,
            municipioIbge,
            cnaeFiscal: cnaeFiscal || cnaesSecundarios[0] || '',
            cnaesSecundarios
        };
    }

    const basico = normalizarDigitos(rawRecord.b || rawRecord.basico || cnpj.slice(0, 8), 8);
    const municipioIbge = normalizarMunicipioCode(
        rawRecord.m || rawRecord.municipio_ibge || rawRecord.municipioCodigoIbge || rawRecord.municipio_codigo_ibge
    );
    const cnaeFiscal = normalizarDigitos(rawRecord.p || rawRecord.cnaeFiscal || rawRecord.cnae_fiscal, 7);
    const cnaesSecundarios = parseSecondaryCnaeCodes(
        rawRecord.s || rawRecord.cnaesSecundarios || rawRecord.cnaes_secundarios || rawRecord.cnaes || []
    );
    if (!basico) return null;

    return {
        basico,
        municipioIbge,
        cnaeFiscal: cnaeFiscal || cnaesSecundarios[0] || '',
        cnaesSecundarios
    };
}

async function getCnpjManifest() {
    if (state.cnpjManifest) return state.cnpjManifest;
    const manifest = await fetchWithCache(CONFIG.CNPJ_MANIFEST_URL);
    state.cnpjManifest = manifest && typeof manifest === 'object' ? manifest : {};
    return state.cnpjManifest;
}

function isDedupManifest(manifest) {
    return Number(manifest?.schemaVersion || 1) >= 2
        && Array.isArray(manifest?.estabelecimentosShards)
        && Array.isArray(manifest?.empresasShards);
}

async function consultarCnpjNaBaseDeduplicada(cnpj, manifest) {
    const estabShardId = getCnpjShardId(cnpj);
    const estabShardName = getManifestShardName(manifest, 'estabelecimentosShards', estabShardId, 'cnpj_estab_shard_');
    const estabShard = await fetchCnpjShardData(estabShardName);
    const rawEstab = findRawRecordInShard(estabShard, cnpj);
    const estab = normalizeDeduplicatedEstabRecord(rawEstab, cnpj);
    if (!estab) return null;

    const empShardId = getEmpresaShardIdByBasico(estab.basico);
    const empShardName = getManifestShardName(manifest, 'empresasShards', empShardId, 'cnpj_empresas_shard_');
    const empShard = await fetchCnpjShardData(empShardName);
    const razaoSocial = findRazaoSocialByBasico(empShard, estab.basico);
    if (!razaoSocial) return null;

    const municipioNome = state.municipiosIbgeCodeNameMap.get(estab.municipioIbge) || '';
    return {
        cnpj,
        razao_social: razaoSocial,
        nome_fantasia: '',
        municipio: municipioNome,
        uf: 'MG',
        cnae_fiscal: estab.cnaeFiscal,
        cnae_fiscal_descricao: '',
        cnaes_secundarios: estab.cnaesSecundarios.map((codigo) => ({ codigo, descricao: '' }))
    };
}

async function consultarCnpjNaBaseLegacy(cnpj) {
    const shardId = getCnpjShardId(cnpj);
    const shardData = await fetchCnpjShardData(`cnpj_mg_shard_${shardId}.json`);
    const raw = findRawRecordInShard(shardData, cnpj);
    if (!raw || typeof raw !== 'object') return null;

    const razao = String(raw.razaoSocial || raw.razao_social || raw.razao || raw.nome_empresarial || '').trim();
    const municipio = String(raw.municipio || raw.municipioNome || raw.municipio_nome || raw?.endereco?.municipio || '').trim();
    const principal = normalizarDigitos(raw.cnaeFiscal || raw.cnae_fiscal || raw.cnaePrincipal || raw.cnae_principal, 7);
    const secundarios = parseSecondaryCnaeCodes(raw.cnaesSecundarios || raw.cnaes_secundarios || raw.cnaes || []);
    if (!razao) return null;

    return {
        cnpj,
        razao_social: razao,
        nome_fantasia: String(raw.nomeFantasia || raw.nome_fantasia || raw.fantasia || '').trim(),
        municipio,
        uf: 'MG',
        cnae_fiscal: principal || secundarios[0] || '',
        cnae_fiscal_descricao: '',
        cnaes_secundarios: secundarios.map((codigo) => ({ codigo, descricao: '' }))
    };
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function formatCep(cep) {
    return String(cep || '').replace(/(\d{5})(\d{3})/, '$1-$2');
}

function formatPhoneHref(phone) {
    return String(phone || '').replace(/\D/g, '');
}

function formatSiteUrl(site) {
    return site.startsWith('http') ? site : `https://${site}`;
}

function buildContatoInfoHtml(contato) {
    return `
        ${contato.endereco ? `<p class="mb-1"><i class="fas fa-map-marker-alt me-2 text-primary opacity-75"></i>${contato.endereco}${contato.cep ? ` – CEP ${formatCep(contato.cep)}` : ''}</p>` : ''}
        ${contato.telefone ? `<p class="mb-1"><i class="fas fa-phone me-2 text-primary opacity-75"></i><a href="tel:${formatPhoneHref(contato.telefone)}" class="text-decoration-none">${contato.telefone}</a></p>` : ''}
        ${contato.email ? `<p class="mb-1"><i class="fas fa-envelope me-2 text-primary opacity-75"></i><a href="mailto:${contato.email}" class="text-decoration-none">${contato.email}</a></p>` : ''}
        ${contato.site ? `<p class="mb-0"><i class="fas fa-globe me-2 text-primary opacity-75"></i><a href="${formatSiteUrl(contato.site)}" target="_blank" rel="noopener" class="text-decoration-none">${contato.site}</a></p>` : ''}
    `;
}

function buildContatoCardHtml(contato) {
    const { badgeClass, badgeText } = getContatoCategoria(contato);
    const infoHtml = buildContatoInfoHtml(contato);

    return `
        <div class="card visa-card border-start border-4 border-primary shadow-sm">
            <div class="card-body">
                <h6 class="card-title mb-1 fw-bold">
                    <i class="fas fa-clinic-medical me-1 text-primary"></i>
                    ${contato.nome}
                </h6>
                <span class="badge ${badgeClass} mb-2">${badgeText}</span>
                <div class="small mt-1">${infoHtml}</div>
            </div>
        </div>
        <p class="text-muted" style="font-size: 0.7rem; margin-top: 0.5rem;"><i class="fas fa-database me-1"></i>${RESULT_UI_TEXT.contatoFonte}</p>
    `;
}

function buildContatoLoadingHtml(message) {
    return `
        <div class="text-center py-3">
            <span class="spinner-border spinner-border-sm me-2" role="status"></span>
            ${message}
        </div>
    `;
}

function buildContatoNotFoundHtml(municipioNome) {
    return `
        <div class="alert alert-info mb-0">
            <i class="fas fa-info-circle me-2"></i>
            Não foram encontrados dados de contato específicos na base disponível para <strong>${municipioNome}</strong>.
            Recomendamos procurar a Prefeitura Municipal ou Secretaria de Saúde de ${municipioNome}.
        </div>
    `;
}

function buildContatoErrorHtml(message) {
    return `
        <div class="alert alert-warning mb-0">
            <i class="fas fa-exclamation-triangle me-2"></i>
            Não foi possível carregar a base de contatos da Vigilância Sanitária (Motivo: ${message}).
        </div>
    `;
}

function buildResultadoDadosInformadosHtml(formData, cnaesListHTML) {
    return `
        <div class="result-details-block my-4">
            <h5><i class="fas fa-building me-2 text-primary"></i>${RESULT_UI_TEXT.dadosInformados}</h5>
            <p class="mb-1"><strong>${RESULT_UI_TEXT.labelMunicipio}:</strong> ${formData.municipio || "Não informado"}</p>
            <div class="mt-2"><strong>${RESULT_UI_TEXT.labelAtividades}:</strong>${cnaesListHTML}</div>
        </div>
    `;
}

function buildResultadoCardsHtml(resultado) {
    return `
        <div class="row text-center my-4 g-3">
            <div class="col-md-4">
                <div class="card result-card h-100 border-${resultado.cor}">
                    <div class="card-header bg-${resultado.cor} text-white">${RESULT_UI_TEXT.headerRisco}</div>
                    <div class="card-body d-flex flex-column justify-content-center">
                        <h2 class="display-3 fw-bolder">${resultado.risco}</h2>
                        <p class="card-text fw-bold">${resultado.riscoTexto}</p>
                    </div>
                </div>
            </div>
            <div class="col-md-4">
                <div class="card result-card h-100">
                    <div class="card-header">${RESULT_UI_TEXT.headerResponsabilidade}</div>
                    <div class="card-body d-flex flex-column justify-content-center">
                        <i class="fas fa-gavel icon text-primary"></i>
                        <h4 class="card-title">${resultado.orgao}</h4>
                    </div>
                </div>
            </div>
            <div class="col-md-4">
                <div class="card result-card h-100">
                    <div class="card-header">${RESULT_UI_TEXT.headerProjeto}</div>
                    <div class="card-body d-flex flex-column justify-content-center">
                       <i class="fas ${resultado.projetoIcon} icon"></i>
                        <h4 class="card-title">${resultado.projeto}</h4>
                    </div>
                </div>
            </div>
        </div>
    `;
}

function buildResultadoOrientacoesHtml(orientacaoHtml) {
    return `
        <div class="mt-4">
            <h4><i class="fas fa-directions me-2 text-primary"></i>${RESULT_UI_TEXT.headerOrientacoes}</h4>
            <div class="orientacoes-content">${orientacaoHtml}</div>
        </div>
    `;
}

function buildContatoContainerHtml() {
    return `
        <div id="visaContatoContainer" class="mt-4 hidden">
            <h4><i class="fas fa-phone-alt me-2 text-primary"></i>${RESULT_UI_TEXT.headerContatoVisa}</h4>
            <div id="visaContatoContent" class="mt-2">
                ${buildContatoLoadingHtml(RESULT_UI_TEXT.contatoLoading)}
            </div>
        </div>
    `;
}

function buildRoteirosHtml(roteirosPorCnae) {
    if (!roteirosPorCnae || roteirosPorCnae.length === 0) return '';
    return `
        <div class="result-details-block my-4">
            <h5><i class="fas fa-clipboard-check me-2 text-primary"></i>${RESULT_UI_TEXT.roteirosTitulo}</h5>
            <p class="small text-muted mb-3">${RESULT_UI_TEXT.roteirosDescricao}</p>
            ${roteirosPorCnae.map(grupo => `
                <div class="mb-3">
                    <h6 class="fw-bold text-secondary mb-2"><i class="fas fa-tag me-1"></i>${grupo.cnae} – ${grupo.descricao}</h6>
                    <div class="list-group">
                        ${grupo.roteiros.map(roteiro => `
                            <div class="list-group-item border-start border-4 border-info">
                                <div class="d-flex w-100 justify-content-between align-items-center">
                                    <span class="text-primary"><i class="fas fa-file-alt me-2"></i>${roteiro.nome}</span>
                                    <a href="${roteiro.url}" target="_blank" rel="noopener" class="btn btn-sm btn-outline-primary ms-2 flex-shrink-0">
                                        <i class="fas fa-file-download me-1"></i>PDF
                                    </a>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `).join('')}
        </div>
    `;
}

function buildLegislacoesHtml(legislacoesPorCnae) {
    if (!legislacoesPorCnae || legislacoesPorCnae.length === 0) return '';
    return `
        <div class="result-details-block my-4">
            <h5><i class="fas fa-balance-scale me-2 text-primary"></i>${RESULT_UI_TEXT.legislacaoTitulo}</h5>
            <p class="small text-muted mb-3">${RESULT_UI_TEXT.legislacaoDescricao}</p>
            ${legislacoesPorCnae.map(grupo => `
                <div class="mb-3">
                    <h6 class="fw-bold text-secondary mb-2"><i class="fas fa-tag me-1"></i>${grupo.cnae} – ${grupo.descricao}</h6>
                    <div class="list-group">
                        ${grupo.legislacoes.map(legislacao => `
                            <div class="list-group-item border-start border-4 border-warning">
                                <div class="d-flex w-100 justify-content-between align-items-center">
                                    <span><i class="fas fa-gavel me-2 text-warning"></i>${legislacao.descricao}</span>
                                    ${legislacao.url ? `<a href="${legislacao.url}" target="_blank" rel="noopener" class="btn btn-sm btn-outline-warning ms-2 flex-shrink-0">
                                        <i class="fas fa-external-link-alt me-1"></i>Acessar
                                    </a>` : ''}
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `).join('')}
        </div>
    `;
}

function applyResultadoTemplateVariables(html, variables = {}) {
    return String(html || '').replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/gi, (match, key) => {
        const normalizedKey = String(key || '').toUpperCase();
        if (!Object.prototype.hasOwnProperty.call(variables, normalizedKey)) {
            return match;
        }
        return escapeHtml(variables[normalizedKey]);
    });
}

function buildProjetoArquitetonicoEstadualTimeline() {
    return `
            <h5 class="mt-4 mb-3">Requerimento de projeto arquitetônico</h5>
            <div class="vertical-timeline">
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-pencil-ruler"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtProjReq" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Requerimento</h6>
                                    <small class="timeline-subtitle">Inicie o processo</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtProjReq" class="collapse timeline-body">
                            <p>Acesse o <a href="https://visadigital.saude.mg.gov.br" target="_blank" rel="noopener">VISA&nbsp;Digital</a> e selecione o serviço de aprovação de projeto arquitetônico. Preencha as informações do empreendimento e do responsável.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-folder-open"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtProjDocs" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Documentos</h6>
                                    <small class="timeline-subtitle">Organize os anexos</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtProjDocs" class="collapse timeline-body">
                            <ul class="document-list mb-2">
                                <li><i class="fas fa-file-alt"></i> Relatório Técnico/Memorial Descritivo do projeto</li>
                                <li><i class="fas fa-file-signature"></i> RRT-CAU ou ART-CREA de todos os responsáveis</li>
                                <li><i class="fas fa-user-edit"></i> Termo de Ciência do Proprietário</li>
                                <li><i class="fas fa-user-tie"></i> Termo de Responsabilidade Técnica (TRT)</li>
                                <li><i class="fas fa-drafting-compass"></i> Projeto arquitetônico conforme orientações do VISA&nbsp;Digital</li>
                                <li><i class="fas fa-ruler-combined"></i> Memória de cálculo de áreas (quando houver cobrança de taxa)</li>
                            </ul>
                            <p>Digitalize os documentos em PDF, garanta legibilidade e observe que documentos extras podem ser solicitados conforme a metragem do projeto.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-upload"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtProjEnvio" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Envio e pagamento</h6>
                                    <small class="timeline-subtitle">Envie o projeto e pague a taxa</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtProjEnvio" class="collapse timeline-body">
                            <p>Anexe os arquivos ao VISA&nbsp;Digital e gere o Documento de Arrecadação Estadual (DAE) para o serviço de avaliação do projeto. Realize o pagamento para iniciar a análise.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-clock"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtProjPrazo" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Análise e prazos</h6>
                                    <small class="timeline-subtitle">Acompanhe a avaliação</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtProjPrazo" class="collapse timeline-body">
                            <p>A Vigilância Sanitária analisará o projeto em até 45&nbsp;dias úteis. Decorrido esse prazo sem manifestação conclusiva e estando toda a documentação correta, aplica-se a aprovação tácita.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-check-circle"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtProjFinal" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Conclusão</h6>
                                    <small class="timeline-subtitle">Aprovação e continuidade</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtProjFinal" class="collapse timeline-body">
                            <p>Após a aprovação (expressa ou tácita) do projeto, você pode iniciar as obras de acordo com o plano aprovado. Guarde os comprovantes de protocolo e pagamento, pois a obra poderá ser fiscalizada.</p>
                        </div>
                    </div>
                </div>
            </div>
        `;
}

function buildLicenciamentoEstadualTimeline(includeProjetoDocumento) {
    const docExtra = includeProjetoDocumento
        ? '<li><i class="fas fa-clipboard-check"></i> Parecer&nbsp;Técnico de aprovação de projeto arquitetônico ou documento de dispensa</li>'
        : '';

    return `
            <h5 class="mt-4 mb-3">Procedimentos para licenciamento sanitário estadual</h5>
            <div class="vertical-timeline">
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-laptop"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtStepReq" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Requerimento</h6>
                                    <small class="timeline-subtitle">Inicie o processo</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtStepReq" class="collapse timeline-body">
                            <p>Acesse o <a href="https://visadigital.saude.mg.gov.br" target="_blank" rel="noopener">VISA&nbsp;Digital</a> e protocole o pedido de concessão ou renovação do alvará sanitário, preenchendo o formulário eletrônico.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-file-upload"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtStepDocs" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Documentos</h6>
                                    <small class="timeline-subtitle">Organize os anexos</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtStepDocs" class="collapse timeline-body">
                            <ul class="document-list mb-2">
                                <li><i class="fas fa-file-signature"></i> Termo de Responsabilidade Técnica (Anexo&nbsp;IV)</li>
                                <li><i class="fas fa-map-marker-alt"></i> Alvará de Localização e Funcionamento (quando exigido)</li>
                                <li><i class="fas fa-file-contract"></i> Documento de constituição (contrato social ou estatuto)</li>
                                <li><i class="fas fa-id-card"></i> Habilitação legal válida do Responsável&nbsp;Técnico (RT)</li>
                                <li><i class="fas fa-user-check"></i> Comprovante de vínculo do RT com a empresa</li>
                                ${docExtra}
                            </ul>
                            <p>Digitalize todos os documentos em PDF e anexe de forma legível ao sistema.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-tasks"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtStepAcomp" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Acompanhamento</h6>
                                    <small class="timeline-subtitle">Acompanhe e responda</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtStepAcomp" class="collapse timeline-body">
                            <p>Acompanhe o processo com o número do protocolo no VISA&nbsp;Digital, respondendo às pendências e exigências. Pendências suspendem o prazo por até 60&nbsp;dias.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-hourglass-half"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtStepPrazo" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Prazos</h6>
                                    <small class="timeline-subtitle">Análise e aprovação tácita</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtStepPrazo" class="collapse timeline-body">
                            <p>A Vigilância Sanitária tem até 45&nbsp;dias úteis para analisar o pedido. Se esse prazo terminar sem manifestação conclusiva e toda a documentação estiver correta, aplica-se a aprovação tácita.</p>
                        </div>
                    </div>
                </div>
                <div class="timeline-step">
                    <div class="timeline-icon"><i class="fas fa-money-bill-wave"></i></div>
                    <div class="timeline-content">
                        <button class="timeline-header collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#vtStepTaxa" aria-expanded="false">
                            <div class="d-flex justify-content-between align-items-center w-100">
                                <div>
                                    <h6 class="fw-bold mb-0">Taxas e Validade</h6>
                                    <small class="timeline-subtitle">Finalize o processo</small>
                                </div>
                                <span class="timeline-arrow"><i class="fas fa-chevron-right"></i></span>
                            </div>
                        </button>
                        <div id="vtStepTaxa" class="collapse timeline-body">
                            <p>Emita o Documento de Arrecadação Estadual (DAE) no sistema e realize o pagamento. O alvará sanitário tem validade de até 3&nbsp;anos, conforme a avaliação de risco.</p>
                        </div>
                    </div>
                </div>
            </div>
        `;
}

function composeResultadoOrientacao(resultado) {
    const baseOrientacao = applyResultadoTemplateVariables(
        resultado.baseOrientacaoFallback,
        {
            ORGAO_RESPONSAVEL: resultado.orgao,
            MUNICIPIO: resultado.municipio || ''
        }
    );

    let orientacao = baseOrientacao;

    if (resultado.exibirFluxoProjetoEstadual) {
        orientacao += buildProjetoArquitetonicoEstadualTimeline();
    }

    if (resultado.exibirFluxoLicenciamentoEstadual) {
        orientacao += buildLicenciamentoEstadualTimeline(resultado.riscoNumerico === 3);
    }

    return orientacao;
}

function setCnpjLoading(isLoading) {
    const btn = document.getElementById('btnBuscarCnpj');
    const spinner = document.getElementById('cnpjSpinner');
    if (btn) btn.disabled = !!isLoading;
    if (spinner) spinner.classList.toggle('d-none', !isLoading);
}

function setCnpjStatus(html, variant = 'muted') {
    const el = document.getElementById('cnpjStatus');
    if (!el) return;
    el.innerHTML = html || '';
    el.classList.remove('text-muted', 'text-success', 'text-danger', 'text-warning');
    if (variant === 'success') el.classList.add('text-success');
    else if (variant === 'danger') el.classList.add('text-danger');
    else if (variant === 'warning') el.classList.add('text-warning');
    else el.classList.add('text-muted');
}

async function consultarCnpj(cnpjDigits) {
    const cnpj = normalizarCnpj(cnpjDigits);
    if (!isCnpjValido(cnpj)) throw new Error('CNPJ inválido. Informe um CNPJ válido com 14 dígitos.');

    const manifest = await getCnpjManifest();
    let data = null;

    if (isDedupManifest(manifest)) {
        data = await consultarCnpjNaBaseDeduplicada(cnpj, manifest);
    } else {
        data = await consultarCnpjNaBaseLegacy(cnpj);
    }

    if (!data) {
        throw new Error('CNPJ não encontrado na base interna de MG.');
    }
    return data;
}

function obterDescricaoCnae(cnaeCode, descricaoFallback = '') {
    const digits = String(cnaeCode || '').replace(/\D/g, '');
    const entry = state.ibgeCnaeMap ? state.ibgeCnaeMap.get(digits) : null;
    const base = (entry && entry.descricao) ? entry.descricao : (descricaoFallback || '');
    const desc = formatarDescricao(base) || (descricaoFallback || 'Descrição não disponível');
    return desc || 'Descrição não disponível';
}

function inserirOpcaoCnaeEmSelects(cnaeObj) {
    if (!cnaeObj || !cnaeObj.code) return;
    const value = cnaeObj.code;
    const label = `${cnaeObj.code} - ${cnaeObj.description}`;

    $('.cnae-select').each(function () {
        const $sel = $(this);
        if ($sel.find(`option[value="${value}"]`).length === 0) {
            $sel.append(new Option(label, value, false, false));
        }
    });
}

function garantirCnaeNoCatalogo(cnaeCode, descricaoFallback = '', origem = 'manual') {
    const code = String(cnaeCode || '').trim();
    if (!code) return null;

    const existing = state.cnaeByCode ? state.cnaeByCode.get(code) : null;
    if (existing) return existing;

    const novo = {
        id: code,
        code: code,
        description: obterDescricaoCnae(code, descricaoFallback),
        riskFixed: '1',
        riskQuestions: [],
        elenco: null,
        elencoQuestions: [],
        visa: true,
        custom: true,
        customSource: origem
    };

    state.combinedCnaes.push(novo);
    state.combinedCnaes.sort((a, b) => a.description.localeCompare(b.description, 'pt-BR', { sensitivity: 'base' }));
    state.cnaeByCode.set(code, novo);
    return novo;
}

function preencherMunicipioPeloNome(municipioApi) {
    const key = normalizarMunicipio(municipioApi);
    if (!key) return false;
    const original = state.municipiosNormMap ? state.municipiosNormMap.get(key) : null;
    if (!original) return false;
    $('#municipio').val(original).trigger('change');
    return true;
}

function cnaeTemPerguntas(cnaeCode) {
    const obj = state.cnaeByCode ? state.cnaeByCode.get(cnaeCode) : null;
    if (!obj) return false;
    return (Array.isArray(obj.riskQuestions) && obj.riskQuestions.length > 0) ||
        (Array.isArray(obj.elencoQuestions) && obj.elencoQuestions.length > 0);
}

function resetarListaCnaes() {
    state.cnaesSelecionados.clear();
    state.cnaeCount = 0;
    $('#cnaesContainer').empty();
}

function aplicarDadosCnpj(data) {
    if (!data) return;

    const municipioApi = data.municipio || data.municipio_nome || data?.endereco?.municipio || '';
    const municipioOk = municipioApi ? preencherMunicipioPeloNome(municipioApi) : false;

    const razao = data.razao_social || data.nome_fantasia || data?.estabelecimento?.nome_fantasia || '';
    $('#estabelecimentoNome').val(razao || '');

    const cnaesApi = [];
    if (data.cnae_fiscal) {
        cnaesApi.push({ codigo: data.cnae_fiscal, descricao: data.cnae_fiscal_descricao || '' });
    }
    if (Array.isArray(data.cnaes_secundarios)) {
        data.cnaes_secundarios.forEach(c => {
            if (!c) return;
            const codigo = c.codigo || c.code || c.cnae;
            if (!codigo) return;
            cnaesApi.push({ codigo, descricao: c.descricao || c.description || '' });
        });
    }

    const codes = [];
    const seen = new Set();
    cnaesApi.forEach(c => {
        const formatted = formatarCnaePorDigitos(c.codigo);
        if (!formatted || seen.has(formatted)) return;
        seen.add(formatted);
        const obj = garantirCnaeNoCatalogo(formatted, c.descricao || '', 'cnpj_local');
        inserirOpcaoCnaeEmSelects(obj);
        codes.push(formatted);
    });

    codes.sort((a, b) => {
        const aHas = cnaeTemPerguntas(a) ? 0 : 1;
        const bHas = cnaeTemPerguntas(b) ? 0 : 1;
        if (aHas !== bHas) return aHas - bHas;
        return a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' });
    });

    resetarListaCnaes();
    if (!codes.length) {
        adicionarCNAE();
    } else {
        codes.forEach(code => {
            const uid = adicionarCNAE();
            const $sel = $(`#cnae_select_${uid}`);
            $sel.val(code).trigger('change');
        });
    }

    if (municipioApi && !municipioOk) {
        setCnpjStatus(`Município retornado pela consulta (<strong>${escapeHtml(municipioApi)}</strong>) não foi encontrado na lista. Selecione manualmente.`, 'warning');
    }
}

async function buscarDadosCNPJ() {
    hideError();

    const raw = $('#cnpj').val();
    const digits = normalizarCnpj(raw);

    if (!digits) {
        setCnpjStatus('CNPJ não informado. Você pode prosseguir informando CNAEs e município manualmente.', 'muted');
        return;
    }

    if (digits.length !== 14) {
        setCnpjStatus('CNPJ inválido. Verifique se há 14 dígitos.', 'danger');
        return;
    }

    $('#cnpj').val(formatarCnpj(digits));
    setCnpjLoading(true);
    setCnpjStatus('Consultando dados do CNPJ...', 'muted');

    try {
        const data = await consultarCnpj(digits);
        state.cnpjData = data;
        aplicarDadosCnpj(data);
        const razao = data.razao_social || data.nome_fantasia || data?.estabelecimento?.nome_fantasia || '';
        setCnpjStatus(`Dados carregados${razao ? `: <strong>${escapeHtml(razao)}</strong>` : ''}. Confira CNAEs e município antes de consultar.`, 'success');
    } catch (err) {
        console.error('Erro ao consultar CNPJ:', err);
        setCnpjStatus(`Não foi possível consultar o CNPJ. ${escapeHtml(err.message || String(err))}`, 'danger');
    } finally {
        setCnpjLoading(false);
    }
}

function respostaLevaRiscoIII(questionMap, respostaPrimeiraPergunta) {
    if (!questionMap || questionMap.size === 0 || !respostaPrimeiraPergunta) return false;
    const primeiraPergunta = Array.from(questionMap.values())[0];
    if (!primeiraPergunta) return false;
    const opcao = primeiraPergunta.options.get(respostaPrimeiraPergunta);
    if (!opcao || !Object.prototype.hasOwnProperty.call(opcao, 'risk')) return false;
    return parseInt(opcao.risk, 10) === 3;
}

function atualizarPerguntaCondicional(uniqueId) {
    const $questionsContainer = $(`#cnae_container_${uniqueId}`).find(".questions-container");
    const $conditionalBlock = $questionsContainer.find(".project-question-block");
    if ($conditionalBlock.length === 0) return;

    const questionMap = $questionsContainer.data('questionMap');
    const respostaPrimeiraPergunta = $(`input[name="q_unified_${uniqueId}_0"]:checked`).val();
    const exibirPergunta = respostaLevaRiscoIII(questionMap, respostaPrimeiraPergunta);

    if (exibirPergunta) {
        $conditionalBlock.fadeIn(200);
        return;
    }

    $conditionalBlock.hide();
    $conditionalBlock.find("input").prop("checked", false);
}

async function initializeData() {
    try {
        const [ibgeData, cnaeData, elencoData, municipiosPactData, notasExplicativasData, dispensadosData, dispensaProjetoCondicionalData, municipiosIbgeData, roteirosData, legislacoesData] = await Promise.all([
            fetchWithCache(CONFIG.IBGE_CNAE_LIST_URL),
            fetchWithCache(CONFIG.CNAE_RISCO_URL),
            fetchWithCache(CONFIG.CNAE_ELENCO_URL),
            fetchWithCache(CONFIG.MUNICIPIOS_PACTO_URL),
            fetchWithCache(CONFIG.NOTAS_EXPLICATIVAS_URL),
            fetchWithCache(CONFIG.DISPENSADOS_URL),
            fetchWithCache(CONFIG.DISPENSA_PROJETO_CONDICIONAL_URL),
            fetchWithCache(CONFIG.MUNICIPIOS_IBGE_URL),
            fetchWithCache(CONFIG.ROTEIROS_URL),
            fetchWithCache(CONFIG.LEGISLACOES_URL)
        ]);

        state.municipiosPact = parseMunicipiosPacto(municipiosPactData);
        state.cnaeNotasExplicativas = notasExplicativasData;
        state.dispensados = dispensadosData;
        state.dispensaProjetoCondicional = dispensaProjetoCondicionalData || {};
        state.municipiosIbge = municipiosIbgeData || {};
        state.municipiosIbgeNorm = {};
        state.municipiosIbgeCodeNameMap = new Map();
        Object.entries(state.municipiosIbge).forEach(([nome, code]) => {
            state.municipiosIbgeNorm[normalizarMunicipio(nome)] = code;
            const cleanCode = normalizarMunicipioCode(code);
            if (cleanCode) {
                state.municipiosIbgeCodeNameMap.set(cleanCode, nome);
            }
        });

        state.roteiros = roteirosData || {};
        state.legislacoes = legislacoesData || {};

        state.ibgeCnaeMap = new Map();

        if (Array.isArray(ibgeData)) {
            ibgeData.forEach(item => {
                const cleanId = String(item.id).replace(/\D/g, '');
                state.ibgeCnaeMap.set(cleanId, item);
            });
        }

        const cnaeMap = new Map();
        ibgeData.forEach(item => {
            const code = String(item.id);
            cnaeMap.set(code, {
                id: item.id,
                code: item.id.replace(/(\d{4})(\d{1})(\d{2})/, "$1-$2/$3"),
                description: formatarDescricao(item.descricao),
                riskFixed: '',
                riskQuestions: [],
                elenco: null,
                elencoQuestions: [],
                visa: false
            });
        });

        cnaeData.forEach(item => {
            const code = String(item?.cnae || item?.CNAE || '').replace(/\D/g, '');
            if (!code) return;
            const existing = cnaeMap.get(code);
            if (existing) {
                const riskFixed = item.riscoFixo ?? item.RiscoFixo ?? '';
                const riskQuestions = item.perguntas || item.Perguntas || [];
                existing.riskFixed = riskFixed;
                existing.riskQuestions = riskQuestions;
                if (riskFixed || riskQuestions.length > 0) {
                    existing.visa = true;
                }
            }
        });

        elencoData.forEach(item => {
            const code = String(item?.cnae || item?.CNAE || '').replace(/\D/g, '');
            if (!code) return;
            const existing = cnaeMap.get(code);
            if (existing) {
                const elencoFixo = item.elencoFixo ?? item.ElencoFixo ?? null;
                const elencoQuestions = item.perguntas || item.Perguntas || [];
                existing.elenco = elencoFixo;
                existing.elencoQuestions = elencoQuestions;
                if (elencoQuestions.length > 0) {
                    existing.visa = true;
                }
            }
        });

        state.combinedCnaes = Array.from(cnaeMap.values()).sort((a, b) => a.description.localeCompare(b.description));
        state.cnaeByCode = new Map();
        state.combinedCnaes.forEach(c => state.cnaeByCode.set(c.code, c));

        let cnaeKeywordsData = {};
        try {
            cnaeKeywordsData = await fetchWithCache(CONFIG.CNAE_KEYWORDS_URL);
        } catch (e) {
            console.warn('Palavras-chave de CNAE não carregadas:', e);
        }
        buildCnaeKeywordIndex(ibgeData, cnaeKeywordsData);

        populateMunicipios();
        adicionarCNAE();

    } catch (err) {
        console.error("Erro ao inicializar dados:", err);
        showError("Erro fatal ao carregar dados essenciais. Por favor, recarregue a página. Se o problema persistir, entre em contato com o suporte.");
    }
}

function populateMunicipios() {
    const $select = $("#municipio");
    $select.empty().append('<option value="">-- Selecione --</option>');
    state.municipiosNormMap = new Map();
    Object.keys(state.municipiosPact)
        .sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }))
        .forEach(mun => {
            $select.append(new Option(mun, mun));
            const key = normalizarMunicipio(mun);
            if (key) state.municipiosNormMap.set(key, mun);
        });
    $select.select2({ width: "100%", placeholder: "-- Selecione --" });
}

function buildCnaeKeywordIndex(ibgeData, keywordsData) {
    state.cnaeKeywordIndex = new Map();

    if (Array.isArray(ibgeData)) {
        ibgeData.forEach(item => {
            const cleanId = String(item.id).replace(/\D/g, '');
            const code = cleanId.replace(/(\d{4})(\d{1})(\d{2})/, '$1-$2/$3');
            const parts = [];

            if (Array.isArray(item.atividades)) {
                item.atividades.forEach(a => parts.push(a));
            }

            if (item.classe) {
                if (item.classe.descricao) parts.push(item.classe.descricao);
                if (item.classe.grupo) {
                    if (item.classe.grupo.descricao) parts.push(item.classe.grupo.descricao);
                    if (item.classe.grupo.divisao) {
                        if (item.classe.grupo.divisao.descricao) parts.push(item.classe.grupo.divisao.descricao);
                        if (item.classe.grupo.divisao.secao && item.classe.grupo.divisao.secao.descricao) {
                            parts.push(item.classe.grupo.divisao.secao.descricao);
                        }
                    }
                }
            }

            if (Array.isArray(item.observacoes)) {
                item.observacoes.forEach(obs => {
                    const lower = obs.toLowerCase();
                    if (lower.includes('compreende') && !lower.includes('não compreende') && !lower.includes('nao compreende')) {
                        parts.push(obs);
                    }
                });
            }

            if (parts.length > 0) {
                const existing = state.cnaeKeywordIndex.get(code) || '';
                state.cnaeKeywordIndex.set(code, existing + ' ' + normalizeText(parts.join(' ')));
            }
        });
    }

    if (keywordsData && typeof keywordsData === 'object') {
        Object.entries(keywordsData).forEach(([code, keywords]) => {
            const existing = state.cnaeKeywordIndex.get(code) || '';
            state.cnaeKeywordIndex.set(code, existing + ' ' + normalizeText(keywords));
        });
    }

    console.log(`Índice de palavras-chave construído: ${state.cnaeKeywordIndex.size} CNAEs indexados.`);
}

function cnaeMatchesSearch(cnaeCode, searchTerms) {
    const keywords = state.cnaeKeywordIndex.get(cnaeCode);
    if (!keywords) return false;
    return searchTerms.every(term => keywords.includes(term));
}

function customCnaeMatcher(params, data) {
    if (!params.term || params.term.trim() === '') {
        return data;
    }

    const searchNormalized = normalizeText(params.term);
    const searchTerms = searchNormalized.split(/\s+/).filter(t => t.length > 0);

    const optionText = normalizeText(data.text || '');
    const textMatches = searchTerms.every(term => optionText.includes(term));
    if (textMatches) return data;

    const cnaeCode = data.id;
    if (cnaeCode && cnaeMatchesSearch(cnaeCode, searchTerms)) {
        return data;
    }

    return null;
}


function updateEmptyState() {
    const count = $(".cnae-container").length;
    if (count === 0) {
        $("#cnaeEmptyState").removeClass("d-none");
    } else {
        $("#cnaeEmptyState").addClass("d-none");
    }
}

function adicionarCNAE() {
    state.cnaeCount++;
    const uniqueId = state.cnaeCount;
    const $cnaeContainer = $(`
        <div class="cnae-container" id="cnae_container_${uniqueId}" data-uniqueid="${uniqueId}">
          <div class="cnae-card">
            <div class="select-container">
              <select class="form-select cnae-select" id="cnae_select_${uniqueId}" data-uniqueid="${uniqueId}" aria-label="Selecionar CNAE">
                <option value=""></option>
                ${state.combinedCnaes.map(cnae => `
                  <option value="${cnae.code}" ${state.cnaesSelecionados.has(cnae.code) ? "disabled" : ""}>
                    ${cnae.code} - ${cnae.description}
                  </option>
                `).join("")}
              </select>
            </div>
            <i id="info_icon_${uniqueId}" class="fas fa-info-circle cnae-info-icon" style="display: none;" title="Ver detalhes do CNAE"></i>
            <button type="button" class="btn btn-danger delete-btn" onclick="removerCNAE(this)" aria-label="Remover CNAE">
              <i class="fas fa-trash"></i>
            </button>
          </div>
          <div class="questions-container mt-3 p-3 border rounded" style="display: none; background-color: rgba(0,0,0,0.02);"></div>
        </div>
      `);
    $("#cnaesContainer").append($cnaeContainer);
    const $select = $cnaeContainer.find(".cnae-select");
    $select.select2({
        placeholder: "Selecione uma atividade (CNAE)",
        width: "100%",
        matcher: customCnaeMatcher
    });
    $select.on('change', function () { verificarCNAE(this); });
    updateEmptyState();
    return uniqueId;
}

function removerCNAE(button) {
    const $container = $(button).closest(".cnae-container");
    const codigo = $container.find("select").val();
    if (codigo) {
        state.cnaesSelecionados.delete(codigo);
        $('.cnae-select').each(function () {
            $(this).find(`option[value="${codigo}"]`).prop("disabled", false);
        });
        $('.cnae-select').trigger('change.select2');
    }
    $container.remove();
    updateEmptyState();
}

function verificarCNAE(select) {
    const $select = $(select);
    const uniqueId = $select.data("uniqueid");
    const codigo = $select.val();

    const oldCodigo = $select.data('previous-cnae');
    if (oldCodigo) state.cnaesSelecionados.delete(oldCodigo);
    if (codigo) state.cnaesSelecionados.add(codigo);
    $select.data('previous-cnae', codigo);

    $('.cnae-select').not($select).each(function () {
        if (oldCodigo) $(this).find(`option[value="${oldCodigo}"]`).prop("disabled", false);
        if (codigo) $(this).find(`option[value="${codigo}"]`).prop("disabled", true);
        $(this).trigger('change.select2');
    });

    const cnae = state.cnaeByCode.get(codigo);
    const $questionsContainer = $(`#cnae_container_${uniqueId}`).find(".questions-container");
    $questionsContainer.empty().hide();
    $questionsContainer.removeData('questionMap');

    const $infoIcon = $(`#info_icon_${uniqueId}`);
    if (cnae) {
        $infoIcon.show().off('click').on('click', () => showCnaeDetails(cnae.code));
    } else {
        $infoIcon.hide();
    }

    if (!cnae || !cnae.visa) return;

    const questionMap = new Map();
    (cnae.riskQuestions || []).forEach(q => {
        const questionKey = JSON.stringify({ text: q.text, options: q.options.map(o => o.value).sort() });
        questionMap.set(questionKey, {
            text: q.text,
            options: new Map(q.options.map(o => {
                const optionData = {};
                if (Object.prototype.hasOwnProperty.call(o, 'risk')) optionData.risk = o.risk;
                if (Object.prototype.hasOwnProperty.call(o, 'projetoDispensa')) optionData.projetoDispensa = o.projetoDispensa;
                return [o.value, optionData];
            }))
        });
    });

    (cnae.elencoQuestions || []).forEach(q => {
        const questionKey = JSON.stringify({ text: q.text, options: q.options.map(o => o.value).sort() });
        if (questionMap.has(questionKey)) {
            const existingQ = questionMap.get(questionKey);
            q.options.forEach(opt => {
                const existingOpt = existingQ.options.get(opt.value) || {};
                existingOpt.elenco = opt.elenco;
                if (Object.prototype.hasOwnProperty.call(opt, 'projetoDispensa')) {
                    existingOpt.projetoDispensa = opt.projetoDispensa;
                }
                existingQ.options.set(opt.value, existingOpt);
            });
        } else {
            questionMap.set(questionKey, {
                text: q.text,
                options: new Map(q.options.map(o => {
                    const optionData = {};
                    if (Object.prototype.hasOwnProperty.call(o, 'elenco')) optionData.elenco = o.elenco;
                    if (Object.prototype.hasOwnProperty.call(o, 'projetoDispensa')) optionData.projetoDispensa = o.projetoDispensa;
                    return [o.value, optionData];
                }))
            });
        }
    });

    let html = '';
    if (questionMap.size > 0) {
        let questionCounter = 0;
        questionMap.forEach(q => {
            const display = questionCounter === 0 ? "block" : "none";
            html += `
                  <div class="question-block" id="q_block_${uniqueId}_${questionCounter}" style="display:${display}; margin-bottom: 15px;">
                    <p class="mb-2 fw-bold">${q.text}</p>
                    ${Array.from(q.options.keys()).map((optValue, idx) => `
                      <div class="form-check">
                        <input class="form-check-input" type="radio" name="q_unified_${uniqueId}_${questionCounter}" id="q_unified_${uniqueId}_${questionCounter}_${idx}" value="${optValue}" 
                               onchange="verificarRespostaEncadeada(this, '${uniqueId}', ${questionCounter})" required>
                        <label class="form-check-label" for="q_unified_${uniqueId}_${questionCounter}_${idx}">${optValue}</label>
                      </div>
                    `).join("")}
                  </div>`;
            questionCounter++;
        });
    }

    const regraProjeto = state.dispensaProjetoCondicional[cnae.code];
    if (regraProjeto && regraProjeto.question && Array.isArray(regraProjeto.options) && regraProjeto.options.length > 0) {
        html += `
            <div class="question-block project-question-block mt-3 pt-3 border-top" style="display:none;">
                <p class="mb-2 fw-bold">${regraProjeto.question}</p>
                ${regraProjeto.options.map((opt, idx) => `
                  <div class="form-check">
                    <input class="form-check-input" type="radio" name="q_projeto_${uniqueId}" id="q_projeto_${uniqueId}_${idx}" value="${opt.value}">
                    <label class="form-check-label" for="q_projeto_${uniqueId}_${idx}">${opt.value}</label>
                  </div>
                `).join("")}
            </div>
        `;
    }

    if (html) {
        $questionsContainer.html(html).show();
        $questionsContainer.addClass('highlight-new');
        setTimeout(() => $questionsContainer.removeClass('highlight-new'), 800);

        if (questionMap.size > 0) {
            $questionsContainer.data('questionMap', questionMap);
        }
        atualizarPerguntaCondicional(uniqueId);
    }
}

function fetchNotasExplicativas(cnaeCode) {
    if (!cnaeCode) return '';

    const cleanId = cnaeCode.replace(/\D/g, '');

    const entry = state.ibgeCnaeMap ? state.ibgeCnaeMap.get(cleanId) : null;

    if (!entry || !entry.observacoes) return '';

    const obsArray = entry.observacoes;
    let notasHtml = '';

    obsArray.forEach(obs => {
        const texto = obs.replace(/\r?\n/g, ' ').trim();
        const textoLower = texto.toLowerCase();

        const isNao = textoLower.includes('não compreende') || textoLower.includes('nao compreende');

        if (isNao) {
            const cleaned = texto.replace(/^.*?[Nn][AÃ]O compreende\s*-?\s*/u, '').trim();
            notasHtml += `<strong>Não compreende:</strong> ${cleaned}<br>`;
        } else if (textoLower.includes('compreende')) {
            const cleaned = texto.replace(/^.*?[Cc]ompreende\s*-?\s*/u, '').trim();
            notasHtml += `<strong>Compreende:</strong> ${cleaned}<br>`;
        } else {
            notasHtml += `${texto}<br>`;
        }
    });

    return notasHtml;
}

async function showCnaeDetails(cnaeCode) {
    const modal = new bootstrap.Modal(document.getElementById('cnaeDetailsModal'));
    const modalBody = document.getElementById('cnaeDetailsModalBody');
    const modalTitle = document.getElementById('cnaeDetailsModalLabel');
    const cnaeData = state.cnaeByCode.get(cnaeCode);
    modalTitle.textContent = `${cnaeCode} - ${cnaeData.description}`;
    modalBody.innerHTML = '<p>Carregando notas explicativas...</p>';
    modal.show();
    let notasHtml = '';
    const localDetails = state.cnaeNotasExplicativas[cnaeCode];
    if (localDetails && localDetails.notasExplicativas) {
        notasHtml = localDetails.notasExplicativas;
    } else {
        notasHtml = await fetchNotasExplicativas(cnaeCode);
    }
    if (notasHtml) {
        modalBody.innerHTML = `<h5>Notas Explicativas</h5><p class="notas-content">${notasHtml}</p>`;
    } else {
        modalBody.innerHTML = '<p>Não foram encontradas notas explicativas para esta atividade na base de dados do IBGE.</p>';
    }
}

function verificarRespostaEncadeada(radio, uniqueId, questionIndex) {
    const $questionsContainer = $(`#cnae_container_${uniqueId}`).find(".questions-container");
    const questionMap = $questionsContainer.data('questionMap');
    if (!questionMap) return;

    const valorResposta = $(radio).val();
    const questionArray = Array.from(questionMap.values());
    const perguntaAtual = questionArray[questionIndex];
    const opcaoSelecionada = perguntaAtual.options.get(valorResposta);

    let mostrarProxima = false;
    if (opcaoSelecionada) {
        const needsNextForRisk = 'risk' in opcaoSelecionada && opcaoSelecionada.risk === null;
        const needsNextForElenco = 'elenco' in opcaoSelecionada && (opcaoSelecionada.elenco === "" || opcaoSelecionada.elenco === null);
        if (needsNextForRisk || needsNextForElenco) {
            mostrarProxima = true;
        }
    }

    for (let i = questionIndex + 1; i < questionArray.length; i++) {
        $(`#q_block_${uniqueId}_${i}`).fadeOut(200).find("input").prop("checked", false);
    }

    if (mostrarProxima && (questionIndex + 1) < questionArray.length) {
        const $nextBlock = $(`#q_block_${uniqueId}_${questionIndex + 1}`);
        $nextBlock.fadeIn(300).addClass('highlight-new');
        setTimeout(() => $nextBlock.removeClass('highlight-new'), 800);

        if (window.innerWidth < 768) {
            setTimeout(() => {
                $nextBlock[0].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }, 350);
        }
    }

    atualizarPerguntaCondicional(uniqueId);
}

function calcularResultado() {
    hideError();
    const formData = {
        municipio: $("#municipio").val() ? $("#municipio").val().trim() : ""
    };

    if (!formData.municipio) return showError("O campo Município do Estabelecimento é obrigatório.");
    if ($(".cnae-container").length === 0 || !$(".cnae-select").first().val()) {
        return showError("Adicione e selecione ao menos uma atividade (CNAE).");
    }

    let overallRisk = 0;
    let finalElenco = "A";
    const rank = { "A": 1, "B": 2, "C": 3, "ESTADO": 4 };
    let cnaesListHTML = "<ul class='list-unstyled'>";
    let risk3Cnaes = [];
    let formValido = true;

    $(".cnae-container").each(function () {
        if (!formValido) return;
        const $container = $(this);
        const uniqueId = $container.data("uniqueid");
        const codigo = $container.find(".cnae-select").val();

        if (!codigo) {
            formValido = false;
            return showError("Todos os campos de CNAE devem ser preenchidos.");
        }
        const cnae = state.cnaeByCode.get(codigo);
        if (!cnae) {
            formValido = false;
            return showError(`CNAE ${codigo} não encontrado na base local.`);
        }
        cnaesListHTML += `<li class="mb-2"><i class="fas fa-check-circle text-success me-2"></i><strong>${cnae.code}</strong> - ${cnae.description}`;
        let cnaeQuestionsHTML = '';

        let riscoCNAE = cnae.riskFixed ? parseInt(cnae.riskFixed, 10) : 0;
        let elencoCNAE = cnae.elenco;
        let dispensaProjetoCNAE = state.dispensados.includes(cnae.code);

        const $questionsContainer = $(`#cnae_container_${uniqueId}`).find(".questions-container");
        const questionMap = $questionsContainer.data('questionMap');

        if (questionMap && questionMap.size > 0) {
            let questionCounter = 0;
            for (const q of questionMap.values()) {
                const $questionBlock = $(`#q_block_${uniqueId}_${questionCounter}`);
                if ($questionBlock.is(':visible')) {
                    const resposta = $(`input[name="q_unified_${uniqueId}_${questionCounter}"]:checked`).val();
                    if (!resposta) {
                        formValido = false;
                        return showError(`Responda a pergunta para a atividade ${cnae.code}.`);
                    }

                    cnaeQuestionsHTML += `<li class="ms-4 text-muted small mb-1"><i class="fas fa-question-circle me-1"></i><strong>Q:</strong> ${q.text}<br><i class="fas fa-reply me-1 ms-2"></i><strong>R:</strong> ${resposta}</li>`;

                    const opcao = q.options.get(resposta);
                    if (opcao) {
                        if ('risk' in opcao) {
                            const riskVal = (opcao.risk === null) ? 0 : parseInt(opcao.risk, 10);
                            riscoCNAE = Math.max(riscoCNAE, riskVal);
                        }
                        if ('elenco' in opcao && opcao.elenco !== null && opcao.elenco !== undefined) {
                            if (opcao.elenco !== "") elencoCNAE = opcao.elenco;
                        }
                    }
                }
                questionCounter++;
            }
        }

        if (!formValido) return;

        const regraProjeto = state.dispensaProjetoCondicional[cnae.code];
        const respostaPrimeiraPergunta = $(`input[name="q_unified_${uniqueId}_0"]:checked`).val();
        const exigirPerguntaCondicional = respostaLevaRiscoIII(questionMap, respostaPrimeiraPergunta);
        if (riscoCNAE === 3 && exigirPerguntaCondicional && regraProjeto && Array.isArray(regraProjeto.options) && regraProjeto.options.length > 0) {
            const respostaProjeto = $(`input[name="q_projeto_${uniqueId}"]:checked`).val();
            if (!respostaProjeto) {
                formValido = false;
                return showError(`Responda a pergunta complementar para a atividade ${cnae.code}.`);
            }

            cnaeQuestionsHTML += `<li class="ms-4 text-muted small mb-1"><i class="fas fa-question-circle me-1"></i><strong>Q:</strong> ${regraProjeto.question}<br><i class="fas fa-reply me-1 ms-2"></i><strong>R:</strong> ${respostaProjeto}</li>`;

            const opcaoProjeto = regraProjeto.options.find(opt => opt.value === respostaProjeto);
            if (opcaoProjeto && Object.prototype.hasOwnProperty.call(opcaoProjeto, 'dispensaProjeto')) {
                dispensaProjetoCNAE = Boolean(opcaoProjeto.dispensaProjeto);
            }
        }

        if (riscoCNAE > 0 && (elencoCNAE === null || elencoCNAE === undefined || elencoCNAE === "")) {
            elencoCNAE = "ESTADO";
        } else if (!elencoCNAE) {
            elencoCNAE = "A";
        }

        if (riscoCNAE === 3) risk3Cnaes.push({ code: cnae.code, dispensaProjeto: dispensaProjetoCNAE });
        overallRisk = Math.max(overallRisk, riscoCNAE);

        if (rank[elencoCNAE] > rank[finalElenco]) {
            finalElenco = elencoCNAE;
        }

        if (cnaeQuestionsHTML !== '') {
            cnaesListHTML += `<ul class="list-unstyled mt-2 mb-0 border-start ms-2 ps-2 border-2 border-primary-subtle">${cnaeQuestionsHTML}</ul>`;
        }
        cnaesListHTML += `</li>`;
    });

    if (!formValido) return;

    cnaesListHTML += "</ul>";

    const roteirosVistos = new Set();
    const roteirosPorCnae = [];
    state.cnaesSelecionados.forEach(codigo => {
        const cnae = state.cnaeByCode.get(codigo);
        if (cnae && state.roteiros[cnae.code]) {
            const rotData = state.roteiros[cnae.code];
            const rotList = Array.isArray(rotData) ? rotData : [rotData];
            const rotsFiltrados = [];
            rotList.forEach(rot => {
                if (rot.url && !roteirosVistos.has(rot.url)) {
                    roteirosVistos.add(rot.url);
                    rotsFiltrados.push(rot);
                }
            });
            if (rotsFiltrados.length > 0) {
                roteirosPorCnae.push({ cnae: cnae.code, descricao: cnae.description, roteiros: rotsFiltrados });
            }
        }
    });

    const legislacoesVistas = new Set();
    const legislacoesPorCnae = [];
    if (overallRisk > 0) {
        state.cnaesSelecionados.forEach(codigo => {
            const cnae = state.cnaeByCode.get(codigo);
            if (cnae && state.legislacoes[cnae.code]) {
                const legs = state.legislacoes[cnae.code];
                const legsFiltradas = [];
                legs.forEach(leg => {
                    const key = leg.descricao.toLowerCase().trim();
                    if (!legislacoesVistas.has(key)) {
                        legislacoesVistas.add(key);
                        legsFiltradas.push(leg);
                    }
                });
                if (legsFiltradas.length > 0) {
                    legislacoesPorCnae.push({ cnae: cnae.code, descricao: cnae.description, legislacoes: legsFiltradas });
                }
            }
        });
    }

    const fiscalResponsibility = getFiscalResponsibility(formData.municipio, finalElenco);
    const orientacoes = getOrientacoes(overallRisk, formData.municipio, risk3Cnaes, fiscalResponsibility, finalElenco);
    orientacoes.roteirosPorCnae = roteirosPorCnae;
    orientacoes.legislacoesPorCnae = legislacoesPorCnae;

    displayResults(formData, cnaesListHTML, orientacoes);
    goToStep(2);
}

function getFiscalResponsibility(municipio, elencoCalculado) {
    if (elencoCalculado === "ESTADO") return "Estado";
    const municipioPact = state.municipiosPact[municipio] || "A";
    const rankMunicipio = ELENCO_RANK[municipioPact] || 1;
    const rankCNAE = ELENCO_RANK[elencoCalculado] || 1;
    return (rankMunicipio >= rankCNAE) ? "Município" : "Estado";
}

function getOrientacoes(risk, municipio, risk3Cnaes, fiscalResponsibility, elencoCalculado) {
    const orgaoResponsavel = fiscalResponsibility === 'Município' ? `Vigilância Sanitária de ${municipio}` : 'Vigilância Sanitária do Estado';
    const necessitaProjeto = risk === 3 && risk3Cnaes.some(c => {
        if (typeof c === 'string') return !state.dispensados.includes(c);
        return !c.dispensaProjeto;
    });

    let resultado = {
        risco: risk,
        projeto: 'Não se aplica',
        projetoIcon: 'fa-times-circle text-muted',
        orgao: orgaoResponsavel,
        cor: risk === 0 ? 'info' : 'success',
        riscoTexto: risk === 0 ? 'Não sujeito' : 'Nível I (Baixo Risco)',
        municipio,
        riscoNumerico: risk,
        baseOrientacaoFallback: '',
        exibirFluxoProjetoEstadual: false,
        exibirFluxoLicenciamentoEstadual: false
    };

    switch (risk) {
        case 0:
            resultado.baseOrientacaoFallback = `Esta atividade não está sujeita ao licenciamento sanitário de acordo com a legislação vigente. Ainda assim, o estabelecimento deve observar as normas sanitárias gerais e demais regulamentações aplicáveis.`;
            resultado.cor = 'info';
            resultado.riscoTexto = 'Não sujeito';
            resultado.risco = 'NA';
            resultado.orgao = 'Não se aplica';
            break;
        case 1:
            resultado.baseOrientacaoFallback = `Esta atividade está <strong>dispensada de alvará sanitário</strong>. Você pode iniciar as operações sem solicitar licença, desde que cumpra todas as normas sanitárias vigentes. O estabelecimento permanece sujeito à fiscalização da vigilância sanitária a qualquer momento.`;
            resultado.cor = 'success';
            resultado.riscoTexto = 'Baixo Risco';
            resultado.risco = 'I';
            resultado.projeto = 'Não se Aplica';
            resultado.projetoIcon = 'fa-times-circle text-muted';
            break;
        case 2:
            resultado.baseOrientacaoFallback = `O licenciamento sanitário é realizado de forma <strong>simplificada</strong>, sem inspeção prévia. O responsável legal deve protocolar o pedido junto à <strong>{{ORGAO_RESPONSAVEL}}</strong>, declarar conformidade com as normas sanitárias e garantir que o estabelecimento atenda aos parâmetros físicos, ambientais e de acessibilidade.`;
            resultado.cor = 'warning';
            resultado.riscoTexto = 'Médio Risco';
            resultado.risco = 'II';
            resultado.projeto = 'Dispensado';
            resultado.projetoIcon = 'fa-times-circle text-muted';
            break;
        case 3:
            resultado.cor = 'danger';
            resultado.riscoTexto = 'Alto Risco';
            resultado.risco = 'III';
            if (necessitaProjeto) {
                resultado.projeto = 'Sim';
                resultado.projetoIcon = 'fa-check-circle text-success';
                resultado.baseOrientacaoFallback = `Para esta classificação, o licenciamento sanitário é <strong>completo</strong>: requer análise documental, aprovação do <strong>Projeto&nbsp;Arquitetônico</strong> e uma inspeção sanitária prévia antes da emissão do alvará. Procure a <strong>{{ORGAO_RESPONSAVEL}}</strong> para iniciar o processo.`;
            } else {
                resultado.projeto = 'Dispensado';
                resultado.projetoIcon = 'fa-times-circle text-muted';
                resultado.baseOrientacaoFallback = `Embora classificado como Nível&nbsp;III, as atividades selecionadas são <strong>dispensadas da análise de projeto arquitetônico</strong>. Contudo, o licenciamento completo ainda exige <strong>análise documental</strong> e uma <strong>inspeção sanitária prévia</strong>. Procure a <strong>{{ORGAO_RESPONSAVEL}}</strong> para os demais procedimentos.`;
            }
            break;
    }

    if (fiscalResponsibility === 'Estado' && (risk === 2 || risk === 3)) {
        resultado.exibirFluxoProjetoEstadual = risk === 3 && necessitaProjeto;
        resultado.exibirFluxoLicenciamentoEstadual = true;
    }

    if (elencoCalculado === "ESTADO" && risk > 0) {
        resultado.orgao = "Vigilância Sanitária do Estado";
    }

    return resultado;
}

async function buscarContatoVISA(municipioNome) {
    const $container = $("#visaContatoContainer");
    const $content = $("#visaContatoContent");

    if (!municipioNome) {
        $container.addClass("hidden");
        return;
    }

    const norm = normalizarMunicipio(municipioNome);
    const codigoIbge = state.municipiosIbgeNorm[norm] || state.municipiosIbge[municipioNome];

    if (!codigoIbge) {
        console.warn(`Município "${municipioNome}" não encontrado no mapa IBGE.`);
        $container.addClass("hidden");
        return;
    }

    $container.removeClass("hidden");
    $content.html(buildContatoLoadingHtml(RESULT_UI_TEXT.contatoLoadingBase));

    try {
        const contatos = await fetchWithCache(CONFIG.VISA_CONTATO_STATIC_URL);
        const c = selectPreferredContato(contatos?.[codigoIbge]);

        if (!c) {
            $content.html(buildContatoNotFoundHtml(municipioNome));
            return;
        }

        $content.html(buildContatoCardHtml(c));
    } catch (err) {
        console.warn("Erro ao buscar contato VISA:", err);
        $content.html(buildContatoErrorHtml(err.message));
    }
}

function displayResults(formData, cnaesListHTML, resultado) {
    state.lastRenderedResult = {
        formData: { ...formData },
        cnaesListHTML,
        resultado: { ...resultado }
    };

    const orientacaoHtml = composeResultadoOrientacao(resultado);

    const resultHTML = [
        `<div class="alert alert-warning text-center fw-bold">${RESULT_UI_TEXT.disclaimer}</div>`,
        buildResultadoDadosInformadosHtml(formData, cnaesListHTML),
        buildResultadoCardsHtml(resultado),
        buildResultadoOrientacoesHtml(orientacaoHtml),
        buildContatoContainerHtml(),
        buildRoteirosHtml(resultado.roteirosPorCnae),
        buildLegislacoesHtml(resultado.legislacoesPorCnae)
    ].join('');

    $("#result").html(resultHTML);

    const municipioNome = formData.municipio;
    if (municipioNome) {
        buscarContatoVISA(municipioNome);
    }
}

function showError(message) { $("#error-message").text(message).show(); }
function hideError() { $("#error-message").hide(); }

function goToStep(step) {
    const $current = $('.form-section:not(.hidden)');
    const $next = $(`#step${step}`);
    if ($current.attr('id') === `step${step}`) return;

    $('.ui-stepper .step').removeClass('active');
    $(`#stepper-step-${step}`).addClass('active');

    $current.addClass('hidden-transition');
    setTimeout(() => {
        $current.addClass('hidden').removeClass('hidden-transition');
        $next.removeClass('hidden').addClass('hidden-transition');

        setTimeout(() => {
            $next.removeClass('hidden-transition');
            if (step === 2) {
                $('html, body').animate({ scrollTop: $("#consulta").offset().top - 80 }, 400);
            } else {
                $('html, body').animate({ scrollTop: $("#inicio").offset().top - 20 }, 400);
            }
        }, 50);
    }, 400);
}

function voltarPasso() {
    goToStep(1);
}

function limparBusca() {
    $("#riskForm")[0].reset();
    $("#municipio").val("").trigger("change");
    $("#cnpj").val("");
    $("#estabelecimentoNome").val("");
    $("#result").empty();
    setCnpjStatus("", "muted");
    setCnpjLoading(false);
    $(".cnae-container").remove();
    state.cnaesSelecionados.clear();
    state.cnaeCount = 0;
    state.lastRenderedResult = null;
    adicionarCNAE();
    hideError();
}

function reiniciarFluxo() {
    limparBusca();
    goToStep(1);
}

function exportPDF() {
    const wasDark = $("body").hasClass("dark-mode");
    if (wasDark) toggleDarkMode(true);

    const element = $("#step2")[0];
    const opt = {
        margin: 0.5,
        filename: "resultado_visa_digital.pdf",
        image: { type: "jpeg", quality: 0.98 },
        html2canvas: { scale: 2 },
        jsPDF: { unit: "in", format: "letter", orientation: "portrait" }
    };

    html2pdf().from(element).set(opt).save().then(() => {
        if (wasDark) toggleDarkMode(true);
    });
}

function toggleDarkMode(skipRerender = false) {
    $("body").toggleClass("dark-mode");
    $("#darkModeIcon").toggleClass("fa-moon fa-sun");
    try { STORAGE.setItem('darkMode', $("body").hasClass("dark-mode") ? 'true' : 'false'); } catch (e) {}

    if (skipRerender) return;

    $('.cnae-select, #municipio').each(function () {
        if ($(this).data('select2')) {
            const selectedValue = $(this).val();
            $(this).select2('destroy');
            $(this).select2({
                width: "100%",
                placeholder: $(this).is('#municipio') ? "-- Selecione --" : "Selecione uma atividade (CNAE)",
                matcher: $(this).is('#municipio') ? undefined : customCnaeMatcher
            }).val(selectedValue).trigger('change.select2');
        }
    });
}

Object.assign(window, {
    adicionarCNAE, removerCNAE, verificarCNAE,
    showCnaeDetails, verificarRespostaEncadeada, calcularResultado, buscarDadosCNPJ,
    voltarPasso, reiniciarFluxo, limparBusca, exportPDF, toggleDarkMode
});

$(document).ready(() => {
    $('.form-section.hidden-initially').removeClass('hidden-initially').addClass('hidden');
    if ((() => { try { return STORAGE.getItem('darkMode'); } catch { return null; } })() === 'true') {
        toggleDarkMode();
    }
    initializeData();
    setCnpjStatus("", "muted");

    if ($('#cnpj').length) {
        if ($.fn.mask) {
            $('#cnpj').mask('00.000.000/0000-00');
        }

        $('#cnpj').on('blur', function () {
            const d = normalizarCnpj($(this).val());
            if (d.length === 14) $(this).val(formatarCnpj(d));
        });

        let typingTimer;
        $('#cnpj').on('input', function () {
            clearTimeout(typingTimer);
            const d = normalizarCnpj($(this).val());
            if (d.length === 14) {
                typingTimer = setTimeout(() => {
                    buscarDadosCNPJ();
                }, 600);
            }
        });

        $('#cnpj').on('keypress', function (e) {
            if (e.which === 13) {
                e.preventDefault();
                buscarDadosCNPJ();
            }
        });
    }

    var tooltipTriggerList = [].slice.call(document.querySelectorAll('[data-bs-toggle="tooltip"]'));
    var tooltipList = tooltipTriggerList.map(function (tooltipTriggerEl) {
        return new bootstrap.Tooltip(tooltipTriggerEl);
    });
});
