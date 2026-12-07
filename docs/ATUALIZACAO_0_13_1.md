# Correção 0.13.1 — extração e documentos do Simples

## Atualizar

1. Encerre a aplicação com `Ctrl+C`.
2. Extraia o ZIP e copie o conteúdo interno de `ficha-gestao` para a instalação, substituindo os arquivos do aplicativo. Preserve `.env`, certificado e dados locais.
3. No CMD da instalação, execute:

```bat
cd /d C:\ficha-gestao
npm ci
npm run db:migrate
npm run dev
```

Se o ambiente já utiliza certificado CA local, mantenha `NODE_EXTRA_CA_CERTS` configurado antes de iniciar os comandos do Node. O certificado e as credenciais não acompanham o pacote público.

4. Atualize o navegador com `Ctrl+F5`.
5. Execute o lote novamente. PDFs já anexados com extração incompleta serão relidos. Também é possível abrir **Conferência** e usar **Reprocessar PDF** no alerta do documento.

Não há migration nova na 0.13.1. As migrations 001 a 013 permanecem inalteradas; o comando aplica a 013 se a instalação ainda estiver em uma versão anterior. Valores já conferidos continuam preservados como decisões sobre sugestões. Despesas e a cópia do mês anterior continuam disponíveis.

## O que foi corrigido

- Reconhecimento de cabeçalhos como `Receita Líq.Mês`, `Rec. Líq. Mês` e rótulos quebrados em linhas.
- Reconhecimento de variações de letras produzidas pelo OCR em palavras impressas como “apuração” e “prestação de serviço”. Os algarismos dos valores não são adivinhados nem substituídos.
- Uso das posições das palavras como alternativa ao espaçamento do texto nativo, antes de recorrer ao OCR.
- Seleção da quarta coluna de Receita Líquida do Mês em uma linha completa; para linhas incompletas, uso das coordenadas. Continua verificando a composição quando os três valores anteriores estão legíveis.
- Um total de imposto ilegível não elimina receitas legíveis de um relatório completo com fechamento centralizado. O imposto continua pendente; subtotais e resíduos não substituem o Total do Imposto.
- Se a releitura por imagem falhar, valores que já foram identificados no texto ficam disponíveis com aviso de extração parcial.

## Resultado da leitura

Cada documento informa a quantidade de campos extraídos e os campos ausentes:

| Resultado   | Comportamento                                                            |
| ----------- | ------------------------------------------------------------------------ |
| Completo    | Mostra a contagem e segue para conferência manual.                       |
| Parcial     | Mantém os campos identificados, lista os ausentes e permite reprocessar. |
| Sem valores | Informa que nenhum valor foi extraído; não anuncia sucesso de extração.  |

Concluir a execução do leitor não confirma os valores. A competência continua exigindo sua conferência, inclusive quando um valor foi copiado do mês anterior. Campos manuais, como Despesas, não fazem parte da contagem da extração do PDF.

O robô relê anexos incompletos ao repetir o lote, reutilizando o PDF anexado. Competências conferidas/fechadas e documentos já conferidos continuam protegidos. Leituras parciais ou vazias têm alerta próprio na Conferência, com o botão **Reprocessar PDF**.

## ICMS no Simples Nacional

- Ao localizar o PDF na pasta do mês, o robô anexa e lê o ICMS, inclusive reativando um documento dispensado.
- Sem PDF na pasta verificada, marca **Não se aplica / não possui**. Se a pasta fiscal ou do mês estiver comprovadamente ausente após listar sua pasta pai, também registra a dispensa.
- Falha de acesso à rede, pasta ambígua e ausência da pasta da empresa/ano continuam como problema de localização. Não são tratadas como prova de ausência de documento.
- Ao anexar o DAS manualmente sem ICMS anexado, o ICMS vazio também recebe **Não se aplica / não possui**. O cartão oferece **Anexar ICMS e fazer leitura** para quando houver o relatório.
- Um ICMS anexado e ativo é preservado. Compras continua exigindo valor conferido; ausência do PDF não preenche zero.

## DAS retificado

O robô dá prioridade ao retificado mesmo quando o nome contém mês/ano ou prefixo, por exemplo `CONFERENCIAS DAS 07-2026 RETIFICADA.pdf` ou `RETIFICADA - CONFERENCIA DAS.pdf`. Também reconhece o título de Conferência do Simples Nacional. Guias de pagamento não substituem o relatório de conferência.

Sem retificado, usa o normal. Se um normal já estiver anexado em uma competência aberta ainda não confirmada, pode ser atualizado para o retificado, preservando valores conferidos para revisão. Mais de um retificado possível continua exigindo seleção manual.

## Validação

Foram exercitados os fluxos da API em banco isolado, a extração de PDFs fictícios em texto e escaneados e os documentos anteriormente enviados para diagnóstico. A regressão do OCR utiliza apenas texto e posições de um PDF fictício. Nenhum PDF real, credencial, certificado ou cadastro de clientes foi incluído neste pacote.

O PDF usado na captura de tela desta solicitação não foi anexado, portanto essa captura específica não permite validar cada célula do documento original. Para diagnosticar um caso que continue pendente, envie o PDF completo correspondente e a competência esperada.
