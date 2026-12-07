# Atualizar o repositório existente

Repositório informado: **https://github.com/dbinnn/ficha-gestao**.

Use o conteúdo da pasta `ficha-gestao` do ZIP público. Faça a publicação em uma cópia separada da pasta em que o escritório executa o sistema.

## GitHub Desktop — recomendado

1. Abra [GitHub Desktop](https://desktop.github.com/) com a conta que tem acesso ao repositório.
2. Em **File → Clone repository → URL**, informe `https://github.com/dbinnn/ficha-gestao` e escolha uma pasta nova. Se usar um clone existente sem alterações locais, atualize-o antes por **Fetch origin / Pull origin**.
3. Em **Repository → Show in Explorer**, abra a pasta do clone. Localize o `package.json`: se o aplicativo estiver numa subpasta, atualize essa mesma subpasta.
4. Copie os **arquivos e subpastas de dentro de `ficha-gestao`** do ZIP, incluindo `.gitignore` e `.env.example`. Aceite substituir os arquivos. Evite criar outra pasta `ficha-gestao` dentro da pasta do aplicativo. Preserve `.git`, licenças e automações que não fazem parte do pacote.
5. **Na cópia clonada**, retire os arquivos antigos listados em [ARQUIVOS_REMOVIDOS_PUBLICACAO.md](ARQUIVOS_REMOVIDOS_PUBLICACAO.md): `.env`, certificados, catálogo operacional, dependências/builds e instruções internas. Copiar arquivos por cima não elimina esses itens. Ative a exibição de arquivos ocultos para conferir nomes iniciados por ponto. Preserve os arquivos necessários ao funcionamento na pasta de produção, fora desse clone.
6. Revise **Changes**. Inclua as exclusões do material antigo e os arquivos novos/alterados. Confirme que credenciais e dados reais não estão sendo adicionados.
7. Em **Summary**, use `feat: despesas manuais, limpeza de leituras e PDF compacto na v0.12.0`. Faça **Commit to ...** na branch escolhida e **Push origin**. Se houver proteção na branch, use uma nova branch e a revisão/PR exigida pelo repositório.
8. Abra o site e confira os arquivos da versão publicada. `.env.example` e o catálogo fictício podem estar presentes; o catálogo real e credenciais não devem estar na árvore atual.

## Pelo site do GitHub

1. Abra o repositório e a branch de atualização.
2. Remova arquivos privados antigos por **Delete file** ou **Delete directory**, no menu `...`, seguindo a lista de remoções.
3. Use **Add file → Upload files** e arraste o conteúdo interno de `ficha-gestao`, respeitando a estrutura atual.
4. O limite é 100 arquivos por envio. Se precisar, envie em dois lotes: raiz, `src`, `server`, `shared`, `public`; depois `assets`, `tests`, `supabase`, `data`, `docs`. Inclua `.gitignore` e `.env.example`.
5. Revise e confirme o commit. Se utilizou uma branch nova, conclua a revisão/PR para atualizar a principal.

## Histórico anterior

Excluir arquivos no novo commit não apaga versões anteriores. Se senhas ou chaves já foram publicadas, revogue/rotacione essas credenciais e atualize os ambientes afetados. A limpeza de histórico exige coordenação com colaboradores; cópias e forks alheios não são eliminados com um novo envio. Não use envio forçado para uma atualização comum.

## Referências oficiais

- [Clonar no Desktop](https://docs.github.com/en/desktop/adding-and-cloning-repositories/cloning-and-forking-repositories-from-github-desktop)
- [Sincronizar a branch](https://docs.github.com/en/desktop/working-with-your-remote-repository-on-github-or-github-enterprise/syncing-your-branch-in-github-desktop)
- [Revisar, fazer commit e enviar](https://docs.github.com/en/desktop/making-changes-in-a-branch/committing-and-reviewing-changes-to-your-project-in-github-desktop)
- [Upload pelo site](https://docs.github.com/en/repositories/working-with-files/managing-files/adding-a-file-to-a-repository)
- [Excluir arquivos](https://docs.github.com/en/repositories/working-with-files/managing-files/deleting-files-in-a-repository)
- [Tratar dados sensíveis no histórico](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)
