# Instalação e atualização local

## Hospedar no Render

Siga [HOSPEDAGEM_RENDER.md](HOSPEDAGEM_RENDER.md) para publicar com o banco atual e uso restrito à equipe. Cada pessoa seleciona a pasta geral no navegador; ferramentas de PDF e Node ficam no servidor hospedado. A configuração abaixo continua disponível para a instalação Windows local.

## Ambiente

- Node.js 24.12 ou superior.
- Projeto Supabase com PostgreSQL, Auth e Storage.
- Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`) e Tesseract para leitura local.

## Configuração

1. Copie `.env.example` para `.env` e preencha seus dados.
2. Execute `npm ci`.
3. Execute `npm run db:migrate` e `npm run pdf:check`.
4. Inicie com `npm run dev` e abra `http://localhost:5173`.

`DATABASE_URL` deve apontar para o banco correto. `SUPABASE_SERVICE_ROLE_KEY` é uma credencial administrativa do servidor. As variáveis `VITE_*` ficam acessíveis no navegador e só podem conter a URL pública e a chave apropriada de cliente.

Se os executáveis não estiverem no PATH, informe os caminhos no `.env`. Se o ambiente exigir uma CA adicional, configure `NODE_EXTRA_CA_CERTS` com um certificado local confiável, sem desativar a validação TLS.

## Primeiro administrador em uma instalação nova

Crie o usuário em **Authentication → Users** no seu projeto Supabase. Como proprietário do banco, promova esse usuário inicial pelo SQL Editor, substituindo o e-mail de exemplo:

```sql
INSERT INTO public.profiles (id, email, full_name, role, is_active)
SELECT id, email, 'Administrador', 'administrador', true
FROM auth.users
WHERE lower(email) = lower('seu-email@example.com')
ON CONFLICT (id) DO UPDATE
SET role = 'administrador', is_active = true
WHERE profiles.deleted_at IS NULL;
```

O e-mail do exemplo não é uma conta cadastrada. Confira o usuário correto antes de executar. Depois gerencie os demais usuários em **Equipe e acessos**.

## Atualizar uma instalação existente

Preserve suas configurações, certificados locais e rotinas de backup. Não troque o `.env` real pelo modelo e não importe os exemplos no banco de produção.

```bat
npm ci
npm run db:migrate
npm run dev
```

O runner aplica migrations pendentes e verifica o checksum das anteriores. Esta distribuição preserva os bytes das migrations 001 a 014; não edite esses arquivos para atualizar bancos existentes. Após reiniciar, atualize o navegador com `Ctrl+F5`.

Na 0.15.0: Docker/Blueprint para Render, configuração pública em tempo de execução, limite por usuário e encerramento coordenado. Não há migration nova. Veja [o guia 0.15.0](ATUALIZACAO_0_15_0.md).

Na 0.14.1: campos complementares ausentes recebem o valor do mês anterior ou 0,00, sem bloquear o salvamento. Aplique a migration 015. Veja [o guia 0.14.1](ATUALIZACAO_0_14_1.md).

Na 0.14.0: modo automático de validação, confirmação dos valores e gravação da ficha mensal na pasta da empresa. Aplique a migration 014 e autorize leitura/gravação no seletor de pastas. Veja [o guia 0.14.0](ATUALIZACAO_0_14_0.md).

Na 0.13.1: correção da leitura de cabeçalhos/OCR do DAS, resultado explícito de extração, releitura dos anexos incompletos e ICMS opcional ao anexar o DAS manualmente. Veja [a atualização 0.13.1](ATUALIZACAO_0_13_1.md).

Na 0.13.0: fluxo automático de Conferência e Ficha Gestão, origem da cópia do mês anterior (migration 013), DAS retificado prioritário e dispensa do ICMS ausente na pasta do Simples. Veja [o guia 0.13.0](ATUALIZACAO_0_13_0.md).

Na 0.12.0: Despesas manuais no Simples, PDF compacto de Lucro Real/Presumido e limpeza pessoal da lista de leituras. Execute as migrations para aplicar a tabela de limpeza (012). O [robô de documentos](ROBO_DOCUMENTOS.md) e a seleção exclusiva de `RESUMO GERAL.pdf` para CPP continuam disponíveis. A estrutura do banco está em [BANCO.md](BANCO.md); o passo a passo desta atualização está em [ATUALIZACAO_0_12_0.md](ATUALIZACAO_0_12_0.md).
