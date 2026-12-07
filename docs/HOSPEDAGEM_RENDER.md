# Hospedar a Ficha Gestão no Render

## Como a equipe vai usar

Esta instalação é exclusiva do escritório, com um único banco e cadastros compartilhados. Cada pessoa entra com sua própria conta liberada pelo administrador e, em **Robô de documentos → Conectar pasta geral**, seleciona a pasta disponível em seu Windows, como `E:\2026`. Pode selecionar a raiz que contém os anos.

O navegador lista e envia somente os documentos das empresas escolhidas. O Render lê os PDFs, salva os valores no Supabase e gera a ficha. O navegador grava e verifica o PDF na pasta fiscal do mês autorizada por aquela pessoa. A permissão de pasta pertence ao navegador/computador que a concedeu; outro usuário precisa fazer sua própria seleção. O site não armazena senhas da rede.

Use Chrome/Edge compatível com o seletor de diretório, pelo endereço HTTPS do site. A unidade precisa estar acessível ao usuário do Windows, com rede/VPN conectada e permissão de gravação. Mantenha a aba aberta até terminar o lote e a gravação dos PDFs. Fora de um computador com acesso à pasta, ainda é possível consultar os dados e baixar relatórios pelo site.

As contas da equipe são da Ficha Gestão. Elas não precisam de acesso ao seu GitHub, Render ou painel Supabase. Sua conta pessoal pode administrar a hospedagem e o repositório. Administrador gerencia usuários; supervisor/administrador usa o modo automático; colaborador mantém as permissões existentes.

## 1. Atualizar o GitHub

Extraia o ZIP e envie o **conteúdo** da pasta `ficha-gestao` para o repositório que será conectado ao Render. `package.json`, `Dockerfile` e `render.yaml` devem aparecer na raiz do repositório, lado a lado. Mantenha os arquivos existentes correspondentes atualizados; não envie o ZIP como um arquivo único de código.

O código usa os mesmos dados do Supabase já configurado no escritório. `.env`, certificados, catálogo real e documentos fiscais permanecem fora do GitHub. Os modelos `.env.example` e `.env.render.example` têm somente campos de exemplo.

## 2. Criar o serviço no Render

