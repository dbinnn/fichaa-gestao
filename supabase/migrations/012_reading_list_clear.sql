-- Clearing the reading list is personal; PDF history and processing jobs remain intact.
create table document_job_dismissals (
  user_id uuid not null references profiles(id) on delete cascade,
  document_job_id uuid not null references document_jobs(id) on delete cascade,
  dismissed_at timestamptz not null default now(),
  primary key (user_id, document_job_id)
);
alter table document_job_dismissals enable row level security;
create policy own_reading_dismissals_select on document_job_dismissals
  for select to authenticated using (user_id = auth.uid());
-- Writes go through the authenticated API, which only clears terminal jobs for
-- the current profile. Direct client writes cannot hide active jobs or another
-- user's list.
grant select on document_job_dismissals to authenticated;
