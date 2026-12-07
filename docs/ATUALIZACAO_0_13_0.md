# Atualização 0.13.0

## Instalar na pasta atual

1. Encerre `npm run dev` com `Ctrl+C` e mantenha a cópia de segurança habitual da instalação e do banco.
2. Extraia o ZIP. Copie o conteúdo de dentro de `ficha-gestao` para a instalação, por exemplo `C:\ficha-gestao`, substituindo os arquivos do aplicativo.
3. Preserve seu `.env`, certificado local e dados privados. Eles não acompanham o ZIP público; o cadastro de empresas continua no banco configurado.
4. No CMD, execute:

```bat
cd /d C:\ficha-gestao
npm ci
npm run db:migrate
npm run dev
```

Se a instalação utiliza `supabase-ca.crt` para a conexão, antes dos comandos do Node configure o certificado válido existente:

```bat
set "NODE_EXTRA_CA_CERTS=C:\ficha-gestao\supabase-ca.crt"
```

Essa configuração vale para o CMD atual. O `INICIAR_WINDOWS.bat` também carrega esse certificado local quando presente. Mantenha a validação TLS habilitada.

5. Confirme a aplicação de `013_carry_forward_origin.sql` e atualize o navegador com `Ctrl+F5`.

As migrations 001 a 012 permanecem byte a byte iguais. A 013 acrescenta uma coluna de origem aos valores da competência; não altera os valores históricos, documentos ou confirmações existentes.

## Ler, conferir, salvar e visualizar

- Depois de anexar/processar documentos, a tela acompanha os PDFs atuais. Quando todas as leituras obrigatórias terminam sem divergência, abre **Conferência**. Você continua responsável por revisar os valores.
- Clique em **Salvar valores e ver ficha**. O sistema confere a gravação com uma nova consulta aos valores e à linha da competência no relatório antes de avisar sucesso. A aba **Ficha Gestão** mostra a tabela do mês e os tributos atualizados.
- Campo vazio continua ausente; não é convertido em zero. Valores nulos podem ser salvos, mas os campos obrigatórios permanecem pendentes. Os campos copiados ou lidos exigem conferência no mês atual.
- Se a gravação não puder ser verificada, os campos digitados ficam na tela e o aviso orienta a atualizar a competência. O sistema não informa sucesso apenas porque a requisição foi aceita.
- Em um lote do robô, a primeira empresa pronta abre na Conferência se você permanecer na tela do robô. Depois de salvar, você vê a ficha e pode clicar em **Próxima conferência** para continuar as outras empresas. Se você estiver em outra tela ou com edição pendente, o lote avisa e preserva essa edição.
- Divergências, falhas e PDFs obrigatórios ausentes continuam exigindo revisão nos Documentos. A navegação não confirma documentos nem fecha competências automaticamente.

## Valores do mês anterior

O pré-preenchimento usa o mês calendário imediatamente anterior, da mesma empresa e do mesmo regime, inclusive de dezembro para janeiro. Somente valores com confirmação individual na origem e sem sugestão pendente são copiados. Zero confirmado é um valor válido para a cópia.

| Regime               | Campos copiados                                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lucro Real/Presumido | Receita de serviços, Débito ISS, Despesas, ISS a pagar, IRPJ, CSLL, Crédito ICMS, Crédito IPI quando aplicável, Crédito PIS, Crédito COFINS e Folga de caixa |
| Simples Nacional     | Compras e Despesas na Conferência; Folga de caixa na Ficha Gestão                                                                                            |

Nesta versão, “crédito” abrange os quatro campos de crédito disponíveis na ficha. O crédito de IPI continua zero pelo sistema quando o IPI não se aplica.

A cópia ocorre ao criar a competência e ao preparar a leitura/envio pelo robô. Para uma competência existente, o botão **Copiar campos vazios do mês anterior** também permite buscar valores confirmados posteriormente na origem. Salve alterações em andamento antes de usar esse botão.

Regras da cópia:

- Apenas campos vazios, sem leitura do mês, confirmação manual ou sugestão pendente são preenchidos. Valores já existentes no mês atual são preservados.
- A origem fica identificada com mês/ano. O valor copiado é um rascunho: não recebe confirmação automática no mês atual e não é propagado para outro mês sem ser conferido e salvo.
- Um valor identificado no documento do mês atual substitui o rascunho copiado. Se o leitor não identificar um campo, o rascunho anterior fica disponível para revisão.
- Se você já conferiu/salvou o valor do mês atual, uma releitura mantém seu valor e apresenta o novo como sugestão. Escolha **Manter atual** ou **Aceitar sugestão** e salve a conferência.
- Mês anterior inexistente, valor não confirmado, empresa diferente ou regime diferente não geram cópia nem zero automático.
- No Simples, confira e salve a folga na aba **Ficha Gestão**, inclusive quando tiver sido copiada como `0,00`. Ela continua opcional.

Exemplo: os campos definidos de junho estão confirmados como `0,00`. Ao abrir julho, esses zeros aparecem com origem junho, para revisão. Os demais campos são preenchidos pelos PDFs de julho.

## DAS retificado

Na pasta do Simples, `CONFERENCIA DAS RETIFICADA.pdf` tem prioridade sobre `CONFERENCIA DAS.pdf`. Sem retificado, usa o normal. Dois retificados possíveis ficam para seleção manual.

Se um DAS normal já tiver sido anexado em uma competência aberta e ainda não confirmada, o robô pode substituí-lo pelo retificado. Valores já conferidos continuam preservados e recebem sugestões para revisão. Executar novamente o lote não duplica o mesmo anexo retificado nem troca pelo normal. Competências conferidas/fechadas são preservadas.

## ICMS no Simples

Depois de conseguir listar a pasta fiscal correta do mês sem encontrar relatório de ICMS, o robô marca **Não se aplica / não possui**. Compras continua exigindo revisão: pode receber o valor confirmado do mês anterior ou ser preenchida manualmente; ausência do PDF não significa compras zero.

Falha de acesso, pasta ausente/ambígua ou PDF com ICMS no nome não reconhecido continuam como pendência. Um ICMS já anexado e ativo é preservado. Quando o PDF é localizado em uma competência com dispensa, o robô reativa o documento, anexa e lê o arquivo; valores já conferidos são preservados para decisão sobre sugestões.

Nos demais regimes, ICMS continua obrigatório. As demais leituras, a seleção exclusiva de `RESUMO GERAL.pdf` para CPP e o PDF compacto da 0.12.0 permanecem disponíveis.

## Validação local

Os testes usam banco PostgreSQL isolado, pastas simuladas e empresas fictícias. Cobrem persistência na ficha, cópia de zero, virada do ano, prioridade do documento atual, proteção de valores conferidos, DAS retificado, reativação de ICMS e falhas de acesso. A interface foi exercitada com os componentes montados em DOM simulado nos três regimes. O compartilhamento Windows real precisa ser validado no computador do escritório com uma empresa e competência conhecidas.
