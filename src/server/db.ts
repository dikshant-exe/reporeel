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
  user_id: string;
  delete_token: string;
}

export class Db {
  private db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;');
    this.migrate();
  }

  /** Numbered, one-way steps. The database remembers how far it got, so a new version of the code can upgrade an old file safely. */
  private migrate(): void {
    this.db.exec('create table if not exists schema_version (version integer not null)');
    const row = this.db.prepare('select max(version) as v from schema_version').get() as { v: number | null };
    let at = row.v ?? 0;
    // A database made before migrations existed already has the first tables.
    const had = this.db.prepare("select name from sqlite_master where name = 'jobs'").get();
    if (at === 0 && had) at = 1;
    const steps: string[] = [
      `create table jobs (
        id text primary key, link text not null, status text not null, stage text not null default '', detail text not null default '',
        error text not null default '', owner text not null, created integer not null, started integer not null default 0,
        finished integer not null default 0, attempts integer not null default 0, story text not null default '');
       create index jobs_status on jobs(status, created);`,
      "alter table jobs add column options text not null default '{}'",
      `create table users (id text primary key, email text not null unique, hash text not null, created integer not null);
       create table sessions (token text primary key, user_id text not null references users(id) on delete cascade, created integer not null, expires integer not null);
       create index sessions_user on sessions(user_id);
       alter table jobs add column user_id text not null default '';
       alter table jobs add column delete_token text not null default '';
       create index jobs_user on jobs(user_id, created);
       create index jobs_owner on jobs(owner, created);`,
      // Step 4: an account being deleted is marked first, so nothing new can start for it while its work is stopped.
      'alter table users add column deleting integer not null default 0',
    ];
    if (at === 1 && !this.hasColumn('jobs', 'options')) at = 1; // step 2 still to run
    if (at === 1 && this.hasColumn('jobs', 'options')) at = 2;
    for (let i = at; i < steps.length; i++) {
      this.db.exec('begin');
      try {
        this.db.exec(steps[i]!);
        this.db.prepare('insert into schema_version (version) values (?)').run(i + 1);
        this.db.exec('commit');
      } catch (error) {
        this.db.exec('rollback');
        throw new Error(`Database upgrade step ${i + 1} failed: ${(error as Error).message}`);
      }
    }
  }
  private hasColumn(table: string, column: string): boolean {
    return (this.db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
  }
  version(): number {
    return Number((this.db.prepare('select max(version) as v from schema_version').get() as { v: number }).v);
  }

  /** A consistent copy of the whole database, safe to take while the server is running. */
  backup(file: string): void {
    mkdirSync(dirname(file), { recursive: true });
    this.db.prepare('vacuum into ?').run(file);
  }

  // ---- accounts ----
  addUser(user: { id: string; email: string; hash: string }): void {
    this.db.prepare('insert into users (id, email, hash, created) values (?, ?, ?, ?)').run(user.id, user.email, user.hash, Date.now());
  }
  userByEmail(email: string): { id: string; email: string; hash: string } | undefined {
    return this.db.prepare('select id, email, hash from users where email = ? and deleting = 0').get(email) as { id: string; email: string; hash: string } | undefined;
  }
  user(id: string): { id: string; email: string; created: number } | undefined {
    return this.db.prepare('select id, email, created from users where id = ? and deleting = 0').get(id) as { id: string; email: string; created: number } | undefined;
  }
  addSession(tokenHash: string, userId: string, ttlMs: number): void {
    const now = Date.now();
    this.db.prepare('delete from sessions where expires < ?').run(now);
    this.db.prepare('insert into sessions (token, user_id, created, expires) values (?, ?, ?, ?)').run(tokenHash, userId, now, now + ttlMs);
  }
  sessionUser(tokenHash: string): string | undefined {
    const r = this.db.prepare('select user_id from sessions where token = ? and expires > ? and user_id in (select id from users where deleting = 0)').get(tokenHash, Date.now()) as { user_id: string } | undefined;
    return r?.user_id;
  }
  endSession(tokenHash: string): void { this.db.prepare('delete from sessions where token = ?').run(tokenHash); }
  /**
   * Step 1 of deleting an account: from now on the person cannot sign in, no new job can be added for the account,
   * the worker will not claim its queued jobs, and its queued jobs are cancelled. Returns the ids of its jobs.
   */
  beginDeleteUser(id: string): { jobs: string[] } {
    this.db.exec('begin immediate');
    try {
      this.db.prepare('update users set deleting = 1 where id = ?').run(id);
      this.db.prepare('delete from sessions where user_id = ?').run(id);
      this.db.prepare("update jobs set status = 'failed', error = 'Cancelled: the account was deleted.', finished = ?, stage = 'failed' where user_id = ? and status = 'queued'").run(Date.now(), id);
      this.db.exec('commit');
    } catch (e) { this.db.exec('rollback'); throw e; }
    return { jobs: (this.db.prepare('select id from jobs where user_id = ?').all(id) as { id: string }[]).map((j) => j.id) };
  }
  /** Accounts whose deletion was started but not finished (for example the server stopped half way). */
  usersBeingDeleted(): string[] {
    return (this.db.prepare('select id from users where deleting = 1').all() as { id: string }[]).map((u) => u.id);
  }
  /** Job rows of this account that are still marked running. */
  runningJobsOf(userId: string): string[] {
    return (this.db.prepare("select id from jobs where user_id = ? and status = 'running'").all(userId) as { id: string }[]).map((j) => j.id);
  }
  /** Removes the account and its sessions; returns the ids of its jobs so their files can be deleted too. Call only after its engine has stopped. */
  deleteUser(id: string): string[] {
    const jobs = (this.db.prepare('select id from jobs where user_id = ?').all(id) as { id: string }[]).map((j) => j.id);
    this.db.prepare('delete from jobs where user_id = ?').run(id);
    this.db.prepare('delete from users where id = ?').run(id);
    return jobs;
  }
  jobsOfUser(userId: string, limit = 50): Job[] {
    return this.db.prepare('select * from jobs where user_id = ? order by created desc limit ?').all(userId, limit) as unknown as Job[];
  }
  stats(): { queued: number; running: number; done: number; failed: number; users: number; avgSeconds: number; oldestWaitingSeconds: number } {
    const by = Object.fromEntries((this.db.prepare('select status, count(*) as n from jobs group by status').all() as { status: string; n: number }[]).map((r) => [r.status, Number(r.n)]));
    const avg = this.db.prepare("select avg(finished - started) as a from jobs where status = 'done' and started > 0").get() as { a: number | null };
    const oldest = this.db.prepare("select min(created) as c from jobs where status = 'queued'").get() as { c: number | null };
    return {
      queued: by.queued ?? 0, running: by.running ?? 0, done: by.done ?? 0, failed: by.failed ?? 0,
      users: Number((this.db.prepare('select count(*) as n from users').get() as { n: number }).n),
      avgSeconds: avg.a ? Math.round(avg.a / 1000) : 0,
      oldestWaitingSeconds: oldest.c ? Math.round((Date.now() - oldest.c) / 1000) : 0,
    };
  }

  /** Adds a job. For a signed-in account this is refused (returns false) if the account is being deleted. */
  add(job: Pick<Job, 'id' | 'link' | 'owner'> & { options?: string; userId?: string; deleteToken?: string }): boolean {
    const userId = job.userId ?? '';
    if (userId) {
      const live = this.db.prepare('select 1 as ok from users where id = ? and deleting = 0').get(userId);
      if (!live) return false;
    }
    this.db.prepare('insert into jobs (id, link, status, owner, created, options, user_id, delete_token) values (?, ?, ?, ?, ?, ?, ?, ?)').run(job.id, job.link, 'queued', job.owner, Date.now(), job.options ?? '{}', userId, job.deleteToken ?? '');
    return true;
  }
  get(id: string): Job | undefined {
    return this.db.prepare('select * from jobs where id = ?').get(id) as unknown as Job | undefined;
  }
  /** Takes the oldest waiting job. Only one worker loop runs, so a plain update is enough. */
  claim(): Job | undefined {
    const next = this.db.prepare("select * from jobs where status = 'queued' and user_id not in (select id from users where deleting = 1) order by created limit 1").get() as unknown as Job | undefined;
    if (!next) return undefined;
    this.db.prepare("update jobs set status = 'running', started = ?, attempts = attempts + 1, stage = 'checking' where id = ?").run(Date.now(), next.id);
    return this.get(next.id);
  }
  stage(id: string, stage: string, detail = ''): void {
    this.db.prepare('update jobs set stage = ?, detail = ? where id = ?').run(stage, detail.slice(0, 300), id);
  }
  /** Every job folder name the database knows about, for the orphan sweep. */
  hasJob(id: string): boolean { return !!this.db.prepare('select 1 as ok from jobs where id = ?').get(id); }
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
  countSinceUser(userId: string, since: number): number {
    return Number((this.db.prepare('select count(*) as n from jobs where user_id = ? and created > ?').get(userId, since) as { n: number }).n);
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
