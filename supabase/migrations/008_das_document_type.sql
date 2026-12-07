-- Valor de enum deve ser confirmado antes de ser usado por outra migration.
alter type document_type add value if not exists 'das';
