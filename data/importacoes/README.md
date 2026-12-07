# Catálogos de importação

`empresas-exemplo.json` contém apenas registros fictícios. Não representa clientes nem deve ser importado em produção.

O catálogo possui `title` e uma lista `records`. Cada registro contém código, razão social, CNPJ, regime e origem da planilha. Os CNPJs de exemplo possuem dígitos verificadores para exercitar a validação; não afirmam a existência de empresas com esses nomes.

Importe empresas reais pela interface autenticada. Um catálogo privado preparado pode ser indicado por `COMPANY_IMPORT_SEED_PATH` no `.env`, com caminho para um JSON no mesmo formato mantido fora do repositório.

O `.gitignore` permite versionar nesta pasta somente o catálogo fictício e esta documentação.
