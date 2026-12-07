// SQLite 派生层：会话列表与记录索引。它不是正本，坏了、丢了、版本不对，都从正本 JSONL 重建。
// 启动时按每个正本已索引到的行号补齐；运行中由 Hub 每追加一行就同步写一行。
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import type { SessionSummary } from '../../shared/protocol.ts';
import {
  CONVERSATION_KINDS,
  type EngineeringLogOrigin,
  type LineagePointer,
  type LogRecord,
  type NumberedRecord,
  type SessionOpened,
} from '../../shared/records.ts';
import { isVisibleActivity } from '../../shared/session-activity.ts';
import type { DataDir } from '../log/data-dir.ts';
import { readRecords } from '../log/session-log.ts';

// 16：索引单栏通用学习串元数据（project_id、page、spawned_from、forked_from、eng_origin、latest_route_note）。
const SCHEMA_VERSION = 16;

export class DerivedIndex {
  private constructor(private readonly db: DatabaseSync) {}

  /** 打开索引并与正本对齐；打不开或版本不对就删掉重建。 */
  static async open(path: string, dataDir: DataDir): Promise<DerivedIndex> {
    let db: DatabaseSync;
    try {
      db = new DatabaseSync(path);
      const v = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
      if (v?.user_version !== SCHEMA_VERSION) {
        db.close();
        throw new Error(`索引版本 ${String(v?.user_version)} ≠ ${String(SCHEMA_VERSION)}`);
      }
    } catch (err) {
      console.warn(`派生索引重建：${err instanceof Error ? err.message : String(err)}`);
      rmSync(path, { force: true });
      db = new DatabaseSync(path);
      createSchema(db);
    }
    const index = new DerivedIndex(db);
    await index.catchUp(dataDir);
    return index;
  }

  /** 按正本补齐：每个会话从已索引的最后一行之后读起。 */
  async catchUp(dataDir: DataDir): Promise<void> {
    for (const id of await dataDir.listSessionIds()) {
      const records = await readRecords(dataDir.sessionPath(id));
      const first = records[0]?.record;
      if (first?.type !== 'session_opened' || !CONVERSATION_KINDS.includes(first.kind)) continue;
      const done = this.indexedLines(id);
      if (records.length < done) {
        // 正本比索引短：索引不可信（正本只追加，这不该发生），整会话重建
        this.db.prepare('DELETE FROM records WHERE session_id = ?').run(id);
        this.db.prepare('DELETE FROM sessions WHERE session_id = ?').run(id);
        this.addAll(id, records);
      } else {
        this.addAll(id, records.slice(done));
      }
    }
  }

  add(sessionId: string, line: number, record: LogRecord): void {
    if (record.type === 'session_opened') {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO sessions (
            session_id, kind, title, parent, project_id, page,
            spawned_from, forked_from, eng_origin, latest_route_note,
            opened_at, last_at, visible_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          sessionId,
          record.kind,
          record.title,
          record.parent ?? null,
          record.parent ?? null,
          record.page ?? null,
          record.spawnedFrom !== undefined ? JSON.stringify(record.spawnedFrom) : null,
          record.forkedFrom !== undefined ? JSON.stringify(record.forkedFrom) : null,
          record.engLogOrigin !== undefined ? JSON.stringify(record.engLogOrigin) : null,
          record.at,
          record.at,
          record.at,
        );
    } else if (record.type === 'thread_deleted') {
      // 学习者删了一个讨论串：记在项目账本或该串正本里；另记一张表，重建时不怕顺序颠倒
      this.db.prepare('INSERT OR REPLACE INTO deleted (session_id) VALUES (?)').run(record.session);
      if (record.session !== sessionId) this.touch(sessionId, record.at);
    } else if (record.type === 'thread_assigned') {
      this.db
        .prepare('UPDATE sessions SET project_id = ?, last_at = ? WHERE session_id = ?')
        .run(record.projectId, record.at, sessionId);
    } else if (record.type === 'route_note') {
      this.db
        .prepare('UPDATE sessions SET latest_route_note = ?, last_at = ? WHERE session_id = ?')
        .run(record.text, record.at, sessionId);
    } else if (record.type === 'project_title' || record.type === 'thread_title') {
      // 项目改名、讨论串自己起的标题：正本开头那行不改，派生层取最新一条
      this.db
        .prepare('UPDATE sessions SET title = ?, last_at = ? WHERE session_id = ?')
        .run(record.title, record.at, sessionId);
    } else if (record.type !== 'memory_tidied') {
      const mark = markOf(record);
      if (mark !== undefined) {
        this.db
          .prepare('UPDATE sessions SET mark = ?, last_at = ? WHERE session_id = ?')
          .run(mark, record.at, sessionId);
      } else {
        const raw = record as { type: string; repair?: unknown };
        if (!(raw.type === 'cross_note' && raw.repair !== undefined)) {
          // 后台整理水位线与旧记录维护不算会话活动，不把静置讨论串误标成刚发生。
          this.touch(sessionId, record.at);
        }
      }
    }
    if (isVisibleActivity(record)) {
      this.db
        .prepare('UPDATE sessions SET visible_at = MAX(visible_at, ?) WHERE session_id = ?')
        .run(record.at, sessionId);
    }
    this.db
      .prepare('INSERT OR REPLACE INTO records (session_id, line, type, at) VALUES (?, ?, ?, ?)')
      .run(sessionId, line, record.type, record.at);
  }

