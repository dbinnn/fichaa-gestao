# Robô de documentos — versão 0.15.0

## Fluxo de uso

1. Abra a Ficha Gestão no computador que tem acesso às pastas da rede. Se necessário, faça o mapeamento habitual no Windows e conecte a VPN.
2. Acesse **Robô de documentos** no menu lateral.
3. Para salvar valores e PDFs automaticamente, mantenha **Modo automático** ativado (supervisor/administrador). Clique em **Conectar pasta geral** e autorize leitura e gravação da pasta do ano, como `E:\2026`. Também é possível selecionar a unidade/pasta que contém as subpastas dos anos.
4. Escolha ano, mês e as empresas cadastradas. A lista usa o cadastro já importado das planilhas. A busca e os botões de seleção atuam nas empresas filtradas.
5. Clique em **Localizar documentos**. A prévia apenas lista caminhos e verifica documentos existentes; ainda não cria competências nem envia PDFs.
6. Confira as empresas, arquivos e pendências e clique em **Iniciar leitura, salvar valores e PDFs** (ou **Iniciar envio e leitura** no modo manual). As competências novas elegíveis são abertas inclusive se faltarem PDFs; competências existentes são reutilizadas.
7. No modo automático, acompanhe os resultados por empresa. Fichas completas são validadas e confirmadas automaticamente, e o PDF é gravado ao lado das apurações. **Não foi possível concluir o salvamento** lista impedimentos de documentos/valores principais; campos complementares ausentes são resolvidos pelo mês anterior ou por zero; **Valores salvos; PDF pendente** permite tentar apenas a gravação novamente. O resultado permanece na tela, com **Abrir competência** para resolver exceções. No modo manual, a primeira competência pronta abre em **Conferência**; revise e use **Salvar valores e ver ficha** e **Próxima conferência**.
8. Use **Baixar relatório do lote** para obter um CSV compatível com Excel. Ele contém dados das empresas selecionadas e caminhos relativos: guarde-o apenas no ambiente do escritório.

## Pastas reconhecidas

O exemplo abaixo é fictício. Para código `812`, a pasta pode começar com `812 -` ou `00812 -`, independentemente de abreviações no restante do nome. Código `8120` não corresponde a `812`.

| Documento         | Caminho de exemplo relativo à pasta do ano                                        |
| ----------------- | --------------------------------------------------------------------------------- |
| ICMS              | `00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE ICMS.pdf`         |
| PIS/COFINS        | `00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE PIS E COFINS.pdf` |
| CPP               | `00812 - EMPRESA FICTICIA/DPTO PESSOAL/FOLHA/AGOSTO/RESUMO GERAL.pdf`             |
| IPI, se aplicável | `00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE IPI.pdf`          |
| DAS, no Simples   | `00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/CONFERENCIAS DAS.pdf`         |

A localização ignora caixa e acentos. Aceita variações como `APURAÇÃO`, `APURACOES`, `08 - AGOSTO`, `AGOSTO`, `08`, `DEPARTAMENTO PESSOAL` e `DEPTO PESSOAL`. O nome ou número de mês conflitante é recusado. Mais de uma pasta para o mesmo código, duas pastas do mesmo mês ou mais de um PDF possível após a prioridade do DAS retificado geram pendência; o sistema não escolhe arbitrariamente.

ICMS, PIS/COFINS, IPI e DAS têm aliases explícitos (por exemplo `APURACAO DO ICMS` e `CONFERENCIA DAS`). No DAS, `CONFERENCIA DAS RETIFICADA.pdf` tem prioridade sobre `CONFERENCIA DAS.pdf`. Se não houver retificado, utiliza o normal. Dois retificados possíveis continuam exigindo seleção manual. Para CPP, somente `RESUMO GERAL.pdf` é aceito, ignorando caixa e espaços repetidos. `RESUMO DA FOLHA.pdf`, `RESUMO GERAL DA FOLHA.pdf`, `RESUMO GERAL (1).pdf` e outros sufixos não entram na seleção. Se o relatório correto faltar, o CPP fica pendente. Um DAS avulso de pagamento não substitui a conferência completa de receitas e imposto.

## Conferência e repetição

