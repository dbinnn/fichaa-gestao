# Atualização 0.15.0 — hospedagem e acesso interno

Esta versão prepara a Ficha Gestão para o Render, usando o Supabase atual e as pastas autorizadas individualmente no navegador. O [passo a passo de hospedagem](HOSPEDAGEM_RENDER.md) cobre repositório, serviço, variáveis, certificado, usuários e domínio.

## Incluído

- `Dockerfile` com Node 24, Poppler, Tesseract, fontes e versão compilada. O processo usa usuário sem privilégios de root.
- `render.yaml` para uma instância de 2 GB, sem criar outro banco. O custo do plano é apresentado para revisão no Render antes de criar o serviço.
- Configuração pública de login carregada do servidor em `/api/public-config`. Somente URL/chave pública são retornadas. Chaves administrativas são rejeitadas nessa configuração e ficam no servidor.
- Verificação de configuração, ferramentas de PDF e migrations antes da publicação. `/api/ready` verifica se o banco está pronto para esta versão.
- Tratamento do proxy e limite de requisições por usuário autenticado, para uso simultâneo por pessoas na mesma internet.
- Encerramento que aguarda tarefas em andamento e preserva a fila durável para retomada.
- Botão **Conectar pasta geral**, com explicação sobre a seleção no computador da pessoa.

## Contas e pastas

A instalação usa somente contas cadastradas/liberadas pelo administrador do escritório. O usuário do sistema é independente da conta pessoal que mantém GitHub/Render. Cada pessoa concede sua própria autorização para a pasta do Windows; essa autorização não é compartilhada com outros computadores ou salva como credencial da rede no banco.

As funcionalidades da 0.14.1 continuam: leitura em lote, prioridade do DAS retificado, CPP somente RESUMO GERAL, ICMS opcional no Simples, complementos pelo mês anterior/zero, salvamento dos valores e PDF na pasta fiscal do mês. Correções manuais permanecem disponíveis.

## Atualizar a instalação Windows existente

Copie os arquivos da versão preservando seu `.env`, certificado e dados locais. Execute os comandos habituais:

```bat
cd /d C:\ficha-gestao
set "NODE_EXTRA_CA_CERTS=C:\ficha-gestao\supabase-ca.crt"
npm ci
npm run db:migrate
npm run dev
```

Use a configuração do certificado já adotada na instalação. As migrations 001 a 015 permanecem inalteradas; não há migration nova nesta versão. Atualize o navegador com `Ctrl+F5`.

O servidor usa `SUPABASE_ANON_KEY` para fornecer a configuração pública. As variáveis antigas `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` continuam aceitas pelo servidor como compatibilidade para o `.env` local, desde que contenham URL/chave pública válidas. O navegador novo sempre consulta o servidor antes de habilitar o login.

## Validação

A suíte pública inclui autorização da equipe, perfil externo/inativo/excluído, RLS, proteção da chave administrativa, configuração em produção, TLS, limite por usuário e encerramento da fila. A compilação e os comandos compilados de inicialização são verificáveis sem credenciais reais. Testes locais não substituem a construção da imagem e a primeira execução no Render com o projeto Supabase correto e a pasta da rede do escritório.
