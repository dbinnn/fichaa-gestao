-- Current-version status lookups used by large document import batches.
create index if not exists document_jobs_version_latest
  on public.document_jobs(document_version_id, created_at desc);
