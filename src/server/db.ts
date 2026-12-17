import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Status = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  id: string;
  link: string;
  status: Status;
  /** The real stage the worker last reported. */
  stage: string;
  detail: string;
  error: string;
  /** The IP hash of whoever asked, used only for rate limits. */
  owner: string;
  created: number;
  started: number;
  finished: number;
  attempts: number;
  /** Plain-text lines describing what RepoReel found and decided. */
  story: string;
  /** Chosen settings, as JSON: style, music. */
  options: string;
}

export class Db {
  private db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`create table if not exists jobs (
      id text primary key, link text not null, status text not null, stage text not null default '', detail text not null default '',
      error text not null default '', owner text not null, created integer not null, started integer not null default 0,
      finished integer not null default 0, attempts integer not null default 0, story text not null default '');
      create index if not exists jobs_status on jobs(status, created);`);
    try { this.db.exec("alter table jobs add column options text not null default '{}'"); } catch { /* already there */ }
  }
  add(job: Pick<Job, 'id' | 'link' | 'owner'> & { options?: string }): void {
    this.db.prepare('insert into jobs (id, link, status, owner, created, options) values (?, ?, ?, ?, ?, ?)').run(job.id, job.link, 'queued', job.owner, Date.now(), job.options ?? '{}');
  }
  get(id: string): Job | undefined {
    return this.db.prepare('select * from jobs where id = ?').get(id) as unknown as Job | undefined;
  }
  /** Takes the oldest waiting job. Only one worker loop runs, so a plain update is enough. */
  claim(): Job | undefined {
    const next = this.db.prepare("select * from jobs where status = 'queued' order by created limit 1").get() as unknown as Job | undefined;
    if (!next) return undefined;
    this.db.prepare("update jobs set status = 'running', started = ?, attempts = attempts + 1, stage = 'checking' where id = ?").run(Date.now(), next.id);
    return this.get(next.id);
  }
  stage(id: string, stage: string, detail = ''): void {
    this.db.prepare('update jobs set stage = ?, detail = ? where id = ?').run(stage, detail.slice(0, 300), id);
  }
  finish(id: string, status: 'done' | 'failed', error = '', story = ''): void {
    this.db.prepare('update jobs set status = ?, error = ?, story = ?, finished = ?, stage = ? where id = ?').run(status, error.slice(0, 1500), story, Date.now(), status, id);
  }
  /** Jobs left 'running' by a crash go back in the line, once. */
  recover(maxAttempts: number): number {
    this.db.prepare("update jobs set status = 'failed', error = 'The server restarted twice while making this video.', finished = ? where status = 'running' and attempts >= ?").run(Date.now(), maxAttempts);
    return Number(this.db.prepare("update jobs set status = 'queued' where status = 'running'").run().changes);
  }
  countSince(owner: string, since: number): number {
    return Number((this.db.prepare('select count(*) as n from jobs where owner = ? and created > ?').get(owner, since) as { n: number }).n);
  }
  waiting(): number {
    return Number((this.db.prepare("select count(*) as n from jobs where status in ('queued','running')").get() as { n: number }).n);
  }
  position(id: string): number {
    const j = this.get(id);
    if (!j || j.status !== 'queued') return 0;
    return Number((this.db.prepare("select count(*) as n from jobs where status = 'queued' and created < ?").get(j.created) as { n: number }).n) + 1;
  }
  /** Old jobs, for cleanup. */
  expired(before: number): Job[] {
    return this.db.prepare("select * from jobs where finished > 0 and finished < ?").all(before) as unknown as Job[];
  }
  remove(id: string): void {
    this.db.prepare('delete from jobs where id = ?').run(id);
  }
  close(): void { this.db.close(); }
}
