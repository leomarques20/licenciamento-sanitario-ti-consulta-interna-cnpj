# Documentacao Tecnica Completa - Sistema de Licenciamento Sanitario

## 1. Visao Geral

Este pacote entrega uma aplicacao web para consulta orientativa de risco sanitario por CNAE e municipio, com:

- Frontend estatico em `public/` (HTML, CSS, JS, bases JSON).
- Backend Node.js (`server.js`) para servir estaticos e expor o endpoint interno `GET /api/cnpj`.
- Consulta de CNPJ exclusivamente local, utilizando base JSON interna de MG.

Nao ha banco de dados, fila ou cache externo. O sistema e stateless.

## 2. Escopo Da Entrega

### Incluido

- Consulta de classificacao de risco sanitario por CNAE.
- Definicao de responsabilidade fiscalizatoria (Municipio/Estado).
- Renderizacao de orientacoes, roteiros, legislacoes e contato da vigilancia.
- Consulta de CNPJ server-side para preenchimento assistido do formulario, com base interna JSON deduplicada (MG).
- Endpoints de saude (`/healthz`, `/readyz`).
- Hardening de cabecalhos, CORS configuravel e rate limiting.

### Nao Incluido

- Autenticacao/autorizacao de usuario.
- Persistencia de historico de consultas.
- Banco de dados relacional/noSQL.
- Escalonamento horizontal nativo (requer camada de infraestrutura).

## 3. Arquitetura

```mermaid
flowchart LR
  U[Usuario - Browser] --> RP[Reverse Proxy TLS - Nginx/Apache/LB]
  RP --> APP[Node.js server.js]
  APP --> STATIC[Arquivos estaticos em public]
  APP --> CNPJ_ENDPOINT[/GET /api/cnpj/]
  STATIC --> DATA[JSON local em public/dados]
```

## 4. Estrutura De Pastas

```text
entrega_ti_licenciamento_com_api_minha_receita/
|-- package.json
|-- server.js
|-- README_TI.md
|-- DOCUMENTACAO_SISTEMA_TI.md
`-- public/
    |-- index.html
    |-- css/styles.css
    |-- js/
    |   |-- app.js
    |   |-- config.js
    |   `-- safe-storage.js
    |-- dados/
    |   |-- cnae.json
    |   |-- elencocnae.json
    |   |-- municipios_pacto.json
    |   |-- municipios_ibge.json
    |   |-- dispensa_projeto_condicional.json
    |   |-- dispensados.json
    |   |-- legislacoes.json
    |   |-- roteiros.json
    |   |-- visa_contatos.json
    |   |-- cnae_keywords.json
    |   |-- ibge_cnae.json
    |   `-- notas.json
    `-- logo/
```

## 5. Requisitos De Ambiente

- Node.js `>=18`.
- Sistema operacional Linux recomendado para producao.
- Reverse proxy TLS (Nginx, Apache, HAProxy ou LB equivalente).

## 6. Configuracao

As configuracoes sao feitas por variaveis de ambiente no processo Node.

| Variavel | Padrao | Descricao | Recomendacao Producao |
|---|---:|---|---|
| `HOST` | `0.0.0.0` | Interface de bind do servidor | `127.0.0.1` atras de proxy |
| `PORT` | `8080` | Porta HTTP local | manter interno |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Janela do rate limit por IP | `60000` |
| `RATE_LIMIT_MAX` | `60` | Requisicoes maximas por IP na janela | ajustar conforme volume |
| `LOCAL_CNPJ_CACHE_TTL_MS` | `300000` | TTL de cache em memoria dos shards de CNPJ | `300000` (ou menor em atualizacoes frequentes) |
| `DISABLE_MG_ONLY_FILTER` | `false` | Desativa filtro de UF MG na base interna | manter `false` |
| `TRUST_PROXY` | `false` | Considera `X-Forwarded-For`/`Proto` | `true` com proxy confiavel |
| `FORCE_HSTS` | `false` | Forca envio de HSTS | `true` apenas com HTTPS |
| `CORS_ALLOW_ALL` | `false` | Libera CORS para qualquer origem | manter `false` |
| `CORS_ALLOWED_ORIGINS` | vazio | Lista de origens permitidas (CSV) | definir dominios oficiais |
| `DISABLE_CSP` | `false` (indireto) | Desativa CSP quando `true` | manter desativado (`false`) |

