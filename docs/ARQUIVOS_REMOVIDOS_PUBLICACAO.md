# Arquivos retirados da distribuição pública

Use esta lista na cópia clonada para publicação. Copiar arquivos novos por cima não exclui itens antigos ausentes no ZIP.

## Configuração e dados privados

- `.env` e variantes com valores reais, exceto `.env.example`.
- `supabase-ca.crt` e outros certificados/chaves locais.
- `data/importacoes/empresas-iniciais.json`, substituído pelo catálogo fictício `empresas-exemplo.json`.
- `docs/ESPECIFICACAO_ORIGINAL.txt` e `docs/ACEITE.md`, substituídos pela documentação pública.

## Instruções antigas substituídas

- `IMPORTAR_EMPRESAS_V04.md`.
- `ATUALIZAR_WINDOWS.md`, `ATUALIZAR_V03.md`.
- `ATUALIZAR_0_5_0.md`, `ATUALIZAR_0_6_0.md`, `ATUALIZAR_0_7_0.md`, `ATUALIZAR_0_7_1.md`.
- `ATUALIZAR_0_8_0.md`, `ATUALIZAR_0_8_1.md`.
- `ATUALIZAR_0_9_0.md`, `ATUALIZAR_0_9_1.md`, `ATUALIZAR_0_9_2.md`, `ATUALIZAR_0_9_3.md`.
- `ATUALIZAR_0_10_0.md`.
- `CORRECAO_0_3_1.md`, `CORRECAO_0_4_1.md`, `CORRECAO_0_4_2.md`, `CORRECAO_0_4_3.md`, `CORRECAO_0_4_4.md`, `CORRECAO_0_5_1.md`.

As instruções atuais estão em `README.md`, `docs/INSTALACAO.md` e `docs/ATUALIZAR_GITHUB.md`. Os testes públicos utilizam identificadores fictícios e não dependem de PDFs de clientes.

## Arquivos gerados

Retire `node_modules`, `build`, `dist`, logs, uploads, exportações, bancos locais, backups e ZIPs do projeto que estivessem rastreados. Mantenha os arquivos de execução e backups do escritório fora da cópia de publicação.

Esta lista trata a árvore atual do projeto. A remoção do histórico antigo é uma etapa separada.
