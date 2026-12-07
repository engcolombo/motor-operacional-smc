-- Execute uma vez no SQL Editor do Supabase (mesmo projeto do Diário Pro+).
-- Cria a tabela isolada para telemetria ao vivo e controles de emergência do robô POI V8 NL + Modelo #1 (Magic 26002803).

create table if not exists public.robot_live_status_v8_m1 (
    user_id uuid primary key references auth.users (id) on delete cascade,
    telemetry jsonb not null default '{}'::jsonb,
    telemetry_updated_at timestamptz,
    control jsonb not null default '{"paused": false, "flatten_seq": 0, "reason": "", "updated_at": null}'::jsonb,
    control_updated_at timestamptz,
    control_ack jsonb not null default '{"paused": false, "last_flatten_seq": 0, "ack_at": null, "note": ""}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.robot_live_status_v8_m1 enable row level security;
alter table public.robot_live_status_v8_m1 force row level security;

revoke all on public.robot_live_status_v8_m1 from anon;
grant select, insert, update, delete on public.robot_live_status_v8_m1 to authenticated;

drop policy if exists robot_live_v8_m1_select_own on public.robot_live_status_v8_m1;
create policy robot_live_v8_m1_select_own
    on public.robot_live_status_v8_m1
    for select
    to authenticated
    using ((select auth.uid()) = user_id);

drop policy if exists robot_live_v8_m1_insert_own on public.robot_live_status_v8_m1;
create policy robot_live_v8_m1_insert_own
    on public.robot_live_status_v8_m1
    for insert
    to authenticated
    with check ((select auth.uid()) = user_id);

drop policy if exists robot_live_v8_m1_update_own on public.robot_live_status_v8_m1;
create policy robot_live_v8_m1_update_own
    on public.robot_live_status_v8_m1
    for update
    to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

drop policy if exists robot_live_v8_m1_delete_own on public.robot_live_status_v8_m1;
create policy robot_live_v8_m1_delete_own
    on public.robot_live_status_v8_m1
    for delete
    to authenticated
    using ((select auth.uid()) = user_id);
