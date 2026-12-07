# Atualização 0.14.1 — copiar ou preencher zero e salvar

## O que mudou

No modo automático, os campos complementares ausentes deixam de exigir revisão. A prioridade é:

1. Valor identificado no PDF atual ou já preenchido no mês atual.
2. Valor salvo no mês anterior imediato da mesma empresa e regime, inclusive zero. Não exige confirmação formal desse mês anterior.
3. **0,00**, quando não há mês anterior ou valor disponível naquele campo.

| Regime                 | Campos abrangidos                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lucro Real / Presumido | Receita de serviços, Débito ISS, Despesas, ISS a pagar, IRPJ, CSLL, créditos ICMS/IPI/PIS/COFINS e Folga de caixa. Crédito IPI somente quando aplicável. |
| Simples Nacional       | Compras, Despesas e Folga de caixa.                                                                                                                      |

O caso em que o PIS/COFINS fica parcial somente por falta de Receita de serviços passa a salvar com a cópia/zero correspondente. As demais informações continuam vindo dos documentos. Identidade/período incorretos, falha de leitura dos valores principais e sugestões pendentes mantêm aviso específico.

A ficha é salva automaticamente e o PDF continua sendo gravado em `FISCAL\APURACAO\pasta do mês`. Os complementos não são apresentados como extração do documento: aparecem como **Zero automático** ou **Copiado de MM/AAAA**, e o PDF informa suas quantidades. Você pode corrigir os valores depois pela Conferência e gerar novamente o arquivo. Uma leitura atual válida pode substituir um complemento; um ajuste manual passa a ser preservado.

## Atualizar

1. Encerre o sistema com `Ctrl+C`.
2. Extraia o ZIP e copie o conteúdo de `ficha-gestao` para sua instalação, substituindo os arquivos do aplicativo. Preserve seu `.env`, certificado e dados locais.
3. No CMD, mantendo o certificado já usado na instalação:

```bat
cd /d C:\ficha-gestao
set "NODE_EXTRA_CA_CERTS=C:\ficha-gestao\supabase-ca.crt"
npm ci
npm run db:migrate
npm run dev
```

Se sua instalação não usa esse certificado, utilize a configuração local habitual. A migration nova é a **015**. As migrations 001 a 014 permanecem idênticas às anteriores. Nenhuma competência antiga é preenchida ou confirmada só por aplicar a migration.

4. No navegador, pressione `Ctrl+F5`.
5. Para a empresa que estava com o aviso de campos ausentes, clique em **Gerar / salvar PDF novamente**. Também pode executar o lote de novo, com **Modo automático** ativado. Autorize a pasta para leitura e gravação quando solicitado.

## Verificação

Os testes públicos usam dados fictícios e banco isolado. Cobrem primeiro mês sem histórico, campo anterior vazio, zeros e valores anteriores salvos, serviços ausentes no PIS/COFINS, os três regimes, prioridade dos documentos atuais, correção manual, origem registrada, relatório/PDF, versão concorrente e gravação do arquivo. Execute `npm test` e `npm run build` para repeti-los.

O pacote não inclui credenciais, certificados, cadastros de clientes ou documentos fiscais reais.
