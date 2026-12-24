-- ============================================================
--  VOTACIÓN VIRTUAL · Esquema para Supabase
--  Pega TODO este archivo en Supabase > SQL Editor > Run.
--  Es seguro volver a ejecutarlo sobre esta misma versión.
--
--  Si ya habías ejecutado una versión anterior y quieres
--  empezar de cero, ejecuta primero en otra consulta (esto BORRA
--  los datos):
--  drop table if exists public.votes, public.codes, public.candidates,
--    public.positions, public.elections cascade;
-- ============================================================

-- ------------------------------------------------------------------
-- 1. TABLAS
-- ------------------------------------------------------------------
create table if not exists public.elections (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (char_length(btrim(title)) between 1 and 120),
  status      text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  allow_blank boolean not null default false,
  created_at  timestamptz not null default now()
);

create table if not exists public.positions (
  id          uuid primary key default gen_random_uuid(),
  election_id uuid not null references public.elections(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  created_at  timestamptz not null default now(),
  unique (id, election_id) -- permite validar que el voto pertenezca a la elección
);

create table if not exists public.candidates (
  id          uuid primary key default gen_random_uuid(),
  position_id uuid not null references public.positions(id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  photo_path  text,
  created_at  timestamptz not null default now(),
  unique (id, position_id) -- permite validar que el candidato sea del cargo
);

create table if not exists public.codes (
  code        text primary key check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  election_id uuid not null references public.elections(id) on delete cascade,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz,
  used_at     timestamptz
);

-- Para instalaciones anteriores: agrega las columnas sin borrar datos.
alter table public.elections add column if not exists allow_blank boolean not null default false;
alter table public.codes add column if not exists claimed_at timestamptz;

-- El voto es anónimo: esta tabla NO guarda el código del votante.
create table if not exists public.votes (
  id           bigint generated always as identity primary key,
  election_id  uuid not null,
  position_id  uuid not null,
  candidate_id uuid,
  created_at   timestamptz not null default now(),
  foreign key (position_id, election_id)
    references public.positions(id, election_id) on delete cascade,
  foreign key (candidate_id, position_id)
    references public.candidates(id, position_id) on delete cascade
);

create index if not exists positions_election_idx on public.positions(election_id);
create index if not exists candidates_position_idx on public.candidates(position_id);
create index if not exists codes_election_idx on public.codes(election_id);
create index if not exists codes_unused_idx on public.codes(election_id) where used_at is null;
create index if not exists codes_claim_idx on public.codes(election_id, claimed_at) where used_at is null;
create index if not exists votes_election_idx on public.votes(election_id);
create index if not exists votes_position_idx on public.votes(position_id);

-- ------------------------------------------------------------------
-- 2. RLS: nadie entra directo salvo el administrador autenticado
-- ------------------------------------------------------------------
alter table public.elections  enable row level security;
alter table public.positions  enable row level security;
alter table public.candidates enable row level security;
alter table public.codes      enable row level security;
alter table public.votes      enable row level security;

-- Quita cualquier política anterior de estas tablas (cualquiera que
-- fuera su nombre) y crea las actuales.
do $$
declare
  v_pol record;
begin
  for v_pol in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and tablename in ('elections', 'positions', 'candidates', 'codes', 'votes')
  loop
    execute format(
      'drop policy if exists %I on public.%I',
      v_pol.policyname::text,
      v_pol.tablename::text
    );
  end loop;
end;
$$;

create policy "admin_all_elections"
  on public.elections for all to authenticated
  using (true) with check (true);

create policy "admin_all_positions"
  on public.positions for all to authenticated
  using (true) with check (true);

create policy "admin_all_candidates"
  on public.candidates for all to authenticated
  using (true) with check (true);

create policy "admin_all_codes"
  on public.codes for all to authenticated
  using (true) with check (true);

create policy "admin_all_votes"
  on public.votes for all to authenticated
  using (true) with check (true);

-- Defensa en profundidad: el rol anónimo no tiene permisos de tabla.
revoke all on table public.elections, public.positions, public.candidates,
  public.codes, public.votes from public;
revoke all on table public.elections, public.positions, public.candidates,
  public.codes, public.votes from anon;
grant select, insert, update, delete on table public.elections, public.positions,
  public.candidates, public.codes, public.votes to authenticated;

revoke all on all sequences in schema public from public;
revoke all on all sequences in schema public from anon;
grant usage, select on all sequences in schema public to authenticated;
grant usage on schema public to anon, authenticated;

-- ------------------------------------------------------------------
-- 3. FUNCIONES PARA EL VOTANTE (RPC con SECURITY DEFINER)
-- ------------------------------------------------------------------

-- Devuelve la papeleta si el código existe, no se ha usado y la
-- elección está abierta. No revela datos internos.
create or replace function public.get_ballot(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code     public.codes%rowtype;
  v_election public.elections%rowtype;
  v_positions jsonb;
begin
  if p_code is null or btrim(p_code) = '' then
    raise exception 'Escribe tu código de votación';
  end if;

  select * into v_code
  from public.codes
  where code = upper(btrim(p_code));

  if not found then
    raise exception 'Código inválido';
  end if;
  if v_code.used_at is not null then
    raise exception 'Este código ya fue usado';
  end if;

  select * into v_election
  from public.elections
  where id = v_code.election_id;

  if not found then
    raise exception 'Elección no encontrada';
  end if;
  if v_election.status <> 'open' then
    raise exception 'La votación no está abierta';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'candidates', coalesce((
          select jsonb_agg(
            jsonb_build_object('id', c.id, 'name', c.name, 'photo', c.photo_path)
            order by c.created_at, c.id
          )
          from public.candidates c
          where c.position_id = p.id
        ), '[]'::jsonb)
      )
      order by p.created_at, p.id
    ),
    '[]'::jsonb
  )
  into v_positions
  from public.positions p
  where p.election_id = v_election.id;

  if jsonb_array_length(v_positions) = 0 then
    raise exception 'La papeleta todavía no tiene cargos';
  end if;

  return jsonb_build_object(
    'title', v_election.title,
    'allow_blank', v_election.allow_blank,
    'positions', v_positions
  );