Exemplo recomendado:

```bash
HOST=127.0.0.1
PORT=8080
TRUST_PROXY=true
FORCE_HSTS=true
CORS_ALLOWED_ORIGINS=https://app.suaempresa.com,https://www.suaempresa.com
RATE_LIMIT_MAX=60
RATE_LIMIT_WINDOW_MS=60000
DISABLE_CSP=false
LOCAL_CNPJ_CACHE_TTL_MS=300000
DISABLE_MG_ONLY_FILTER=false
```

## 7. Execucao

### 7.1 Execucao Simples

```bash
cd entrega_ti_licenciamento_com_api_minha_receita
npm start
```

### 7.2 Healthcheck

```bash
curl -i http://127.0.0.1:8080/healthz
curl -i http://127.0.0.1:8080/readyz
```

Resposta esperada:

```json
{"status":"ok"}
```

## 8. Consulta Interna De CNPJ

### 8.1 Endpoint

- Metodo: `GET`
- Rota: `/api/cnpj`
- Query string obrigatoria: `cnpj` (14 digitos; nao aceita sequencia repetida)

Exemplo:

```http
GET /api/cnpj?cnpj=00000000000191
```

### 8.2 Regras De Validacao

- Metodo diferente de `GET` retorna `405`.
- CNPJ invalido retorna `400`.
- Se nao houver registro local na base interna, retorna `404`.
- Rate limit por IP retorna `429`.
- Falha de leitura da base local retorna `500`.

### 8.3 Status Codes

| Codigo | Cenario |
|---|---|
| `200` | Consulta processada com sucesso |
| `400` | CNPJ invalido |
| `404` | CNPJ nao encontrado na base interna |
| `405` | Metodo nao permitido |
| `429` | Rate limit excedido |
| `500` | Falha na consulta local |

### 8.4 Headers De Rate Limit

Para o endpoint `/api/cnpj`, o backend retorna:

- `X-RateLimit-Limit`
- `X-RateLimit-Remaining`
- `X-RateLimit-Reset`

## 9. Regras De Negocio No Frontend

### 9.1 Risco E Responsabilidade

- O risco final e o maior risco entre CNAEs selecionados.
- A responsabilidade fiscalizatoria considera o pacto municipal e o elenco calculado.
- Para resultado "Nao sujeito", responsabilidade e projeto aparecem como "Nao se aplica".

### 9.2 Contato De Vigilancia

A selecao de contato segue prioridade:

1. Vigilancia Sanitaria.
2. Vigilancia em Saude.
3. Secretaria de Saude.
4. Prefeitura Municipal.

Entre candidatos da mesma prioridade, vence o mais completo (endereco, CEP, telefone, email, site).

### 9.3 Preenchimento Por CNPJ

- Campo CNPJ e opcional.
- Quando informado e valido, o frontend consulta `/api/cnpj`.
- CNAEs retornados sao cruzados com base local para montar formulario.
- Usuario ainda pode revisar/editar CNAEs e municipio antes do calculo.

## 10. Camada De Dados

Todas as bases estao em `public/dados/` e sao consumidas localmente.

Padrao adotado:

- JSON formatado com indentacao de 2 espacos.
- `municipios_pacto.json` substitui o legado CSV.
- Chaves padronizadas em camelCase nas bases normalizadas.
- Base CNPJ interna em shards JSON por primeiro digito do CNPJ.

### 10.1 Estruturas Principais

`municipios_pacto.json`:

```json
[
  { "municipio": "Abadia dos Dourados", "pacto": "A" }
]
```

`cnae.json`:

```json
[
  {
    "cnae": "0111-3/01",
    "descricao": "Cultivo de arroz",
    "observacao": "",
    "riscoFixo": "0",
    "perguntas": []
  }
]
```

`elencocnae.json`:

```json
[
  {
    "cnae": "1031-7/00",
    "descricao": "Fabricao de conservas de frutas",
    "observacao": "...",
    "elencoFixo": "",
    "perguntas": []
  }
]
```

`dados/cnpj/manifest.json`:

