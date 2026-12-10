import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

// Load the exact upstream migration without switching branches or merging files.
const root = fileURLToPath(new URL('../../', import.meta.url));
const ref = process.env.DB_SCHEMA_REF || 'working-tree';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const sha = ref === 'working-tree' ? null : git('rev-parse', '--verify', `${ref}^{commit}`);
const migrations = (sha ? git('ls-tree', '-r', '--name-only', sha, 'database/supabase/migrations').split('\n') : readdirSync(root + '/database/supabase/migrations').map(name => 'database/supabase/migrations/' + name)).filter(path => path.endsWith('.sql')).sort();
assert.ok(migrations.length, 'No migration files found');
const db = await PGlite.create();
const results = [];
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const hash = 'a'.repeat(64);
const text = 'Learning new words makes reading enjoyable.';

async function check(name, action) {
  try { await action(); results.push({ name, status: 'pass' }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, status: 'fail', error: error.message }); console.error(`FAIL ${name}: ${error.message}`); }
}
async function denied(sql, params, code) {
  await assert.rejects(() => db.query(sql, params), error => error.code === code);
}
async function asUser(user, action) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  await db.exec('set role authenticated');
  try { await action(); } finally { await db.exec('reset role'); }
}

try {
  // Only Supabase's external auth dependencies are reproduced here.
  // This does not test JWT verification, GoTrue, PostgREST, or deployed grants.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to authenticated;
    grant execute on function auth.uid() to authenticated;
  `);
  await check('selected migrations apply', async () => {
    for (const path of migrations) await db.exec(sha ? git('show', `${sha}:${path}`) : readFileSync(root + path, 'utf8'));
  });
  const version = (await db.query('select version()')).rows[0].version;
  console.log(version);
  await check('all seven public tables enable RLS', async () => {
    const rows = (await db.query("select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'")).rows;
    assert.equal(rows.length, 7);
    assert.ok(rows.every(row => row.relrowsecurity));
  });
  await db.query('insert into auth.users (id) values ($1), ($2)', [A, B]);
  await check('signup trigger creates profiles with Korean meaning default', async () => {
    const rows = (await db.query('select * from profiles order by id')).rows;
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.meaning_language === 'ko'));
  });
  const page = (await db.query(`insert into source_pages
    (user_id, language, image_hash, ocr_text, confirmed_text, content_hash)
    values ($1, 'en', $2, $3, $3, $2) returning id`, [A, hash, text])).rows[0].id;
  const entries = [{ lemma: 'learn', reading: null, surface_form: 'Learning', context_meaning: '학습', example_sentence: text }];
  const generation = (await db.query(`insert into llm_generations
    (content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version, entries)
    values ($1, 'en', 'ko', 'beginner', 10, 'test-model', 'test-v1', $2) returning id`, [hash, JSON.stringify(entries)])).rows[0].id;
  const list = (await db.query(`insert into vocab_lists (user_id,page_id,generation_id,title)
    values ($1,$2,$3,'Test vocabulary') returning id`, [A, page, generation])).rows[0].id;
  const word = (await db.query("insert into words (language,lemma) values ('en','learn') returning id")).rows[0].id;
  await db.query(`insert into vocab_entries
    (list_id,word_id,surface_form,context_meaning,example_sentence,position,in_source)
    values ($1,$2,'Learning','학습',$3,1,true)`, [list, word, text]);
  await db.query('insert into user_words (user_id,word_id) values ($1,$2)', [A, word]);

  await check('owner reads own page, list and entries', () => asUser(A, async () => {
    for (const table of ['source_pages', 'vocab_lists', 'vocab_entries']) {
      assert.equal((await db.query(`select * from ${table}`)).rows.length, 1);
    }
    assert.equal((await db.query('select * from profiles')).rows.length, 1);
  }));
  await check('another user cannot read private data', () => asUser(B, async () => {
    for (const table of ['source_pages', 'vocab_lists', 'vocab_entries', 'user_words']) {
      assert.equal((await db.query(`select * from ${table}`)).rows.length, 0);
    }
  }));
  await check('another user cannot delete owner data', () => asUser(B, async () => {
    assert.equal((await db.query('delete from source_pages where id=$1 returning id', [page])).rows.length, 0);
  }));
  await check('dictionary is readable by authenticated users', () => asUser(B, async () => {
    assert.equal((await db.query('select * from words')).rows.length, 1);
  }));
  await check('shared generation cache is not readable by authenticated users', () => asUser(A, () => denied('select * from llm_generations', [], '42501')));
  await check('direct application inserts are denied', () => asUser(A, () => denied(
    "insert into words (language,lemma) values ('en','test')", [], '42501')));
  await check('anonymous unauthenticated role cannot read profiles', async () => {
    await db.exec('set role anon');
    try { await denied('select * from profiles', [], '42501'); }
    finally { await db.exec('reset role'); }
  });
  await check('owner can update only allowed profile settings', () => asUser(A, async () => {
    await db.query("update profiles set default_level='advanced', meaning_language='ja' where id=$1", [A]);
    await denied('update profiles set created_at=now() where id=$1', [A], '42501');
  }));
  await check('word history counters cannot be modified by client', () => asUser(A, async () => {
    await db.query("update user_words set status='known' where user_id=$1", [A]);
    await denied('update user_words set seen_count=99 where user_id=$1', [A], '42501');
  }));
  await check('Korean API level cannot be inserted without translation', async () => {
    await denied('update profiles set default_level=$1 where id=$2', ['초급', A], '23514');
  });
  await check('DB accepts 50 words, unlike current API maximum 20', async () => {
    await db.query('update profiles set default_word_count=50 where id=$1', [A]);
    await denied('update profiles set default_word_count=51 where id=$1', [A], '23514');
  });
  await check('ownership foreign key blocks cross-user list creation', async () => {
    const otherPage = (await db.query(`insert into source_pages
      (user_id,language,ocr_text,confirmed_text,content_hash)
      values ($1,'en',$2,$2,$3) returning id`, [A, text, 'b'.repeat(64)])).rows[0].id;
    // Use a new page so the unique key cannot mask the ownership FK check.
    await denied("insert into vocab_lists (user_id,page_id,generation_id,title) values ($1,$2,$3,'invalid')",
      [B, otherPage, generation], '23503');
  });
  await check('same user cannot duplicate normalized content hash', () => denied(
    `insert into source_pages (user_id,language,ocr_text,confirmed_text,content_hash)
     values ($1,'en',$2,$2,$3)`, [A, text, hash], '23505'));
  await check('different users may store the same content', async () => {
    await db.query(`insert into source_pages (user_id,language,ocr_text,confirmed_text,content_hash)
     values ($1,'en',$2,$2,$3)`, [B, text, hash]);
  });
  await check('dictionary en/ko NULL reading is unique', () => denied(
    "insert into words (language,lemma) values ('en','learn')", [], '23505'));
  await check('Japanese reading is rejected for English words', () => denied(
    "insert into words (language,lemma,reading) values ('en','test','てすと')", [], '23514'));
  await check('duplicate list and entry position are rejected', async () => {
    await denied("insert into vocab_lists (user_id,page_id,generation_id,title) values ($1,$2,$3,'duplicate')", [A,page,generation], '23505');
    await denied(`insert into vocab_entries (list_id,word_id,surface_form,context_meaning,example_sentence,position,in_source)
      values ($1,$2,'Learning','학습',$3,1,true)`, [list,word,text], '23505');
  });
  await check('cache key separates requested count and model versions', async () => {
    for (const [count,model,prompt,meaning] of [[9,'test-model','test-v1','ko'],[10,'another-model','test-v1','ko'],[10,'test-model','test-v2','ko'],[10,'test-model','test-v1','en']]) {
      await db.query(`insert into llm_generations
        (content_hash,language,meaning_language,level,requested_count,llm_model,prompt_version,entries)
        values ($1,'en',$2,'beginner',$3,$4,$5,'[]')`, [hash,meaning,count,model,prompt]);
    }
    await denied(`insert into llm_generations
      (content_hash,language,meaning_language,level,requested_count,llm_model,prompt_version,entries)
      values ($1,'en','ko','beginner',10,'test-model','test-v1','[]')`, [hash], '23505');
  });
  await check('transaction rollback leaves no partial list', async () => {
    await assert.rejects(() => db.transaction(async tx => {
      await tx.query("update vocab_lists set title='should roll back' where id=$1", [list]);
      await tx.query('update vocab_entries set position=0 where list_id=$1', [list]);
    }), error => error.code === '23514');
    assert.equal((await db.query('select title from vocab_lists where id=$1', [list])).rows[0].title, 'Test vocabulary');
  });
  await check('owner delete cascades to private list entries but keeps shared cache', async () => {
    await asUser(A, () => db.query('delete from source_pages where id=$1', [page]));
    assert.equal((await db.query('select * from vocab_entries where list_id=$1', [list])).rows.length, 0);
    assert.equal((await db.query('select * from llm_generations where id=$1', [generation])).rows.length, 1);
  });

  const rpcNames = ['find_page_by_image','upsert_source_page','get_cached_generation','create_vocab_list','save_vocab_list'];
  const available = (await db.query("select proname from pg_proc where pronamespace='public'::regnamespace")).rows.map(row => row.proname);
  const missingRPCs = rpcNames.filter(name => !available.includes(name));
  const report = { ref, sha, migrations, engine: version, results, missingRPCs,
    scope: 'PostgreSQL WASM schema/constraints/RLS only. Auth roles and auth.uid are test fixtures. No hosted Supabase, HTTP API, or application save flow tested.' };
  writeFileSync(new URL('./report.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${results.filter(r => r.status === 'pass').length}/${results.length} schema checks passed`);
  console.log(`Missing RPCs: ${missingRPCs.join(', ')}`);
  if (results.some(r => r.status === 'fail')) process.exitCode = 1;
} finally {
  await db.close();
}