- Real/Presumido seguem ICMS, PIS/COFINS, CPP e IPI quando aplicável. No Simples, seguem DAS e ICMS, respeitando a dispensa de ICMS já registrada na competência.
- Empresa com IPI ainda a definir exige decisão no cadastro antes de abrir uma competência nova. O robô não decide esse enquadramento.
- Uma execução repetida reutiliza a competência e preenche os documentos vazios. No Simples, pode atualizar um DAS normal para o retificado e reativar um ICMS dispensado se localizar seu PDF. Anexos que terminaram com campos não extraídos são relidos ao repetir o lote, sem reenviar o mesmo arquivo. Os valores já conferidos são preservados como decisões sobre sugestões, inclusive na substituição por retificado. Outros anexos existentes são preservados.
- A proteção de anexos é reavaliada dentro da transação no servidor, inclusive se outra pessoa anexar ou conferir durante o lote.
- Identidade da empresa, competência e tipo continuam passando pelas validações atuais do leitor. Divergências são mostradas e não são confirmadas automaticamente.
- No Simples, depois de listar a pasta fiscal correta do mês sem encontrar PDF de ICMS, marca **Não se aplica / não possui** automaticamente. Pasta fiscal ou mês comprovadamente ausente também dispensa o ICMS. Falha de acesso, pasta de empresa/ano ausente, pasta ambígua e nome de ICMS não reconhecido ficam para revisão. Um ICMS já anexado e ativo é preservado. Se o PDF voltar a ser localizado quando o ICMS está dispensado, é anexado e lido. No modo automático, Compras ausente usa o mês anterior; sem valor salvo, recebe zero. No modo manual, informe o valor.
- A conclusão informa quantos campos foram extraídos. Leitura parcial ou sem valores tem aviso próprio; pode seguir para conferência manual com o alerta, ou ser reprocessada. Repetir o lote relê anexos incompletos.
- Os demais PDFs ausentes, PDFs inválidos ou maiores que 20 MB ficam pendentes. Valores principais não identificados continuam como falha de leitura. Os complementos definidos abaixo seguem a política autorizada de mês anterior ou zero.
- O modo automático confirma competências completas com identificação própria de validação pelo sistema, para supervisor/administrador. Exige leitura local dos valores principais, identidade/período/tipo válidos e ausência de divergências/sugestões. Nos campos complementares ausentes, usa o valor salvo do mês anterior imediato da mesma empresa/regime; sem valor disponível, preenche 0,00. Receita de serviços ausente no PIS/COFINS é um desses complementos, portanto não impede o salvamento. A competência fica **Conferida**, sem fechamento automático. O modo manual continua exigindo revisão e confirmação pelo responsável.
- O mês anterior imediato da mesma empresa e regime fornece os campos definidos no [guia 0.13.0](ATUALIZACAO_0_13_0.md), com valores salvos, inclusive zero, mesmo sem confirmação formal da competência no modo automático. No modo manual, a cópia mantém o critério anterior de valor conferido. São rascunhos do mês atual, com origem visível, até sua confirmação manual ou automática elegível; o documento atual tem prioridade sobre rascunhos e valores já conferidos exigem decisão sobre sugestões. Campos atuais preenchidos são preservados.
- Despesas do Simples são informadas manualmente na Conferência, podendo receber o pré-preenchimento anterior para revisão. O robô não extrai esse campo do DAS/ICMS. A lista de Leituras permite retirar jobs encerrados da lista pessoal sem alterar os documentos ou o acompanhamento do lote.

## Complementos sem revisão obrigatória

| Regime               | Campos ausentes que recebem cópia ou zero                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Lucro Real/Presumido | Receita de serviços, Débito ISS, Despesas, ISS a pagar, IRPJ, CSLL, créditos ICMS/IPI/PIS/COFINS e Folga de caixa (IPI conforme aplicabilidade) |
| Simples Nacional     | Compras, Despesas e Folga de caixa                                                                                                              |

A prioridade é: valor atual do PDF, valor já preenchido no mês atual, valor salvo no mês anterior imediato e 0,00. A cópia não procura outras empresas, regimes ou meses mais antigos. Falta de uma linha no mês anterior recebe zero somente naquele campo. Ajustes manuais não são sobrescritos por cópia ou zero.

A Conferência identifica **Zero automático** ou **Copiado de MM/AAAA**. O PDF informa a quantidade de complementos e o histórico mantém sua origem. Esses campos não exigem sua revisão para salvar. Uma leitura posterior com valor real pode substituir o complemento automático; um ajuste manual posterior passa a ser preservado.