  private touch(sessionId: string, at: string): void {
    this.db.prepare('UPDATE sessions SET last_at = ? WHERE session_id = ?').run(at, sessionId);
  }

  listSessions(): SessionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT s.session_id, s.kind, s.title, s.parent, s.project_id, s.page,
                s.spawned_from, s.forked_from, s.eng_origin, s.latest_route_note,
                s.opened_at, s.last_at, s.visible_at, s.mark
         FROM sessions s
         WHERE s.session_id NOT IN (SELECT session_id FROM deleted)
         ORDER BY s.opened_at DESC`,
      )
      .all() as {
      session_id: string;
      kind: SessionSummary['kind'];
      title: string;
      parent: string | null;
      project_id: string | null;
      page: NonNullable<SessionOpened['page']> | null;
      spawned_from: string | null;
      forked_from: string | null;
      eng_origin: string | null;
      latest_route_note: string | null;
      opened_at: string;
      last_at: string | null;
      visible_at: string;
      mark: 'ended' | null;
    }[];
    return rows.map((r) => {
      const spawnedFrom = parseJson(r.spawned_from) as LineagePointer | undefined;
      const forkedFrom = parseJson(r.forked_from) as LineagePointer | undefined;
      const engLogOrigin = parseJson(r.eng_origin) as EngineeringLogOrigin | undefined;
      return {
        sessionId: r.session_id,
        kind: r.kind,
        title: r.title,
        openedAt: r.opened_at,
        ...(r.last_at !== null ? { lastAt: r.last_at } : {}),
        lastVisibleAt: r.visible_at,
        ...(r.parent !== null ? { parent: r.parent } : {}),
        ...(r.project_id !== null ? { projectId: r.project_id } : {}),
        ...(r.page !== null ? { page: r.page } : {}),
        ...(spawnedFrom !== undefined ? { spawnedFrom } : {}),
        ...(forkedFrom !== undefined ? { forkedFrom } : {}),
        ...(engLogOrigin !== undefined ? { engLogOrigin } : {}),
        ...(r.latest_route_note !== null ? { latestRouteNote: r.latest_route_note } : {}),
        ...(r.mark !== null ? { mark: r.mark } : {}),
      };
    });
  }

  /** 学习者删掉的讨论串。 */
  isDeleted(sessionId: string): boolean {
    return (
      this.db.prepare('SELECT 1 AS x FROM deleted WHERE session_id = ?').get(sessionId) !==
      undefined
    );
  }

  /** 这几个会话里，before 之前学习者最后一次说话的时间。 */
  lastLearnerAt(sessionIds: string[], before: string): string | undefined {
    if (sessionIds.length === 0) return undefined;
    const row = this.db
      .prepare(
        `SELECT MAX(at) AS at FROM records WHERE type = 'user_message' AND at < ? AND session_id IN (${sessionIds.map(() => '?').join(',')})`,
      )
      .get(before, ...sessionIds) as { at: string | null } | undefined;
    return row?.at ?? undefined;
  }

  indexedLines(sessionId: string): number {
    const row = this.db
      .prepare('SELECT MAX(line) AS n FROM records WHERE session_id = ?')
      .get(sessionId) as { n: number | null } | undefined;
    return row?.n ?? 0;
  }

  close(): void {
    this.db.close();
  }

  private addAll(sessionId: string, records: NumberedRecord[]): void {
    this.db.exec('BEGIN');
    try {
      for (const r of records) this.add(sessionId, r.line, r.record);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
}

function parseJson(raw: string | null): unknown {
  if (raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function createSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE sessions (
      session_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      parent TEXT,
      project_id TEXT,
      page TEXT,
      spawned_from TEXT,
      forked_from TEXT,
      eng_origin TEXT,
      latest_route_note TEXT,
      opened_at TEXT NOT NULL,
      last_at TEXT NOT NULL,
      visible_at TEXT NOT NULL,
      mark TEXT
    );
    CREATE TABLE deleted (
      session_id TEXT PRIMARY KEY
    );
    CREATE TABLE records (
      session_id TEXT NOT NULL,
      line INTEGER NOT NULL,
      type TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (session_id, line)
    );
    PRAGMA user_version = ${String(SCHEMA_VERSION)};
  `);
}

/** 会改历史讨论串结束状态的记录 → 记号；null = 回到开着。 */
function markOf(r: LogRecord): 'ended' | null | undefined {
  switch (r.type) {
    case 'thread_closed':
    case 'loop_ended':
      return 'ended';
    case 'thread_reopened':
      return null;
    default:
      return undefined;
  }
}