end;
$$;

-- Registra el voto en UNA transacción:
--   bloquea el código (FOR UPDATE), valida, inserta los votos
--   y marca el código como usado. Si algo falla, no se guarda nada.
create or replace function public.cast_vote(p_code text, p_choices jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code      public.codes%rowtype;
  v_election  public.elections%rowtype;
  v_pos       record;
  v_choice    text;
  v_candidate uuid;
  v_pos_count int := 0;
begin
  if p_choices is null or jsonb_typeof(p_choices) <> 'object' then
    raise exception 'Selección inválida';
  end if;

  select * into v_code
  from public.codes
  where code = upper(btrim(coalesce(p_code, '')))
  for update;

  if not found then
    raise exception 'Código inválido';
  end if;
  if v_code.used_at is not null then
    raise exception 'Este código ya fue usado';
  end if;

  select * into v_election
  from public.elections
  where id = v_code.election_id;

  if not found then
    raise exception 'Elección no encontrada';
  end if;
  if v_election.status <> 'open' then
    raise exception 'La votación no está abierta';
  end if;

  for v_pos in
    select id
    from public.positions
    where election_id = v_election.id
    order by created_at, id
  loop
    v_pos_count := v_pos_count + 1;

    v_choice := p_choices ->> (v_pos.id::text);

    if v_choice is null or btrim(v_choice) = '' then
      raise exception 'Debes elegir una opción en cada cargo';
    end if;

    if v_choice = 'blank' then
      if not v_election.allow_blank then
        raise exception 'El voto en blanco no está habilitado en esta elección';
      end if;
      insert into public.votes(election_id, position_id, candidate_id)
      values (v_election.id, v_pos.id, null);
    else
      if v_choice !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'Opción inválida';
      end if;

      v_candidate := v_choice::uuid;

      if not exists (
        select 1
        from public.candidates
        where id = v_candidate and position_id = v_pos.id
      ) then
        raise exception 'Opción inválida';
      end if;

      insert into public.votes(election_id, position_id, candidate_id)
      values (v_election.id, v_pos.id, v_candidate);
    end if;
  end loop;

  if v_pos_count = 0 then
    raise exception 'La papeleta todavía no tiene cargos';
  end if;

  update public.codes
  set used_at = now()
  where code = v_code.code;
end;
$$;

-- Entrega UN código disponible para votar desde un QR.
-- Un código reclamado se libera solo si pasan 30 minutos sin usarse.
-- El bloqueo FOR UPDATE SKIP LOCKED evita que dos personas reciban
-- el mismo código al escanear al mismo tiempo.
create or replace function public.claim_code(p_election uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code     text;
  v_election public.elections%rowtype;
begin
  select * into v_election
  from public.elections
  where id = p_election;

  if not found then
    raise exception 'Elección no encontrada';
  end if;
  if v_election.status <> 'open' then
    raise exception 'La votación no está abierta';
  end if;

  select c.code into v_code
  from public.codes c
  where c.election_id = p_election
    and c.used_at is null
    and (c.claimed_at is null or c.claimed_at < now() - interval '30 minutes')
  order by c.created_at, c.code
  limit 1
  for update skip locked;

  if not found then
    raise exception 'No hay códigos disponibles. Avisa al administrador.';
  end if;

  update public.codes
  set claimed_at = now()
  where code = v_code;

  return v_code;
end;
$$;

-- ------------------------------------------------------------------
-- 4. FUNCIONES SOLO PARA EL ADMINISTRADOR
-- ------------------------------------------------------------------

-- Conteo de votos por cargo y candidato. El voto en blanco llega
-- con candidate_id = null.
create or replace function public.results(p_election uuid)
returns table(position_id uuid, candidate_id uuid, n bigint)
language sql
security definer
set search_path = public
stable
as $$
  select v.position_id, v.candidate_id, count(*)::bigint as n
  from public.votes v
  where v.election_id = p_election
  group by v.position_id, v.candidate_id;
$$;

-- Genera N códigos únicos de 6 caracteres (sin O, 0, I ni 1).
-- Se hace en el servidor para garantizar que no se pierdan por
-- colisiones y para no confiar en el navegador.
create or replace function public.admin_generate_codes(p_election uuid, p_n int)
returns setof text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_abc    constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_n      int := greatest(1, least(coalesce(p_n, 0), 2000));
  v_code   text;
  v_hex    text;
  v_i      int;
  v_byte   int;
  v_made   int := 0;
  v_tries  int := 0;
  v_out    text[] := '{}';
begin
  if auth.uid() is null then
    raise exception 'No autorizado';
  end if;

  if not exists (select 1 from public.elections where id = p_election) then
    raise exception 'Elección no encontrada';
  end if;

  while v_made < v_n and v_tries < v_n * 25 loop
    v_tries := v_tries + 1;
    v_hex := replace(gen_random_uuid()::text, '-', '');
    v_code := '';

    for v_i in 1..6 loop
      -- & 31 deja un valor entre 0 y 31 aunque el byte se interprete
      -- como negativo al convertir bit(8) a integer.
      v_byte := (('x' || substr(v_hex, v_i * 2 - 1, 2))::bit(8)::int) & 31;
      v_code := v_code || substr(v_abc, v_byte + 1, 1);
    end loop;

    insert into public.codes(election_id, code)
    values (p_election, v_code)
    on conflict (code) do nothing;

    if found then
      v_made := v_made + 1;
      v_out := array_append(v_out, v_code);
    end if;
  end loop;

  if v_made < v_n then
    raise exception 'No se pudieron generar todos los códigos. Intenta otra vez.';
  end if;

  return query select unnest(v_out);
end;
$$;

-- Permisos de ejecución: mínimo necesario.
revoke all on function public.get_ballot(text) from public;
revoke all on function public.get_ballot(text) from anon;
revoke all on function public.cast_vote(text, jsonb) from public;
revoke all on function public.cast_vote(text, jsonb) from anon;
revoke all on function public.claim_code(uuid) from public;
revoke all on function public.claim_code(uuid) from anon;
revoke all on function public.results(uuid) from public;
revoke all on function public.results(uuid) from anon;
revoke all on function public.admin_generate_codes(uuid, int) from public;
revoke all on function public.admin_generate_codes(uuid, int) from anon;

grant execute on function public.get_ballot(text) to anon, authenticated;
grant execute on function public.cast_vote(text, jsonb) to anon, authenticated;
grant execute on function public.claim_code(uuid) to anon, authenticated;
grant execute on function public.results(uuid) to authenticated;
grant execute on function public.admin_generate_codes(uuid, int) to authenticated;

-- ------------------------------------------------------------------
-- 5. STORAGE: bucket público "fotos"
--    Solo el administrador sube y borra. Lectura pública por URL.
-- ------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'fotos',
  'fotos',
  true,
  3145728, -- 3 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Quita cualquier política anterior del bucket "fotos" (sea cual sea
-- su nombre) para no dejar permisos viejos abiertos.
do $$
declare
  v_pol record;
begin
  for v_pol in
    select policyname
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and (
        coalesce(qual, '') ilike '%''fotos''%'
        or coalesce(with_check, '') ilike '%''fotos''%'
      )
  loop
    execute format('drop policy if exists %I on storage.objects', v_pol.policyname::text);
  end loop;
end;
$$;

create policy "fotos_insert_admin"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos');

create policy "fotos_select_admin"
  on storage.objects for select to authenticated
  using (bucket_id = 'fotos');

create policy "fotos_delete_admin"
  on storage.objects for delete to authenticated
  using (bucket_id = 'fotos');

-- ------------------------------------------------------------------
-- 6. LISTO
-- Después de ejecutar esto:
--   a) Crea el usuario administrador en Authentication > Users.
--   b) Desactiva "Allow new users to sign up" en Authentication.
--   c) Copia la URL y la anon key en assets/config.js.
-- ------------------------------------------------------------------
