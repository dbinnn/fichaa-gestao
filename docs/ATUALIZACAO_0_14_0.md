# Atualização 0.14.0 — valores e PDF nas pastas das empresas

## Atualizar a instalação

1. Encerre a aplicação com `Ctrl+C` e mantenha a cópia de segurança habitual da instalação/banco.
2. Extraia o ZIP. Copie o conteúdo interno de `ficha-gestao` para a instalação, substituindo os arquivos do aplicativo. Preserve seu `.env`, certificado, documentos e dados locais. Não troque o `.env` pelo exemplo.
3. No CMD da instalação, execute:

```bat
cd /d C:\ficha-gestao
set "NODE_EXTRA_CA_CERTS=C:\ficha-gestao\supabase-ca.crt"
npm ci
npm run db:migrate
npm run pdf:check
npm run dev
```

Use a linha do certificado somente se esse for o certificado já utilizado em sua instalação. A migration **014** acrescenta os registros do fluxo automático; as migrations 001 a 013 mantêm os bytes da versão anterior. A atualização não confirma ou preenche competências antigas. O pacote não contém credenciais, certificados, cadastro de clientes ou documentos reais.

4. Atualize o navegador com `Ctrl+F5`. Abra **Robô de documentos** usando supervisor/administrador.
5. Mantenha **Modo automático** ativado e autorize **leitura e gravação** da pasta do ano (`E:\2026`, por exemplo). Escolha competência e empresas.
6. Clique em **Localizar documentos**, confira a prévia e depois em **Iniciar leitura, salvar valores e PDFs**. Mantenha a aba aberta.

Teste primeiro com uma empresa e um mês conhecidos. Os testes automatizados usam PostgreSQL isolado, arquivos fictícios e pastas simuladas; as permissões do compartilhamento Windows do escritório precisam ser verificadas nesse primeiro uso.

## Fluxo automático

O robô localiza e envia os documentos, espera a leitura terminar, valida os dados e confirma os valores elegíveis. A competência recebe **Conferida** e registro de **validação automática**; o fechamento continua separado. O PDF mensal é então salvo na pasta fiscal de apuração do mês:

```text
E:\2026\00812 - EMPRESA FICTICIA\FISCAL\APURACAO\08 AGOSTO\Ficha-Gestao-812-2026-08.pdf
```

Usa o código cadastrado no nome do PDF e preserva o nome real da pasta localizada, inclusive zeros à esquerda e abreviações. Aceita a pasta do ano ou a raiz que contém os anos. Cria subpastas fiscais/de apuração/do mês faltantes somente após localizar uma única empresa. Não cria uma pasta nova para uma empresa desconhecida.

| Resultado no lote            | O que aconteceu                                                    | Próximo passo                                              |
| ---------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| Valores salvos e PDF gravado | Valores confirmados, PDF escrito, relido e recibo registrado       | Consulte o arquivo na pasta                                |
| Revisão necessária           | Falta valor/documento, há leitura parcial, divergência ou sugestão | Abra a competência e resolva a pendência                   |
| Valores salvos; PDF pendente | Os valores ficaram gravados; falhou a etapa de arquivo/recibo      | Confira rede/permissões e use Gerar / salvar PDF novamente |
| Automação pendente           | O salvamento não foi confirmado                                    | Confira a mensagem e repita após resolver                  |

Uma empresa com pendência não impede as seguintes. Falha de autenticação/permissão do sistema interrompe novas operações. O relatório CSV inclui situação e caminho da ficha.

## Quando os valores podem ser confirmados sem revisão manual

- Empresa ativa, competência vigente e PDFs exigidos presentes ou dispensados pela regra do regime.
- Identidade, mês/ano e tipo válidos, reavaliados antes de salvar.
- Extração local integral com evidência de todos os campos esperados. IA isolada, números incompletos ou leituras conflitantes exigem revisão.
- Valores dos PDFs ligados à versão atual. Valores já conferidos manualmente são preservados; sugestões pendentes exigem decisão.
- Campos manuais preenchidos e confirmados, ou copiados da mesma empresa/regime no mês anterior imediato. A fonte ainda precisa estar confirmada, sem sugestão e sem alteração após a cópia.
- Todos os campos necessários, inclusive Folga de caixa, disponíveis. Zero precisa estar explícito; ausência não vira zero.

No primeiro mês sem histórico, preencha e salve os campos manuais necessários. Depois, a cópia mensal pode fornecer esses campos conforme as regras já existentes. Despesas e Folga não são extraídas de DAS/ICMS. No Simples sem ICMS, Compras precisa de valor manual confirmado ou cópia anterior válida.

As regras de seleção continuam: **DAS retificado** prioritário, normal como alternativa; **CPP somente RESUMO GERAL.pdf**. No Simples, ausência comprovada do ICMS marca **Não se aplica / não possui**; se localizar o documento, anexa e lê. Falha de acesso ou pasta ambígua não comprova ausência.

## Repetir, corrigir e preservar arquivos

Um PDF diferente já existente é copiado e verificado em **FICHAS_ANTERIORES** antes de ser substituído. Arquivo idêntico é reutilizado. O aviso de sucesso só aparece após reler o arquivo gravado e confirmar seu hash, a geração e a versão dos dados no sistema.

**Gerar / salvar PDF novamente** retoma somente o arquivo quando os valores já estão confirmados. Depois de uma correção manual, use **Gerar e salvar PDF na pasta da empresa** na aba **Ficha Gestão**. Para competências conferidas/fechadas, o robô preserva os valores e pode gerar apenas o PDF. Colaboradores podem arquivar competências já confirmadas; a confirmação automática exige supervisor/administrador.

A aba indica quando os dados ou o cadastro mudaram depois da geração. Alterações feitas diretamente no arquivo fora do sistema não são monitoradas continuamente. Fechar/recarregar o navegador interrompe a parte que acessa a rede; ao voltar, autorize a pasta e repita o lote. O sistema preserva anexos e competências existentes.

Desative **Modo automático** para continuar com o fluxo anterior de leitura, conferência manual e salvamento. Os layouts dos relatórios permanecem: Real/Presumido mensal compacto em uma página, Simples mensal em duas.

## Verificação da atualização

Execute `npm test` e `npm run build` em uma cópia do código para repetir a suíte pública e a compilação. Os testes novos cobrem os três regimes, valores ausentes, cópia mensal de zeros, fonte anterior alterada, permissões, versão concorrente, PDFs determinísticos, recibos, preservação de ficha fechada, backup do arquivo anterior, corrupção e retomada de falha de gravação.