1. Entre na sua conta do [Render](https://dashboard.render.com/).
2. Escolha **New → Blueprint**. Conecte sua conta pessoal do GitHub ao Render e autorize o repositório da Ficha Gestão.
3. Selecione a branch que contém esta versão e o arquivo `render.yaml` da raiz.
4. Revise o serviço `ficha-gestao-rocha` antes de confirmar a criação. O modelo usa **uma instância de 1 CPU e 2 GB**, plano `1c-2g`, região Oregon. O preço de referência consultado em 07/12/2026 é **US$ 25/mês** só da computação; confirme o valor exibido na sua conta. Domínio, impostos, tráfego adicional e Supabase são separados. O template não cria outro banco.
5. Preencha as quatro variáveis solicitadas abaixo. Confira a necessidade do certificado adicional antes do primeiro deploy.
6. Confirme o serviço quando as configurações e o custo estiverem corretos. Aguarde build, pre-deploy e o estado **Live**.

| Variável                    | O que informar                                                     | Local                                       |
| --------------------------- | ------------------------------------------------------------------ | ------------------------------------------- |
| `DATABASE_URL`              | Conexão PostgreSQL do Supabase atual, com usuário e senha corretos | Somente Render                              |
| `SUPABASE_URL`              | URL do projeto Supabase atual                                      | Render; URL pública também vai ao navegador |
| `SUPABASE_ANON_KEY`         | Chave pública `anon` ou `sb_publishable_...` do mesmo projeto      | Render; esta chave pública vai ao navegador |
| `SUPABASE_SERVICE_ROLE_KEY` | Chave administrativa do mesmo projeto, usada pela API              | Somente Render                              |

As demais opções já estão no Blueprint: `NODE_ENV=production`, TLS do banco ativo, `PDF_READER=local`, `TRUST_PROXY_HOPS=1` e tempo de encerramento. Render informa `PORT` e `RENDER_EXTERNAL_URL`. O navegador obtém a configuração pública do servidor; não é necessário preencher variáveis `VITE_*` no Render nem colocar chaves em argumentos de build.

Para a conexão PostgreSQL, use uma rota acessível pelo Render. Se a conexão direta exigir IPv6 indisponível no serviço, obtenha no painel Supabase a **Session pooler** e use a conexão fornecida para o projeto. Preserve o usuário completo e a senha codificada da URL. Não use uma conexão de outro projeto.

### Certificado adicional já usado pelo escritório

Se sua instalação utiliza `supabase-ca.crt`, configure-o em **Environment → Secret Files** do serviço antes de concluir o deploy:

1. Nome do arquivo: `supabase-ca.crt`.
2. Conteúdo: o certificado confiável já usado na instalação.
3. Adicione `NODE_EXTRA_CA_CERTS=/etc/secrets/supabase-ca.crt` em Environment.

O caminho `C:\ficha-gestao\supabase-ca.crt` pertence ao Windows; no Render usa-se o caminho Linux acima. O certificado fica fora do código/imagem. A validação TLS permanece ativa.

### Configuração manual equivalente

Se criar um **Web Service** em vez de Blueprint, use o mesmo repositório, runtime **Docker**, `Dockerfile` na raiz, uma instância de 2 GB, as variáveis acima e estas opções:

| Campo              | Valor                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| Health Check Path  | `/api/ready`                                                                                             |
| Pre-Deploy Command | `node build/scripts/check-deploy.js && node build/scripts/check-pdf.js && node build/scripts/migrate.js` |
| Docker Command     | Deixar o comando do Dockerfile                                                                           |
| Auto-Deploy        | Off inicialmente                                                                                         |

O pre-deploy está disponível nos serviços pagos. Ele valida a configuração, confere as ferramentas de PDF e aplica somente migrations pendentes antes de trocar a aplicação. O comando inicial da imagem volta a conferir configuração/ferramentas e inicia o servidor compilado. Poppler e Tesseract já estão no Dockerfile; os caminhos dos executáveis Windows não devem ser copiados para o Render.

## 3. Acesso restrito à equipe no Supabase

Use o **projeto Supabase existente** para preservar empresas, competências, documentos e acessos.

1. Em **Authentication → Sign In / Providers**, mantenha e-mail/senha e desative **Allow new users to sign up** e sign-ins anônimos para esta instalação interna. Contas adicionais são criadas pelo administrador na Ficha Gestão, pelo fluxo administrativo.
2. Em **Authentication → URL Configuration**, defina **Site URL** como o endereço HTTPS informado pelo Render.
3. Inclua o endereço exato do site nas URLs de redirecionamento permitidas para recuperação de senha. Se mantiver a instalação local, preserve também seu endereço local autorizado.
4. Entre com seu administrador já existente. Em **Equipe e acessos**, cadastre/libere somente as pessoas do escritório e seus níveis de acesso.

O código não tem cadastro público pela tela. Toda API fiscal exige sessão válida e perfil ativo não excluído. Um usuário externo criado diretamente na autenticação recebe perfil inativo, mesmo que tente informar papel de administrador em seus metadados. O banco também verifica o perfil nas leituras diretas. O bucket `fiscal-documents` permanece privado; URLs de visualização são emitidas pela API autenticada.

Configuração do primeiro administrador em um projeto novo: [INSTALACAO.md](INSTALACAO.md). Não é preciso criar outro administrador ao usar o banco atual.

## 4. Primeiro acesso da equipe

1. Abra a URL HTTPS e entre com um acesso liberado.
2. Acesse **Robô de documentos → Conectar pasta geral**.
3. Selecione a pasta geral/do ano disponível em seu computador e autorize leitura/gravação.
4. Escolha mês e uma empresa conhecida para a primeira execução.
5. Localize, inicie o lote e confira o resultado e o PDF na pasta da empresa.

Depois de validar o primeiro uso, selecione as demais empresas. O modo automático mantém a regra atual de preencher complementos ausentes pelo mês anterior ou por zero. DAS retificado prioritário, ICMS opcional no Simples e CPP somente `RESUMO GERAL.pdf` continuam valendo.

Na versão hospedada, as pessoas usam o link; não precisam executar `npm run dev` ou instalar Node, Poppler e Tesseract em cada computador. Rede/VPN e permissões das pastas continuam pertencendo ao ambiente Windows.

## 5. Atualizações, domínio e diagnóstico

O Blueprint começa com deploy automático desligado. Ao atualizar o repositório, revise a versão e use **Manual Deploy → Deploy latest commit**. As migrations 001 a 015 desta versão mantêm seus bytes anteriores. A fila de leituras fica no PostgreSQL e suporta retomada após reinicialização; a aplicação tenta concluir o trabalho em andamento ao encerrar. A parte do navegador depende da aba aberta para enviar documentos e gravar arquivos.

Após o primeiro deploy funcionar, adicione seu `.com` em **Settings → Custom Domains**, configure os registros DNS apresentados pelo Render e confirme a verificação. Atualize também Site URL/URLs permitidas no Supabase para o domínio final. O Render gerencia o certificado HTTPS do domínio.

| Sintoma                           | Verificar                                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------- |
| Configuração pública indisponível | `SUPABASE_URL` e chave pública correta; chave administrativa somente no servidor                    |
| Falha de TLS no banco             | Secret File/`NODE_EXTRA_CA_CERTS`, conexão correta e projeto Supabase disponível                    |
| Serviço não fica pronto           | Logs de pre-deploy e `/api/ready`: configuração e migration 015 precisam estar disponíveis no banco |
| Acesso ainda não liberado         | Perfil ativo e não excluído em Equipe e acessos                                                     |
| Seletor de pastas indisponível    | Chrome/Edge compatível, HTTPS e permissão do navegador                                              |
| Pasta geral não aparece           | Mapeamento E:/rede/VPN no computador da pessoa                                                      |
| Valores salvos; PDF pendente      | Permissão de gravação na pasta e conexão do navegador; use Gerar / salvar PDF novamente             |

## Referências

- [Docker no Render](https://render.com/docs/docker)
- [Blueprints e configuração](https://render.com/docs/blueprint-spec)
- [Variáveis e Secret Files](https://render.com/docs/configure-environment-variables)
- [Domínios e HTTPS](https://render.com/docs/custom-domains)
- [Preços do Render](https://render.com/pricing)
- [Acesso ao Supabase](https://supabase.com/docs/guides/auth/general-configuration)
- [URLs de recuperação de senha](https://supabase.com/docs/guides/auth/redirect-urls)
