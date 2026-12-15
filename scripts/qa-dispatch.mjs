import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { menuCategories } from "../src/data/menu.ts";

const migration = await readFile(new URL("../supabase/migrations/20261214090000_dispatch_schema.sql", import.meta.url), "utf8");
const categoryArray = migration.match(/categories <@ array\[([\s\S]*?)\]::text\[\]/)?.[1];
assert.ok(categoryArray, "category constraint not found");
assert.deepEqual(
  [...categoryArray.matchAll(/'([^']+)'/g)].map((match) => match[1]).sort(),
  menuCategories.map(({ slug }) => slug).sort(),
  "dispatch SQL and the bookable menu must use the same category slugs",
);

const lab = "handymennetwork_dispatch_test";
if (process.env.PGDATABASE !== lab) {
  throw new Error(`Set PGDATABASE=${lab} to run against the disposable fixture database.`);
}

function session(name) {
  const child = spawn("psql", ["-XqAt", "-v", "ON_ERROR_STOP=1"], {
    env: { ...process.env, PGAPPNAME: name },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const stdout = createInterface({ input: child.stdout });
  return {
    run(sql) {
      return new Promise((resolve, reject) => {
        const output = [];
        const marker = "__dispatch_command_done__";
        const onLine = (line) => line === marker ? finish() : output.push(line);
        const onExit = (code) => finish(new Error(`${name}: psql exited with code ${code} while running ${sql}`));
        const timer = setTimeout(() => finish(new Error(`${name}: timed out running ${sql}`)), 12_000);
        function finish(error) {
          clearTimeout(timer);
          stdout.off("line", onLine);
          child.off("error", finish);
          child.off("exit", onExit);
          if (error) reject(error);
          else resolve(output);
        }
        stdout.on("line", onLine);
        child.once("error", finish);
        child.once("exit", onExit);
        child.stdin.write(`${sql}\n\\echo ${marker}\n`, (error) => { if (error) finish(error); });
      });
    },
    close() { child.kill(); },
  };
}

const winner = session("dispatch_winner");
const contender = session("dispatch_contender");
const observer = session("dispatch_observer");
const id = (n) => `dispatch_test.id(${n})`;
const accept = (job, pro) => `select public.accept_job_offer(${id(job)}, ${id(pro)});`;
const only = async (client, sql) => {
  const [value, ...rest] = await client.run(sql);
  assert.ok(value !== undefined && !rest.length, `expected one row for ${sql}`);
  return value;
};

async function waitForContender() {
  for (let i = 0; i < 80; i++) {
    if (await only(observer, `
      select exists (select from pg_stat_activity
        where application_name = 'dispatch_contender' and wait_event_type = 'Lock');
    `) === "t") return;
    await delay(50);
  }
  throw new Error("contender did not block on the first transaction");
}

async function race(firstJob, firstPro, secondJob, secondPro) {
  await winner.run("begin;");
  assert.equal(await only(winner, accept(firstJob, firstPro)), "t");
  return contendAndRelease(secondJob, secondPro);
}

async function contendAndRelease(job, pro, beforeRelease = async () => {}) {
  const losing = only(contender, accept(job, pro));
  // Attach a handler immediately so a premature SQL failure can't be unhandled
  // while the observer checks for the expected lock wait.
  void losing.catch(() => {});
  await waitForContender();
  await beforeRelease();
  await winner.run("commit;");
  assert.equal(await losing, "f");
}

try {
  await Promise.all([winner.run("set role service_role;"), contender.run("set role service_role;")]);

  await winner.run(`begin; select id from public.pros where id = ${id(3)} for no key update;`);
  await observer.run(`
    update public.job_offers set expires_at = clock_timestamp() + interval '3 seconds'
    where job_id = ${id(104)} and pro_id = ${id(3)};
  `);
  await contendAndRelease(104, 3, async () => {
    assert.equal(await only(observer, `
      select a.query_start < o.expires_at
      from pg_stat_activity a cross join public.job_offers o
      where a.application_name = 'dispatch_contender' and o.job_id = ${id(104)} and o.pro_id = ${id(3)};
    `), "t", "contender hit a lock while the offer was valid");
    await observer.run(`
      select pg_sleep(greatest(0, extract(epoch from expires_at - clock_timestamp())) + 0.1)
      from public.job_offers where job_id = ${id(104)} and pro_id = ${id(3)};
    `);
  });
  assert.equal(await only(observer, `select status from public.jobs where id = ${id(104)};`), "searching");
  console.log("Expired waiting on a lock: no assignment.");

  await race(107, 3, 107, 4);
  assert.equal(await only(observer, `
    select string_agg(status::text, ',' order by pro_id) from public.job_offers where job_id = ${id(107)};
  `), "accepted,expired");
  assert.equal(await only(observer, `select assigned_pro_id = ${id(3)} from public.jobs where id = ${id(107)};`), "t");
  console.log("Two pros accepting one job: one winner.");

  await race(105, 2, 106, 2);
  assert.equal(await only(observer, `
    select string_agg(status::text, ',' order by id) from public.jobs where id in (${id(105)}, ${id(106)});
  `), "matched,searching");
  await observer.run(`update public.jobs set status = 'completed' where id = ${id(105)};`);
  assert.equal(await only(contender, accept(106, 2)), "t");
  console.log("One pro accepting two jobs: second job waits for availability.");
} finally {
  for (const client of [winner, contender, observer]) client.close();
}
