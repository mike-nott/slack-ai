/**
 * ThreadAgent: one Durable Object per bot per conversation (`slug:channel:root`). It
 * queues that bot's turns and runs them one at a time from an alarm, so a turn outlives
 * the Slack request that started it, and an interrupted turn (a deploy, an eviction) is
 * retried once. Different bots, and different threads, run in parallel.
 */

import { DurableObject } from "cloudflare:workers";
import { slackApi } from "./slack/client";
import { executeTurn } from "./turn";
import type { Env, TurnJob } from "./types";

const MAX_ATTEMPTS = 2;
const NAME_TTL_MS = 24 * 3600 * 1000;

export function threadStub(env: Env, slug: string, channel: string, root: string) {
  return env.THREADS.get(env.THREADS.idFromName(`${slug}:${channel}:${root}`));
}

export function hubStub(env: Env) {
  return env.HUB.get(env.HUB.idFromName("hub"));
}

export class ThreadAgent extends DurableObject<Env> {
  private abort: AbortController | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, job TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, placeholder TEXT, created INTEGER NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS names (id TEXT PRIMARY KEY, name TEXT NOT NULL, at INTEGER NOT NULL)`);
  }

  async enqueue(job: TurnJob): Promise<void> {
    this.ctx.storage.sql.exec(`INSERT OR IGNORE INTO jobs (id, job, created) VALUES (?, ?, ?)`, job.id, JSON.stringify(job), job.created);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
  }

  /** "stop": drop queued turns and abort the running one. */
  async cancel(): Promise<void> {
    this.ctx.storage.sql.exec(`DELETE FROM jobs WHERE attempts = 0`);
    this.abort?.abort();
  }

  async alarm(): Promise<void> {
    const sql = this.ctx.storage.sql;
    for (;;) {
      const row = sql.exec(`SELECT * FROM jobs ORDER BY created LIMIT 1`).toArray()[0] as
        | { id: string; job: string; attempts: number; placeholder: string | null }
        | undefined;
      if (!row) return;
      const job = JSON.parse(row.job) as TurnJob;
      if (row.attempts >= MAX_ATTEMPTS) {
        sql.exec(`DELETE FROM jobs WHERE id=?`, row.id);
        continue;
      }
      sql.exec(`UPDATE jobs SET attempts = attempts + 1 WHERE id=?`, row.id);
      try {
        await this.run(job, row.placeholder ?? undefined);
      } catch (err) {
        console.error("turn failed", err);
      } finally {
        sql.exec(`DELETE FROM jobs WHERE id=?`, row.id);
      }
    }
  }

  private async run(job: TurnJob, placeholderTs?: string) {
    const hub = hubStub(this.env);
    const setup = await hub.turnSetup(job.slug);
    if (!setup) return;
    const sql = this.ctx.storage.sql;
    const names = {
      get: (id: string) => {
        const r = sql.exec(`SELECT name, at FROM names WHERE id=?`, id).toArray()[0] as { name: string; at: number } | undefined;
        return r && Date.now() - r.at < NAME_TTL_MS ? r.name : undefined;
      },
      set: (id: string, name: string) => {
        sql.exec(`INSERT INTO names (id, name, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, at=excluded.at`, id, name, Date.now());
      },
    };
    this.abort = new AbortController();
    try {
      const report = await executeTurn(job, setup, {
        slack: slackApi,
        signal: this.abort.signal,
        names,
        placeholderTs,
        onPlaceholder: (ts) => {
          sql.exec(`UPDATE jobs SET placeholder=? WHERE id=?`, ts, job.id);
        },
      });
      await hub.turnDone(report, setup.bot.model);
    } finally {
      this.abort = null;
    }
  }
}