```json
{
  "schemaVersion": 3,
  "format": "deduplicated-v2",
  "shardCompression": "br",
  "keepJson": false,
  "estabelecimentosShards": ["cnpj_estab_shard_0.json", "...", "cnpj_estab_shard_9.json"],
  "empresasShards": ["cnpj_empresas_shard_0.json", "...", "cnpj_empresas_shard_9.json"]
}
```

`dados/cnpj/cnpj_estab_shard_0.json`:

```json
{
  "00000000000191": [310620, "5611201", "4721102,5611203"]
}
```

`dados/cnpj/cnpj_empresas_shard_0.json`:

```json
{
  "00000000": "EMPRESA EXEMPLO MG LTDA"
}
```

Observacoes de compactacao:

- `uf` e `nomeFantasia` nao sao armazenados nos shards internos.
- O municipio e armazenado como codigo IBGE na posicao `0` do array e resolvido no backend via `dados/municipios_ibge.json`.
- A razao social e deduplicada por `basico` nas shards `cnpj_empresas_shard_*`.
- O basico nao e repetido no shard de estabelecimentos (e derivado dos 8 primeiros digitos do CNPJ no backend).

## 11. Seguranca Implementada

Controles presentes no `server.js`:

- Validacao de entrada (`cnpj`).
- Rate limiting in-memory por IP para `/api/cnpj`.
- Cabecalhos de seguranca:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Resource-Policy: same-origin`
- CSP habilitada por padrao.
- HSTS condicional para ambientes HTTPS.
- Protecao contra path traversal na resolucao de arquivo estatico.
- Restricao de metodos HTTP por rota.

## 12. Politica De Cache

- `index.html` e HTML: `Cache-Control: no-store`.
- Arquivos em `/dados/`: `public, max-age=300`.
- Demais estaticos: `public, max-age=86400`.

## 13. Dependencias Externas

### 13.1 Runtime

- Nenhuma dependencia externa para consulta de CNPJ (base 100% local).

### 13.2 Assets CDN (Frontend)

- Bootstrap (CSS/JS) via jsDelivr.
- jQuery e Select2.
- Font Awesome.
- Google Fonts.
- html2pdf.js.
- jquery.mask.

Se o ambiente de producao nao tiver internet aberta, esses assets devem ser internalizados.

## 14. Deploy Recomendado Em Producao

### 14.1 Processo Node (systemd)

Arquivo sugerido: `/etc/systemd/system/licenciamento-sanitario.service`

```ini
[Unit]
Description=Licenciamento Sanitario
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/licenciamento-sanitario
ExecStart=/usr/bin/node /opt/licenciamento-sanitario/server.js
Restart=always
RestartSec=3
User=www-data
Group=www-data
Environment=HOST=127.0.0.1
Environment=PORT=8080
Environment=TRUST_PROXY=true
Environment=FORCE_HSTS=true
Environment=CORS_ALLOWED_ORIGINS=https://app.suaempresa.com
Environment=RATE_LIMIT_MAX=60
Environment=RATE_LIMIT_WINDOW_MS=60000
Environment=DISABLE_CSP=false

[Install]
WantedBy=multi-user.target
```

Comandos:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now licenciamento-sanitario
sudo systemctl status licenciamento-sanitario
```

### 14.2 Reverse Proxy Nginx (exemplo)

```nginx
server {
  listen 443 ssl http2;
  server_name app.suaempresa.com;

  ssl_certificate     /etc/letsencrypt/live/app/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/app/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
  }
}
```

## 15. Monitoracao E Operacao

### 15.1 Verificacoes Minimas

- Healthcheck: `GET /healthz` e `GET /readyz`.
- Taxa de erro do endpoint interno: monitorar `4xx`, `429`, `5xx` em `/api/cnpj`.
- Latencia da consulta interna de CNPJ.
- Integridade e atualizacao da base local de CNPJ em `public/dados/cnpj`.

### 15.2 Logs

- O backend registra startup e erros de execucao.
- Recomenda-se centralizacao em stack de logs (ELK, Loki, Datadog ou equivalente).
- Habilitar rotacao de logs no host.

## 16. Privacidade E Dados Pessoais

- O sistema nao persiste historico de consultas do usuario em banco local.
- O campo CNPJ e enviado apenas quando o usuario aciona a consulta de CNPJ.
- A resposta da consulta CNPJ nao e armazenada permanentemente no backend.
- Recomenda-se nao registrar payload completo de CNPJ em logs de producao.

