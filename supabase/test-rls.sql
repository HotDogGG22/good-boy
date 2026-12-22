-- Checks the privacy rules with three throwaway users inside one transaction.
-- It always ends by raising an error, so everything it created is rolled back.
-- The error message holds the result: "RLS TEST: N passed, 0 failed".
do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  n int;
  code_a text;
  code_b text;
  cid bigint;
  sid bigint;
  ok boolean;
  passed int := 0;
  failed text[] := '{}';
begin
  insert into auth.users (id, aud, role, email) values
    (a, 'authenticated', 'authenticated', 'rls-a-' || a || '@example.invalid'),
    (b, 'authenticated', 'authenticated', 'rls-b-' || b || '@example.invalid'),
    (c, 'authenticated', 'authenticated', 'rls-c-' || c || '@example.invalid');

  perform set_config('role', 'authenticated', true);

  -- Each user creates a profile; clients can't pick their invite code or mark themselves coached.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.profiles (id, name, invite_code, coached) values (a, 'A', 'HACKED00', true);
  select invite_code, coached into code_a, ok from public.profiles where id = a;
  if code_a <> 'HACKED00' and not ok then passed := passed + 1; else failed := failed || 'client chose invite code or coached flag'; end if;
  update public.profiles set coached = true, invite_code = 'HACKED00' where id = a;
  select invite_code, coached into code_a, ok from public.profiles where id = a;
  if code_a <> 'HACKED00' and not ok then passed := passed + 1; else failed := failed || 'client changed invite code or coached flag'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  insert into public.profiles (id, name) values (b, 'B');
  select invite_code into code_b from public.profiles where id = b;
  begin
    insert into public.profiles (id, name) values (c, 'fake C');
    failed := failed || 'B created a profile for C';
  exception when insufficient_privilege then passed := passed + 1;
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  insert into public.profiles (id, name) values (c, 'C');

  -- Strangers can't see or edit each other.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  select count(*) into n from public.profiles;
  if n = 1 then passed := passed + 1; else failed := failed || format('A sees %s profiles before friending', n); end if;
  update public.profiles set name = 'pwned' where id = b;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed || 'A renamed B'; end if;
  begin
    insert into public.friendships (user_id, friend_id) values (a, c);
    failed := failed || 'A inserted a friendship directly';
  exception when insufficient_privilege then passed := passed + 1;
  end;

  -- Friends by invite code.
  perform public.add_friend(lower(code_b));
  select count(*) into n from public.profiles;
  if n = 2 then passed := passed + 1; else failed := failed || format('A sees %s profiles after friending B', n); end if;
  begin
    perform public.add_friend(code_a);
    failed := failed || 'A friended themself';
  exception when raise_exception then passed := passed + 1;
  end;
  begin
    perform public.add_friend('NOPE0000');
    failed := failed || 'unknown code accepted';
  exception when raise_exception then passed := passed + 1;
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  select count(*) into n from public.profiles;
  if n = 1 then passed := passed + 1; else failed := failed || format('C sees %s profiles', n); end if;

  -- Daily counts: visible to friends only; nobody writes someone else's.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.daily (user_id, day, new_words, cards, goal_met) values (a, current_date, 5, 20, true);
  insert into public.daily (user_id, day, new_words, cards, goal_met) values (a, current_date, 6, 25, true)
    on conflict (user_id, day) do update set new_words = excluded.new_words, cards = excluded.cards;
  select cards into n from public.daily where user_id = a and day = current_date;
  if n = 25 then passed := passed + 1; else failed := failed || 'A could not upsert own daily row'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  select count(*) into n from public.daily where user_id = a;
  if n = 1 then passed := passed + 1; else failed := failed || format('friend B sees %s of A''s daily rows', n); end if;
  begin
    insert into public.daily (user_id, day, cards) values (a, current_date - 1, 999);
    failed := failed || 'B wrote A''s daily row';
  exception when insufficient_privilege then passed := passed + 1;
  end;
  update public.daily set cards = 0 where user_id = a;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed || 'B edited A''s daily row'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  select count(*) into n from public.daily where user_id = a;
  if n = 0 then passed := passed + 1; else failed := failed || 'stranger C sees A''s daily rows'; end if;

  -- Sentences, word requests and progress are private, and clients can't write feedback.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.sentences (user_id, client_id, word_id, term, text) values (a, 's1', 'aloof', 'aloof', 'She was aloof.');
  insert into public.word_requests (user_id, client_id, term) values (a, 'r1', 'serendipity');
  insert into public.progress (user_id, data) values (a, '{"cards":{}}');
  insert into public.progress (user_id, data) values (a, '{"cards":{"x":1}}')
    on conflict (user_id) do update set data = excluded.data;
  begin
    insert into public.sentences (user_id, client_id, word_id, term, text, status, feedback)
      values (a, 's2', 'aloof', 'aloof', 'x', 'checked', 'Perfect!');
    failed := failed || 'A inserted a pre-checked sentence';
  exception when insufficient_privilege then passed := passed + 1;
  end;
  begin
    update public.sentences set feedback = 'Perfect!' where user_id = a;
    failed := failed || 'A wrote feedback';
  exception when insufficient_privilege then passed := passed + 1;
  end;
  begin
    insert into public.personal_words (user_id, word) values (a, '{"id":"x"}');
    failed := failed || 'A wrote a personal word';
  exception when insufficient_privilege then passed := passed + 1;
  end;

  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  select (select count(*) from public.sentences) + (select count(*) from public.word_requests) + (select count(*) from public.progress) into n;
  if n = 0 then passed := passed + 1; else failed := failed || 'friend B sees A''s private rows'; end if;

  -- Challenges: only between friends; members see each other.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  cid := public.create_challenge('Race to 10 new words', 'new_words', 10, 7, array[b]);
  select count(*) into n from public.challenge_members where challenge_id = cid;
  if n = 2 then passed := passed + 1; else failed := failed || format('challenge has %s members', n); end if;

  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  select count(*) into n from public.challenges;
  if n = 1 then passed := passed + 1; else failed := failed || 'B can''t see the challenge'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  select (select count(*) from public.challenges) + (select count(*) from public.challenge_members) into n;
  if n = 0 then passed := passed + 1; else failed := failed || 'stranger C sees the challenge'; end if;
  begin
    perform public.create_challenge('x', 'cards', 10, 7, array[a]);
    failed := failed || 'C challenged a stranger';
  exception when raise_exception then passed := passed + 1;
  end;

  -- Shared words: only to friends; only the receiver can mark them received, nothing else.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  insert into public.shared_words (from_user, to_user, word, note) values (a, b, '{"id":"aloof","term":"aloof"}', 'try this')
    returning id into sid;
  begin
    insert into public.shared_words (from_user, to_user, word) values (a, c, '{"id":"x"}');
    failed := failed || 'A sent a word to a stranger';
  exception when insufficient_privilege then passed := passed + 1;
  end;
  update public.shared_words set received = true where id = sid;
  get diagnostics n = row_count;
  if n = 0 then passed := passed + 1; else failed := failed || 'sender marked the word received'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  update public.shared_words set received = true where id = sid;
  get diagnostics n = row_count;
  if n = 1 then passed := passed + 1; else failed := failed || 'receiver could not mark the word received'; end if;
  begin
    update public.shared_words set word = '{"id":"evil"}' where id = sid;
    failed := failed || 'receiver rewrote the word';
  exception when insufficient_privilege then passed := passed + 1;
  end;

  -- Unfriending keeps challenge mates visible until someone leaves the challenge.
  perform public.remove_friend(a);
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  select count(*) into n from public.friendships;
  if n = 0 then passed := passed + 1; else failed := failed || 'friendship survived removal'; end if;
  select count(*) into n from public.profiles;
  if n = 2 then passed := passed + 1; else failed := failed || 'challenge mate hidden after unfriending'; end if;
  perform public.leave_challenge(cid);
  select count(*) into n from public.profiles;
  if n = 1 then passed := passed + 1; else failed := failed || 'B still visible after leaving the challenge'; end if;

  -- The server (service key, on the owner's PC) saves feedback, adds cards and marks the owner as coached.
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '', true);
  update public.sentences set status = 'checked', feedback = 'Natural ✅', checked_at = now() where user_id = a and status = 'new';
  get diagnostics n = row_count;
  if n = 1 then passed := passed + 1; else failed := failed || 'server could not save feedback'; end if;
  insert into public.personal_words (user_id, word) values (a, '{"id":"serendipity","term":"serendipity"}')
    on conflict (user_id, word_id) do update set word = excluded.word;
  insert into public.personal_words (user_id, word) values (a, '{"id":"serendipity","term":"serendipity!"}')
    on conflict (user_id, word_id) do update set word = excluded.word;
  update public.profiles set coached = true where id = a;
  select coached into ok from public.profiles where id = a;
  if ok then passed := passed + 1; else failed := failed || 'server could not set coached'; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  select count(*) into n from public.sentences where feedback is not null;
  if n = 1 then passed := passed + 1; else failed := failed || 'owner can''t read feedback'; end if;
  select count(*) into n from public.personal_words where word ->> 'term' = 'serendipity!';
  if n = 1 then passed := passed + 1; else failed := failed || 'owner can''t read the updated personal card'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  select count(*) into n from public.personal_words;
  if n = 0 then passed := passed + 1; else failed := failed || 'B sees A''s personal cards'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);

  -- Signed-out visitors get nothing.
  perform set_config('role', 'anon', true);
  begin
    select count(*) into n from public.profiles;
    failed := failed || 'anon read profiles';
  exception when insufficient_privilege then passed := passed + 1;
  end;
  begin
    perform public.add_friend(code_b);
    failed := failed || 'anon called add_friend';
  exception when insufficient_privilege then passed := passed + 1;
  end;

  -- Deleting an account removes everything of theirs.
  perform set_config('role', 'authenticated', true);
  perform public.delete_my_account();
  perform set_config('role', 'none', true);
  select (select count(*) from auth.users where id = a) + (select count(*) from public.profiles where id = a)
    + (select count(*) from public.sentences where user_id = a) + (select count(*) from public.daily where user_id = a) into n;
  if n = 0 then passed := passed + 1; else failed := failed || 'account deletion left data behind'; end if;

  raise exception 'RLS TEST: % passed, % failed%', passed, coalesce(array_length(failed, 1), 0),
    case when array_length(failed, 1) > 0 then ': ' || array_to_string(failed, ' | ') else '' end;
end
$test$;
