# Entrega TI - Licenciamento Sanitario com Consulta Interna de CNPJ

## Documento principal

Para handover tecnico completo (arquitetura, deploy, seguranca, operacao, troubleshooting e checklist), use:

- [`DOCUMENTACAO_SISTEMA_TI.md`](./DOCUMENTACAO_SISTEMA_TI.md)

## Resumo rapido

- Frontend estatico em `public/`.
- Consulta de CNPJ feita no frontend a partir de arquivos locais em `public/dados/cnpj/` (sem dependencia de API externa).
- Base interna de CNPJ-MG em `public/dados/cnpj/` (JSON deduplicado: `estabelecimentos` + `empresas`).
- Saude: `/healthz` e `/readyz`.
- Inicializacao:

```bash
cd entrega_ti_licenciamento_com_api_minha_receita
npm start
```

Abastecimento de CNPJ-MG (a partir de JSON fonte):

```bash
npm run build:cnpj-shards -- /caminho/arquivo-cnpj-mg.json
```

Pre-compressao dos shards para Brotli (`.json.br`), com remocao dos `.json`:

```bash
npm run compress:cnpj-shards
```