## 17. Procedimento De Atualizacao De Dados

1. Atualizar arquivos JSON em `public/dados/`.
2. Validar formato JSON (lint/parse).
3. Executar smoke test local.
4. Publicar em homologacao.
5. Validar fluxos funcionais.
6. Promover para producao.

Para abastecimento da base de CNPJ MG a partir de um arquivo-fonte JSON:

```bash
cd entrega_ti_licenciamento_com_api_minha_receita
npm run build:cnpj-shards -- /caminho/arquivo-cnpj-mg.json
```

O script acima gera/atualiza:

- `public/dados/cnpj/cnpj_estab_shard_0.json` ate `cnpj_estab_shard_9.json`
- `public/dados/cnpj/cnpj_empresas_shard_0.json` ate `cnpj_empresas_shard_9.json`
- `public/dados/cnpj/manifest.json` no schema deduplicado
- formato normalizado para consumo direto do endpoint interno `/api/cnpj`

Para pre-compressao Brotli dos shards (mantendo `manifest.json`):

```bash
cd entrega_ti_licenciamento_com_api_minha_receita
npm run compress:cnpj-shards
```

Observacao: o `server.js` tenta ler nessa ordem para cada shard: `.json`, `.json.br`, `.json.gz`.

Smoke test sugerido:

```bash
curl -I http://127.0.0.1:8080/
curl -I http://127.0.0.1:8080/dados/municipios_pacto.json
curl -i "http://127.0.0.1:8080/api/cnpj?cnpj=00000000000191"
```

## 18. Troubleshooting

| Sintoma | Causa Provavel | Acao |
|---|---|---|
| `/api/cnpj` retorna `429` | Limite por IP atingido | Aumentar `RATE_LIMIT_MAX` com criterio |
| `/api/cnpj` retorna `404` | CNPJ ausente na base interna local | Abastecer/atualizar shards internos |
| `500` em `/api/cnpj` | Falha na leitura/parse dos shards locais | Validar integridade dos arquivos e permissao de leitura |
| CORS bloqueado no browser | Origem nao permitida | Ajustar `CORS_ALLOWED_ORIGINS` |
| HSTS ausente | Sem HTTPS/proxy mal configurado | Garantir `X-Forwarded-Proto=https` e `FORCE_HSTS=true` |
| Front sem estilo/JS parcial | CDN bloqueada | Internalizar bibliotecas externas |

## 19. Checklist De Homologacao TI

- [ ] Endpoint `/healthz` retornando `200`.
- [ ] Consulta manual por CNAE funcionando.
- [ ] Consulta por CNPJ funcionando.
- [ ] Roteiros e legislacoes renderizados.
- [ ] Contato da vigilancia exibido corretamente.
- [ ] Cabecalhos de seguranca presentes.
- [ ] CORS restrito aos dominios oficiais.
- [ ] Node executando atras de HTTPS/reverse proxy.
- [ ] Logs e monitoracao configurados.
- [ ] Backup/controle de versao dos arquivos `public/dados/`.

## 20. Limitacoes Conhecidas

- Rate limiting e in-memory (por processo), sem sincronizacao distribuida.
- Sem autenticacao na rota `/api/cnpj`.
- Dependencia de bibliotecas CDN no frontend (a menos que internalizadas).

## 21. Referencias De Boas Praticas

Estrutura e abordagem desta documentacao foram organizadas com base em referencias de documentacao tecnica e operacao:

- Diataxis (organizacao por tipo e objetivo de documentacao): https://diataxis.fr/
- Write the Docs - Software documentation guide: https://www.writethedocs.org/guide/
- Write the Docs - Documentation principles: https://www.writethedocs.org/guide/writing/docs-principles/
- Google Developer Documentation Style Guide: https://developers.google.com/style
- Twelve-Factor App (configuracao por variaveis de ambiente): https://12factor.net/config
- MDN - HTML: boas praticas em acessibilidade: https://developer.mozilla.org/pt-BR/docs/Learn_web_development/Core/Accessibility/HTML
- Node.js Security Best Practices: https://nodejs.org/en/learn/getting-started/security-best-practices
- OWASP ASVS Project: https://owasp.org/www-project-application-security-verification-standard/
