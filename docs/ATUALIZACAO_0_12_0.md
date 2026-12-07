# Atualização 0.12.0

## Instalação existente

1. Encerre `npm run dev` com `Ctrl+C` e mantenha o backup habitual da instalação/banco.
2. Copie o conteúdo interno da pasta `ficha-gestao` do ZIP para a pasta da instalação (por exemplo `C:\ficha-gestao`), aceitando substituir os arquivos. Preserve o `.env`, o certificado local e as configurações do escritório.
3. No CMD, entre na pasta do projeto. Se utiliza o certificado local `supabase-ca.crt`, configure-o antes de iniciar o Node:

```bat
cd /d C:\ficha-gestao
set "NODE_EXTRA_CA_CERTS=C:\ficha-gestao\supabase-ca.crt"
npm ci
npm run db:migrate
npm run dev
```

4. Confirme que `012_reading_list_clear.sql` foi aplicada. Ela cria a tabela de lista pessoal de leituras limpas; não altera valores financeiros nem apaga jobs/documentos.
5. Atualize o navegador com `Ctrl+F5`.

Use a linha `set` somente com o certificado válido que sua instalação já utiliza. O arquivo não acompanha o pacote público. Também é possível iniciar depois pelo `INICIAR_WINDOWS.bat`, que carrega esse certificado local quando presente.

## Despesas manuais no Simples

Na aba **Conferência**, preencha **Despesas** e use **Salvar e conferir valores**. O campo é manual, sem extração pelo DAS/ICMS. Se não houver despesas, confirme `0,00`; vazio continua pendente e deixa o resultado não informado.

As fórmulas ficam:

- Simples: `Resultado = mercadorias + serviços - DAS - compras - despesas`.
- Real/Presumido: mantém a regra existente, que já descontava Despesas.
- Todos: `Resultado final = Resultado - valor absoluto da folga de caixa`.

Despesas são descontadas uma única vez. A coluna aparece ao lado de **Folga de caixa** no quadro gerencial do PDF, na tela e no Excel; o gráfico inclui a categoria Despesas. O texto da ficha explica que o Resultado já considera esse desconto.

Competências abertas anteriores podem receber o campo manual ao abrir/preparar ou salvar a Conferência, com auditoria do usuário. Nenhum zero é atribuído automaticamente. Competências fechadas continuam protegidas; para informar um valor nelas, reabra pela ação normal. Relatórios com Despesas ausentes exibem o resultado como não informado até a conferência do campo.

## Limpar leituras

Na tela **Leituras**, o botão **Limpar leituras** fica ao lado de **Atualizar**. Ele retira da lista do usuário atual os jobs encerrados (concluídos, com erro ou cancelados). As leituras na fila/em andamento continuam visíveis, inclusive quando terminam depois da limpeza.

Outras pessoas conservam suas próprias listas. PDFs, versões, valores, auditoria e histórico de processamento continuam disponíveis na competência; o robô de documentos mantém seu acompanhamento normalmente. Executar novamente a limpeza sem novas leituras encerradas não modifica outros registros.

## PDF compacto

Lucro Real/Presumido usam cabeçalho e espaçamentos menores, sem forçar páginas separadas para cada seção. Nas fichas mensais, quadro, tributos e gráfico ficam em uma página. Na anual, quadro e gráfico compartilham a primeira página e os tributos ficam na segunda, inclusive com os 12 meses. A marca, os totais, os percentuais e as assinaturas permanecem presentes.

Os PDFs do Simples mantêm duas páginas e passam a incluir Despesas. Os meses do gráfico são abreviados para separar rótulos e legenda. Gere novamente os PDFs depois de salvar as despesas; arquivos já exportados permanecem como foram emitidos.
