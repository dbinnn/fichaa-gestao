# Ficha Gestão — Rocha Contábil

Sistema de conferência mensal de empresas, leitura de apurações em PDF, validação de valores, indicadores e exportação de fichas em PDF e Excel.

**Aplicativo na versão 0.15.0.** Esta distribuição do código não inclui credenciais, certificados locais, catálogo de clientes ou documentos fiscais reais. A identidade visual pública foi mantida.

## Hospedagem e uso pela equipe

Para publicar no Render, siga [docs/HOSPEDAGEM_RENDER.md](docs/HOSPEDAGEM_RENDER.md). A versão inclui Docker com as ferramentas de PDF e um Blueprint para uma instância de 2 GB. Use o Supabase existente; o plano/custo é revisado no painel antes de criar o serviço.

A instalação é do escritório: cada pessoa entra com seu acesso liberado e escolhe **Conectar pasta geral** no computador que acessa E:/rede. O Render lê os documentos e o navegador grava os PDFs na pasta autorizada. As pessoas não precisam das credenciais de GitHub/Render nem executar Node localmente para usar a versão hospedada.

## Funcionalidades

- Empresas: cadastro, importação de planilhas com prévia, responsáveis, ativação/inativação e lixeira.
- Competências independentes por empresa, ano e mês, com conferência e fechamento.
- Leitura local de PDFs com Poppler e Tesseract, evidência textual e página de origem.
- Robô de documentos: seleção de empresas e competência, localização dos PDFs nas pastas da rede, criação/reutilização de competências e envio em lote com prévia, acompanhamento e relatório de pendências.
- Lucro Real/Presumido: ICMS, IPI quando aplicável, PIS/COFINS e CPP, incluindo RAT.
- Simples Nacional: DAS para mercadorias, serviços e imposto; ICMS para Compras, com dispensa explícita do documento por competência.
- Despesas manuais na Conferência de todos os regimes, inclusive Simples Nacional; resultado e exportações consideram o valor uma única vez.
- Valores manuais, sugestões de releitura e preservação de valores já conferidos.
- Modo automático para supervisor/administrador: leitura → complementos do mês anterior/zero → validação → valores confirmados → PDF gravado na pasta de apuração do mês. Pendências ficam para revisão.
- Modo manual preservado: leitura → Conferência → Salvar valores e ver ficha.
- Cópia dos campos definidos do mês anterior, incluindo zero, com origem visível; no modo automático, usa o valor salvo mais recente do mês anterior imediato e preenche zero quando esse campo não tem valor disponível. Dados atuais têm prioridade.
- DAS retificado prioritário, inclusive com competência/prefixos no nome; ICMS ausente na pasta dispensado automaticamente no Simples Nacional.
- Resultado de extração completo/parcial/sem valores, com contagem por documento; repetição do lote relê anexos incompletos.
- Leitura por posições do PDF e OCR compatível com cabeçalhos compactos e variações das palavras impressas do DAS.
- Carga total, percentuais sobre vendas, folga de caixa e resultado final.
- Fichas mensais/anuais com cabeçalho da empresa, gráfico e exportação PDF/Excel.
- PDF compacto de Lucro Real/Presumido: mensal em uma página e anual em duas; Despesas ao lado de Folga de caixa no quadro gerencial.
- Limpeza pessoal da lista de leituras encerradas, preservando fila em andamento, documentos e histórico.
- Administrador, supervisor e colaborador; histórico auditável, confirmação conjunta de documentos e exclusão definitiva da lixeira.

O sistema apoia a conferência; valores e enquadramentos precisam ser revisados pelo responsável antes do fechamento.

## Tecnologias

Vue 3, TypeScript, Vite, Node.js, Express, PostgreSQL e Supabase Auth/Storage. As exportações utilizam PDFKit e ExcelJS. O leitor local utiliza Poppler e Tesseract. A integração opcional de IA é configurada no servidor.

