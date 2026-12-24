-- ============================================================
-- Migración: voto en blanco opcional por elección
-- Pega TODO este archivo en Supabase > SQL Editor > Run.
-- Es seguro ejecutarlo varias veces. No borra ni modifica
-- votos, códigos, cargos, candidatos ni elecciones existentes.
-- ============================================================

alter table public.elections
  add column if not exists allow_blank boolean not null default false;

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

revoke all on function public.get_ballot(text) from public;
revoke all on function public.get_ballot(text) from anon;
revoke all on function public.cast_vote(text, jsonb) from public;
revoke all on function public.cast_vote(text, jsonb) from anon;

grant execute on function public.get_ballot(text) to anon, authenticated;
grant execute on function public.cast_vote(text, jsonb) to anon, authenticated;
