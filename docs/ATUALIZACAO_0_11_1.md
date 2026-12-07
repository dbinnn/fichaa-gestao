# Correção 0.11.1 — seleção do CPP

Esta correção é destinada à instalação 0.11.0 e ajusta a busca do CPP para selecionar somente `RESUMO GERAL.pdf`. O nome aceita variações de caixa e espaços repetidos. Outros resumos, inclusive `RESUMO DA FOLHA.pdf`, e nomes com sufixo de cópia ficam fora da seleção automática. Se o arquivo correto faltar, a pendência informa o nome necessário.

## Aplicar o pacote de correção

1. Encerre `npm run dev` com `Ctrl+C` na janela de execução.
2. Extraia o conteúdo do ZIP de correção **dentro de `C:\ficha-gestao`**, aceitando substituir os arquivos. A pasta `src` do ZIP deve se juntar à pasta `src` que já existe. O ZIP de correção contém arquivos na raiz; evite criar outra subpasta do projeto.
3. Preserve o `.env`, o certificado local e as configurações de rede que a instalação já usa.
4. Abra `INICIAR_WINDOWS.bat`, que configura o certificado `supabase-ca.crt` local quando presente.
5. Atualize a página com `Ctrl+F5`, selecione as empresas e a competência e faça uma nova prévia em **Robô de documentos**.
6. Inicie o lote novamente. PDFs já anexados são preservados; o CPP ainda vazio recebe somente o `RESUMO GERAL.pdf` localizado. Confira manualmente ao terminar a leitura.

As dependências e as migrations são as mesmas da 0.11.0; esta correção não exige reinstalar as dependências nem uma nova migration.

## Certificado ao executar comandos pelo CMD

O inicializador do Windows configura a CA antes de iniciar o Node. Se for executar comandos diretamente no CMD, configure a CA nessa mesma janela. Primeiro confirme que o certificado válido da instalação anterior está em `C:\ficha-gestao\supabase-ca.crt`.

```bat
cd /d C:\ficha-gestao
set "NODE_EXTRA_CA_CERTS=C:\ficha-gestao\supabase-ca.crt"
npm run db:migrate
npm run dev
```

O comando de migration acima serve para concluir a atualização 0.11.0 se ela ainda estava pendente por erro de certificado. A variável precisa estar definida antes de iniciar o processo Node; colocá-la apenas em um `.env` lido pelo aplicativo não altera o trust store de um Node já iniciado. A validação TLS permanece ativa.

[Referência do Node.js](https://nodejs.org/docs/latest-v24.x/api/cli.html#node_extra_ca_certsfile)