## Instalação

Requisitos: Node.js 24.12 ou superior, um projeto Supabase e Poppler/Tesseract para leitura local de PDFs.

No CMD do Windows, na pasta que contém `package.json`:

```bat
copy .env.example .env
npm ci
```

Preencha o `.env` **local** com suas configurações. Mantenha `SUPABASE_SERVICE_ROLE_KEY` e a conexão do banco somente no servidor. Não use chaves administrativas em variáveis `VITE_*`.

```bat
npm run db:migrate
npm run pdf:check
npm run dev
```

Interface: `http://localhost:5173`. API local: porta `3001`, salvo configuração diferente.

O `.env.example` contém apenas modelos. No Render, use as variáveis de servidor descritas no `.env.render.example`; a configuração pública do navegador é obtida em tempo de execução e chaves administrativas permanecem no servidor. Se a conexão exigir uma autoridade certificadora adicional, obtenha o certificado no seu ambiente e configure `NODE_EXTRA_CA_CERTS` localmente. O certificado não acompanha esta distribuição.

Configuração, primeiro administrador e atualização: [docs/INSTALACAO.md](docs/INSTALACAO.md).

## Demonstração e dados privados

`data/importacoes/empresas-exemplo.json` contém quatro registros fictícios. A tela só os carrega ao escolher **Carregar exemplos fictícios**. Não importe esses exemplos no banco de produção.

Para dados reais, envie suas próprias planilhas pela interface autenticada. Para um catálogo preparado privado, configure `COMPANY_IMPORT_SEED_PATH` no `.env`, apontando para um arquivo mantido fora do Git. Veja [data/importacoes/README.md](data/importacoes/README.md).

## Comandos

| Comando              | Finalidade                                      |
| -------------------- | ----------------------------------------------- |
| `npm run dev`        | Iniciar interface e API no desenvolvimento      |
| `npm run build`      | Verificar tipos e compilar                      |
| `npm start`          | Iniciar a API compilada                         |
| `npm test`           | Executar os testes públicos com dados fictícios |
| `npm run db:migrate` | Aplicar migrations pendentes                    |
| `npm run pdf:check`  | Verificar ferramentas locais de PDF/OCR         |

Os testes utilizam banco isolado e não precisam de credenciais reais. Casos que dependiam de documentos privados foram retirados da distribuição pública.

## Robô de documentos

Abra **Robô de documentos**, mantenha **Modo automático** ativado (supervisor/administrador), autorize leitura e gravação da pasta do ano, escolha mês e empresas e use **Localizar documentos**. Depois de conferir a prévia, clique em **Iniciar leitura, salvar valores e PDFs**. O sistema processa os documentos, valida identidade/período/tipo, completa os campos autorizados pelo mês anterior ou por zero, valida os valores e sua origem, salva a competência e grava a ficha na pasta do mês:

```text
E:\2026\00812 - EMPRESA FICTICIA\FISCAL\APURACAO\08 AGOSTO\Ficha-Gestao-812-2026-08.pdf
```

O lote informa separadamente PDFs gravados, valores salvos com PDF pendente e casos para revisão. Um PDF anterior diferente fica em `FICHAS_ANTERIORES` antes da substituição. **Gerar / salvar PDF novamente** retoma o arquivo sem repetir OCR. A aba **Ficha Gestão** também oferece gravação na pasta após uma correção. Competências conferidas/fechadas mantêm seus valores; o robô pode gerar apenas o PDF delas.

Campos complementares ausentes usam o mês anterior e, sem valor salvo, recebem 0,00 automaticamente. Real/Presumido: Receita de serviços, Débito ISS, Despesas, ISS a pagar, IRPJ, CSLL, créditos e Folga de caixa. Simples: Compras, Despesas e Folga de caixa. A ausência de Receita de serviços no PIS/COFINS deixa de bloquear o salvamento quando esse complemento estiver resolvido. Valores do PDF atual e ajustes manuais têm prioridade. Falhas nos documentos/valores principais, divergências de identidade e sugestões pendentes são sinalizadas. A validação automática tem identificação própria no histórico e no PDF; o fechamento permanece separado. Desative o modo automático para seguir o fluxo manual anterior.

