# Banco de dados

PostgreSQL do Supabase, com autenticação pelo Supabase Auth e PDFs em bucket privado. Esta distribuição contém somente estrutura SQL e exemplos fictícios; não inclui cópia do banco, usuários ou dados operacionais.

## Principais tabelas

| Tabela                         | Finalidade                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `profiles`                     | Identidade do Auth, nome, papel, situação e ciclo de acesso                                          |
| `companies`                    | Cadastro de empresas, regime padrão, responsáveis e lixeira                                          |
| `competencies`                 | Empresa/ano/mês, regime da competência e situação de fechamento                                      |
| `competency_documents`         | Tipos de documento, versão atual, estado e conferência                                               |
| `competency_document_versions` | Metadados do PDF, extração, origem e versão do leitor                                                |
| `competency_field_values`      | Valores extraídos/confirmados, sugestões, notas e origem                                             |
| `competency_cfop_values`       | Composição por CFOP de uma leitura                                                                   |
| `fiscal_cfop_rules`            | Regras de seleção de CFOPs                                                                           |
| `document_jobs`                | Fila de leitura, reservas e retomada de tarefas                                                      |
| `storage_cleanup_jobs`         | Remoção persistente dos PDFs após esvaziar a lixeira                                                 |
| `audit_logs`                   | Histórico imutável de operações                                                                      |
| `schema_migrations`            | Controle de aplicação e checksum de migrations                                                       |
| `document_job_dismissals`      | Leituras encerradas retiradas da lista de cada usuário; os jobs e o histórico permanecem preservados |

## Controle de acesso e consistência

A API valida a sessão e o perfil ativo. Escritas passam por transações, bloqueio e controle de versão. Competências fechadas exigem reabertura autorizada antes de editar. Uma versão de PDF não pode ser associada a documento de outra competência.

As políticas RLS restringem o acesso direto. Credenciais administrativas são usadas pelo servidor, nunca nas variáveis públicas do navegador. A aplicação não guarda senhas dos usuários em tabelas próprias.

## Regimes e documentos

Real/Presumido mantêm seus documentos e campos. No Simples, o DAS preenche mercadorias, serviços e imposto; o ICMS preenche Compras. A dispensa do relatório ICMS fica registrada no próprio documento da competência. Sem esse PDF, Compras usa o valor salvo anterior ou zero no modo automático.

Identificação, período, evidência e página de origem acompanham as leituras. Valores ajustados/conferidos manualmente são preservados. Complementos automáticos podem ser substituídos por uma leitura atual válida, com histórico.

## Lixeira

A exclusão comum marca o cadastro/competência como excluído e permite restauração. Esvaziar a lixeira exige administrador e confirmação da lista atual. O banco bloqueia exclusão física de registros ativos e mantém a auditoria imutável.

Depois da remoção física, os UUIDs históricos continuam nos logs, sem depender da existência do cadastro removido. PDFs pendentes de remoção ficam na fila persistente para nova tentativa.

## Migrations

Execute `npm run db:migrate`. As migrations 001 a 014 são preservadas. A migration 015 adiciona `automatic_fill` aos campos, com origem `zero` ou `previous_month`; não altera valores existentes. A migration 014 adiciona método de validação à competência, método de conferência ao documento, método de confirmação ao campo e metadados/recibo do PDF em `automation_pdf`. A assinatura vincula o arquivo aos dados e à versão; o binário não é duplicado no banco. Somente os metadados do PDF podem ser atualizados em uma competência fechada, mantendo as demais proteções e a auditoria. Não há atualização dos valores anteriores pela migration. A migration 013 adiciona `carry_forward` (JSON) aos valores, para registrar a competência de origem, mês/ano, campo, confirmação da origem e usuário da cópia. A coluna não confirma o mês atual nem altera lançamentos anteriores. A migration 012 cria a lista pessoal de leituras limpas, com chave por usuário/job e RLS para leitura apenas dos próprios registros. As gravações passam pela API autenticada e aceitam somente jobs encerrados. Nenhum documento ou valor financeiro é removido pela limpeza. Não altere SQLs já aplicados: o runner verifica seus checksums.

O catálogo `empresas-exemplo.json` é material fictício de demonstração; não popula o banco automaticamente.

## Validação automática

A rota de salvamento exige supervisor/administrador, bloqueia a competência e compara sua versão. Valida documentos vigentes, identidade, competência, valores principais e sugestões. Antes de validar, planeja os complementos autorizados usando o valor atual, o mês anterior imediato da mesma empresa/regime ou zero. A consulta aceita valores salvos sem exigir confirmação formal e bloqueia os registros de origem até concluir a transação. Campos com sugestões não são escolhidos como origem. Nada é escrito pelo planejamento; os complementos só são persistidos junto ao salvamento aprovado. Os zeros/copias têm fonte própria e não são gravados como valores extraídos do PDF. A confirmação e a geração do PDF acontecem na mesma transação. Falha de geração desfaz essa confirmação.

A gravação no compartilhamento é feita pelo navegador autorizado. Após fechar o arquivo, o cliente relê o conteúdo e compara SHA-256; a API aceita o recibo somente para a geração e assinatura atuais. Falha de rede após confirmar valores mantém a competência salva e o PDF pendente. Repetir a geração não reprocessa documentos. O sistema confirma o estado no momento da gravação; exclusão ou modificação posterior do arquivo fora do sistema não é monitorada continuamente.