## Ficha Gestão na pasta do mês

O PDF mensal é salvo em `FISCAL/APURACAO/pasta do mês/Ficha-Gestao-CODIGO-AAAA-MM.pdf`, sob a pasta da empresa localizada por seu código. O robô utiliza a pasta existente do mês (`AGOSTO`, `08 AGOSTO` etc.). Se faltar uma subpasta fiscal/de apuração/do mês, pode criá-la após identificar uma única pasta da empresa. Empresa ou mês ambíguo exige revisão.

Antes de substituir um arquivo diferente, salva e verifica a versão anterior em `FICHAS_ANTERIORES`, dentro da pasta mensal. Conteúdo idêntico é reutilizado. O novo PDF é relido e conferido por SHA-256 antes do aviso de sucesso. O recibo inclui usuário, data, caminho relativo e versão dos dados.

O botão **Gerar / salvar PDF novamente** no lote retoma uma falha de gravação sem nova leitura. Depois de corrigir valores, a aba **Ficha Gestão** oferece **Gerar e salvar PDF na pasta da empresa**. Competências confirmadas/fechadas podem ser arquivadas sem mudar seus valores. Se os dados da competência ou cadastro mudarem, gere outra ficha; a aba indica a versão desatualizada. Arquivos alterados fora do sistema não são monitorados continuamente.

## Uso hospedado

No Render, cada pessoa usa sua conta da Ficha Gestão e seleciona **Conectar pasta geral** no próprio navegador. O Windows precisa ter acesso à pasta e permissão de gravação; o servidor processa os documentos e o navegador grava a ficha na pasta autorizada. A aba permanece aberta até finalizar os PDFs. A conta pessoal usada para GitHub/Render não é a conta das pessoas na Ficha Gestão. Veja [HOSPEDAGEM_RENDER.md](HOSPEDAGEM_RENDER.md).

## Operação e limites

Esta versão é iniciada pelo usuário no site e depende da aba aberta e do computador/rede disponíveis para localizar e enviar arquivos. Não é um serviço do Windows para execução com o navegador fechado. Os arquivos já recebidos continuam na fila do servidor se o envio for interrompido; o servidor/leitor precisa continuar em execução.

O usuário pode navegar nas outras telas da mesma aplicação durante o lote. Fechar/recarregar a página, sair da conta ou desligar o computador interrompe a parte executada pelo navegador. Ao retornar, selecione a pasta e execute outra prévia; anexos já recebidos são preservados. **Interromper lote** interrompe novos envios/acompanhamento e permite que requisições em andamento terminem. Não cancela a leitura já recebida no servidor.

A seleção de pasta exige Chrome/Edge compatível e contexto seguro (`localhost` ou HTTPS). Um endereço HTTP por IP da rede pode não liberar o seletor; use o acesso local apropriado. Permissões da pasta são concedidas pelo navegador. Esta versão pede a pasta novamente após recarregar a página e não armazena senhas, certificados de rede ou handles de pastas no banco.

A primeira validação no ambiente do escritório deve usar uma única empresa e competência conhecidas, comparando a prévia aos arquivos esperados. Os testes do código usam pastas simuladas e banco isolado; não validam o compartilhamento Windows real, as permissões do usuário ou todos os padrões do acervo.

## Atualização

1. Mantenha backup da instalação e do banco conforme a rotina do escritório.
2. Extraia a versão em pasta separada e copie para ela seu `.env` e o certificado local que a instalação já utiliza. Preserve a configuração local de `NODE_EXTRA_CA_CERTS`, se necessária.
3. Execute `npm ci`, `npm run db:migrate`, `npm run pdf:check` e `npm run dev`.
4. Atualize o navegador com `Ctrl+F5` e teste o fluxo com uma empresa.

As migrations 001 a 015 permanecem byte a byte iguais na 0.15.0. A 015 registra a origem dos complementos automáticos. A 014 registra validação automática, métodos de confirmação e recibo do PDF. A 013 registra a origem da cópia mensal. A 011 acrescenta um índice para consultar o andamento de lotes grandes. O pacote contém exemplos fictícios; o cadastro real permanece no banco já configurado. Credenciais e o `.bat` do escritório ficam fora do GitHub.

## Referências técnicas

- [Acesso a arquivos e pastas no Chrome](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access)
- [Seleção de diretório](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker)