Use Chrome/Edge em `localhost` ou HTTPS, com a rede acessível e a aba aberta. A pasta é autorizada pelo seletor do navegador; senhas de rede ficam no Windows. No modo manual, o seletor pede somente leitura. Regras de ICMS opcional, DAS retificado, localização por código e cópia mensal continuam valendo. Veja [o guia do robô](docs/ROBO_DOCUMENTOS.md) e [a atualização 0.14.1](docs/ATUALIZACAO_0_14_1.md).

Na seleção automática de CPP, o único nome aceito é `RESUMO GERAL.pdf` (ignorando caixa e espaços repetidos). `RESUMO DA FOLHA.pdf`, cópias e outros nomes permanecem fora da seleção. Atualização da 0.11.0: [docs/ATUALIZACAO_0_11_1.md](docs/ATUALIZACAO_0_11_1.md).

## Atualização 0.15.0

Veja [docs/ATUALIZACAO_0_15_0.md](docs/ATUALIZACAO_0_15_0.md) e [o guia do Render](docs/HOSPEDAGEM_RENDER.md). Inclui ambiente de produção, configuração pública em tempo de execução, limites individuais da equipe e encerramento coordenado. Migrations 001 a 015 preservadas.

## Atualização 0.14.1

Veja [docs/ATUALIZACAO_0_14_1.md](docs/ATUALIZACAO_0_14_1.md). No modo automático, os complementos ausentes recebem o valor do mês anterior ou 0,00, sem exigir conferência desses campos. A migration 015 registra a origem; as migrations 001 a 014 permanecem inalteradas.

## Atualização 0.14.0

Veja [docs/ATUALIZACAO_0_14_0.md](docs/ATUALIZACAO_0_14_0.md): a migration 014 registra validação automática e recibo do PDF. As migrations 001 a 013 permanecem inalteradas. Preserve seu `.env` e certificado ao substituir os arquivos.

## Correção 0.13.1

Veja [docs/ATUALIZACAO_0_13_1.md](docs/ATUALIZACAO_0_13_1.md). A correção melhora extração de DAS, identifica leituras vazias, relê anexos incompletos e trata ICMS opcional também ao anexar o DAS manualmente. Reinicie a aplicação e execute o lote novamente ou use **Reprocessar PDF**.

## Atualização 0.13.0

Siga [docs/ATUALIZACAO_0_13_0.md](docs/ATUALIZACAO_0_13_0.md): aplicar a migration 013, reiniciar a aplicação e testar uma competência. O guia detalha os campos de cada regime, a prioridade dos PDFs e o fluxo de conferência. As migrations 001 a 012 permanecem inalteradas.

## Atualização 0.12.0

Veja [docs/ATUALIZACAO_0_12_0.md](docs/ATUALIZACAO_0_12_0.md) para aplicar a migration 012, preencher Despesas no Simples e usar a limpeza da lista de leituras. Despesas ausentes permanecem pendentes; confirme zero manualmente quando não houver despesas.

## Atualizar o repositório

Siga [docs/ATUALIZAR_GITHUB.md](docs/ATUALIZAR_GITHUB.md). Os arquivos retirados estão listados em [docs/ARQUIVOS_REMOVIDOS_PUBLICACAO.md](docs/ARQUIVOS_REMOVIDOS_PUBLICACAO.md).

O `.gitignore` não apaga arquivos já rastreados nem commits antigos. Se segredos já foram publicados, consulte o [procedimento oficial de remoção](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository).

Preserve as licenças de componentes de terceiros, incluindo `assets/fonts/LICENSE.txt`.
