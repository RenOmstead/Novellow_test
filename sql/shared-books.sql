-- =========================================================
-- NOVELLOW
-- BOOKS SHARED BY READERS
--
-- Run after safety.sql (it's safe to run again).
--
-- When a reader adds a book, they can choose to share its public
-- details (title, author, series and number in it, year, pages,
-- genre, a catalogue cover) so other readers can find it in
-- Discover and its series fills in. Never who shared it, and
-- nothing from their own library (status, notes, ratings).
--
-- Safety, all enforced here:
--   * Every shared book needs a real ISBN (10 or 13 digits, with
--     a correct check digit). One entry per ISBN.
--   * Banned words (safety.sql) can't be used.
--   * A reader can share at most 20 books a day.
--   * A new entry stays hidden until the Novellow account
--     approves it, or two different readers share the same ISBN.
--   * Signed-in readers can report a shared book; three reports
--     hide it until the Novellow account looks again.
--   * Covers only from Open Library or Google Books, or uploaded
--     by the Novellow account (its "Books needing covers" list on
--     the About page) into the public shared-covers bucket.
-- =========================================================


-- ---------------------------------------------------------
-- ISBNs
-- ---------------------------------------------------------

-- An ISBN as 13 digits, or null if it isn't a real one: hyphens
-- and spaces are ignored, an ISBN-10 is converted, and the check
-- digit must be right.
create or replace function public.isbn13(p_isbn text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
    digits text := upper(regexp_replace(coalesce(p_isbn, ''), '[^0-9Xx]', '', 'g'));
    total int := 0;
    i int;
    check_digit int;
begin
    if length(digits) = 10 then
        if digits !~ '^[0-9]{9}[0-9X]$' then
            return null;
        end if;
        for i in 1..10 loop
            total := total + (11 - i) * (case when substr(digits, i, 1) = 'X' then 10 else substr(digits, i, 1)::int end);
        end loop;
        if total % 11 <> 0 then
            return null;
        end if;
        digits := '978' || substr(digits, 1, 9);
        total := 0;
        for i in 1..12 loop
            total := total + substr(digits, i, 1)::int * (case when i % 2 = 0 then 3 else 1 end);
        end loop;
        return digits || ((10 - total % 10) % 10)::text;
    end if;

    if length(digits) = 13 and digits ~ '^97[89][0-9]{10}$' then
        for i in 1..12 loop
            total := total + substr(digits, i, 1)::int * (case when i % 2 = 0 then 3 else 1 end);
        end loop;
        check_digit := (10 - total % 10) % 10;
        if check_digit = substr(digits, 13, 1)::int then
            return digits;
        end if;
    end if;

    return null;
end;
$$;

grant execute on function public.isbn13(text) to anon, authenticated;


-- ---------------------------------------------------------
-- THE SHARED BOOKS
-- ---------------------------------------------------------

create table if not exists public.shared_books (
    id uuid primary key default gen_random_uuid(),

    isbn text not null unique
        check (isbn = public.isbn13(isbn)),

    title text not null
        check (char_length(trim(title)) between 1 and 300),

    author text not null
        check (char_length(trim(author)) between 1 and 200),

    series text
        check (series is null or char_length(trim(series)) between 1 and 200),

    series_number numeric(6, 1)
        check (series_number is null or series_number between 0 and 999),

    publication_year integer
        check (publication_year is null or publication_year between 1400 and 2200),

    page_count integer
        check (page_count is null or page_count between 1 and 20000),

    genre text
        check (genre is null or char_length(trim(genre)) between 1 and 60),

    cover_url text
        check (
            cover_url is null
            or cover_url ~ '^https://covers\.openlibrary\.org/'
            or cover_url ~ '^https://books\.google(usercontent)?\.com/'
        ),

    status text not null default 'pending'
        check (status in ('pending', 'public', 'hidden')),

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- A cover the Novellow account uploaded (a path in the
-- shared-covers bucket, under the book's id).
alter table public.shared_books add column if not exists cover_path text;

alter table public.shared_books drop constraint if exists shared_books_cover_path_check;
alter table public.shared_books add constraint shared_books_cover_path_check
    check (cover_path is null or cover_path ~ ('^' || id::text || '/[A-Za-z0-9-]+\.(webp|jpg)$'));

create index if not exists shared_books_series_idx
    on public.shared_books (lower(series))
    where status = 'public';

create index if not exists shared_books_search_idx
    on public.shared_books using gin (to_tsvector('simple', title || ' ' || author || ' ' || coalesce(series, '')))
    where status = 'public';

-- Who shared each book (so the same reader isn't counted twice).
-- Only ever read by the functions below.
create table if not exists public.shared_book_sharers (
    book_id uuid not null references public.shared_books (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (book_id, user_id)
);

create table if not exists public.shared_book_reports (
    book_id uuid not null references public.shared_books (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    reason text check (reason is null or char_length(reason) <= 300),
    created_at timestamptz not null default now(),
    primary key (book_id, user_id)
);

alter table public.shared_books enable row level security;
alter table public.shared_book_sharers enable row level security;
alter table public.shared_book_reports enable row level security;

-- Signed-in readers see the public ones; the Novellow account
-- sees every one. Nobody writes to the tables directly.
drop policy if exists "Shared books: read public" on public.shared_books;
create policy "Shared books: read public"
    on public.shared_books for select
    to authenticated
    using (status = 'public' or (select public.is_novellow_team()));

revoke all on public.shared_books, public.shared_book_sharers, public.shared_book_reports from anon, authenticated;
grant select on public.shared_books to authenticated;


-- ---------------------------------------------------------
-- SHARING A BOOK
-- ---------------------------------------------------------

create or replace function public.share_book(
    p_isbn text,
    p_title text,
    p_author text,
    p_series text default null,
    p_series_number numeric default null,
    p_publication_year integer default null,
    p_page_count integer default null,
    p_genre text default null,
    p_cover_url text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    me uuid := auth.uid();
    clean_isbn text := public.isbn13(p_isbn);
    book public.shared_books;
    sharers int;
begin
    if me is null then
        raise exception 'Sign in to share a book.' using errcode = 'P0001';
    end if;

    if clean_isbn is null then
        raise exception 'That ISBN isn''t valid. Check the number on the back of the book (10 or 13 digits).' using errcode = 'P0001';
    end if;

    if nullif(trim(p_title), '') is null or nullif(trim(p_author), '') is null then
        raise exception 'A shared book needs its title and author.' using errcode = 'P0001';
    end if;

    if public.is_objectionable(p_title) or public.is_objectionable(p_author)
       or public.is_objectionable(p_series) or public.is_objectionable(p_genre) then
        raise exception 'Those words can''t be shared.' using errcode = 'P0001';
    end if;

    if (select count(*) from public.shared_book_sharers s where s.user_id = me and s.created_at > now() - interval '1 day') >= 20 then
        raise exception 'You''ve shared a lot of books today. Try again tomorrow.' using errcode = 'P0001';
    end if;

    if p_cover_url is not null
       and p_cover_url !~ '^https://covers\.openlibrary\.org/'
       and p_cover_url !~ '^https://books\.google(usercontent)?\.com/' then
        p_cover_url := null;
    end if;

    select * into book from public.shared_books where isbn = clean_isbn;

    if not found then
        insert into public.shared_books (isbn, title, author, series, series_number, publication_year, page_count, genre, cover_url)
        values (
            clean_isbn,
            trim(p_title),
            trim(p_author),
            nullif(trim(p_series), ''),
            case when nullif(trim(p_series), '') is null then null else p_series_number end,
            p_publication_year,
            p_page_count,
            nullif(trim(p_genre), ''),
            p_cover_url
        )
        returning * into book;
    else
        -- Already shared: fill in only what's missing (a series
        -- and its number, say), never change what's there.
        update public.shared_books b
            set series = coalesce(b.series, nullif(trim(p_series), '')),
                series_number = coalesce(b.series_number, case when coalesce(b.series, nullif(trim(p_series), '')) is null then null else p_series_number end),
                publication_year = coalesce(b.publication_year, p_publication_year),
                page_count = coalesce(b.page_count, p_page_count),
                genre = coalesce(b.genre, nullif(trim(p_genre), '')),
                cover_url = coalesce(b.cover_url, p_cover_url),
                updated_at = now()
            where b.id = book.id
            returning * into book;
    end if;

    insert into public.shared_book_sharers (book_id, user_id)
    values (book.id, me)
    on conflict do nothing;

    select count(*) into sharers from public.shared_book_sharers where book_id = book.id;

    -- Two different readers vouch for it: it's public.
    if book.status = 'pending' and sharers >= 2 then
        update public.shared_books set status = 'public', updated_at = now() where id = book.id;
        return 'public';
    end if;

    return book.status;
end;
$$;

revoke all on function public.share_book(text, text, text, text, numeric, integer, integer, text, text) from public, anon;
grant execute on function public.share_book(text, text, text, text, numeric, integer, integer, text, text) to authenticated;


-- ---------------------------------------------------------
-- FINDING SHARED BOOKS
-- ---------------------------------------------------------

-- By title, author or series words, or an ISBN.
create or replace function public.search_shared_books(p_term text)
returns setof public.shared_books
language sql
stable
security invoker
set search_path = ''
as $$
    select *
    from public.shared_books b
    where b.status = 'public'
      and (
            b.isbn = public.isbn13(p_term)
            or to_tsvector('simple', b.title || ' ' || b.author || ' ' || coalesce(b.series, ''))
               @@ plainto_tsquery('simple', p_term)
          )
    order by b.series nulls last, b.series_number nulls last, b.title
    limit 40;
$$;

grant execute on function public.search_shared_books(text) to authenticated;


-- A series' shared books, in order (the name however it's typed).
create or replace function public.shared_series(p_series text)
returns setof public.shared_books
language sql
stable
security invoker
set search_path = ''
as $$
    select *
    from public.shared_books b
    where b.status = 'public'
      and lower(regexp_replace(trim(b.series), '^the\s+', '', 'i')) = lower(regexp_replace(trim(p_series), '^the\s+', '', 'i'))
    order by b.series_number nulls last, b.title
    limit 200;
$$;

grant execute on function public.shared_series(text) to authenticated;


-- ---------------------------------------------------------
-- REPORTS AND REVIEW
-- ---------------------------------------------------------

create or replace function public.report_shared_book(p_book uuid, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Sign in to report a book.' using errcode = 'P0001';
    end if;

    insert into public.shared_book_reports (book_id, user_id, reason)
    values (p_book, auth.uid(), left(p_reason, 300))
    on conflict do nothing;

    -- Three readers report it: hidden until it's looked at again.
    if (select count(*) from public.shared_book_reports where book_id = p_book) >= 3 then
        update public.shared_books set status = 'hidden', updated_at = now()
            where id = p_book and status = 'public';
    end if;
end;
$$;

revoke all on function public.report_shared_book(uuid, text) from public, anon;
grant execute on function public.report_shared_book(uuid, text) to authenticated;


-- For the Novellow account: books waiting (new, or hidden by
-- reports), with how many readers shared and reported each.
create or replace function public.shared_books_to_review()
returns table (
    id uuid, isbn text, title text, author text, series text, series_number numeric,
    publication_year integer, status text, sharers bigint, reports bigint, created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
    select b.id, b.isbn, b.title, b.author, b.series, b.series_number, b.publication_year, b.status,
           (select count(*) from public.shared_book_sharers s where s.book_id = b.id),
           (select count(*) from public.shared_book_reports r where r.book_id = b.id),
           b.created_at
    from public.shared_books b
    where public.is_novellow_team()
      and (b.status <> 'public' or exists (select 1 from public.shared_book_reports r where r.book_id = b.id))
    order by b.created_at
    limit 200;
$$;

revoke all on function public.shared_books_to_review() from public, anon;
grant execute on function public.shared_books_to_review() to authenticated;


create or replace function public.set_shared_book_status(p_book uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not public.is_novellow_team() then
        raise exception 'Only the Novellow account can do that.' using errcode = 'P0001';
    end if;

    if p_status not in ('public', 'hidden') then
        raise exception 'Choose public or hidden.' using errcode = 'P0001';
    end if;

    update public.shared_books set status = p_status, updated_at = now() where id = p_book;

    -- Approved again: earlier reports are dealt with.
    if p_status = 'public' then
        delete from public.shared_book_reports where book_id = p_book;
    end if;
end;
$$;

revoke all on function public.set_shared_book_status(uuid, text) from public, anon;
grant execute on function public.set_shared_book_status(uuid, text) to authenticated;


-- ---------------------------------------------------------
-- COVERS FROM THE NOVELLOW ACCOUNT
-- ---------------------------------------------------------

-- Anyone can see these covers; only the Novellow account can
-- add or change them. Files are {shared_book_id}/{file}.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shared-covers', 'shared-covers', true, 5242880, array['image/jpeg', 'image/webp'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Shared covers: team uploads" on storage.objects;
create policy "Shared covers: team uploads"
    on storage.objects for insert
    to authenticated
    with check (bucket_id = 'shared-covers' and (select public.is_novellow_team()));

drop policy if exists "Shared covers: team replaces" on storage.objects;
create policy "Shared covers: team replaces"
    on storage.objects for update
    to authenticated
    using (bucket_id = 'shared-covers' and (select public.is_novellow_team()))
    with check (bucket_id = 'shared-covers' and (select public.is_novellow_team()));

drop policy if exists "Shared covers: team removes" on storage.objects;
create policy "Shared covers: team removes"
    on storage.objects for delete
    to authenticated
    using (bucket_id = 'shared-covers' and (select public.is_novellow_team()));


-- The to-do list: shared books (public or waiting) with no cover.
create or replace function public.shared_books_needing_covers()
returns table (id uuid, isbn text, title text, author text, series text, series_number numeric, status text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
    select b.id, b.isbn, b.title, b.author, b.series, b.series_number, b.status, b.created_at
    from public.shared_books b
    where public.is_novellow_team()
      and b.status <> 'hidden'
      and b.cover_url is null
      and b.cover_path is null
    order by (b.status = 'public') desc, b.created_at
    limit 200;
$$;

revoke all on function public.shared_books_needing_covers() from public, anon;
grant execute on function public.shared_books_needing_covers() to authenticated;


-- Save (or clear, with null) the cover the Novellow account uploaded.
create or replace function public.set_shared_book_cover(p_book uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not public.is_novellow_team() then
        raise exception 'Only the Novellow account can do that.' using errcode = 'P0001';
    end if;

    update public.shared_books set cover_path = p_path, updated_at = now() where id = p_book;
end;
$$;

revoke all on function public.set_shared_book_cover(uuid, text) from public, anon;
grant execute on function public.set_shared_book_cover(uuid, text) to authenticated;
