// Lightweight in-memory Cloudflare D1Database mock for node:test suites.
// Tracks read and write counts so tests can prove 0-write Cron guarantees and throttling.

export class InMemoryD1Database {
  constructor() {
    this.reads = 0;
    this.writes = 0;
    this.readSql = [];
    this.tables = {
      schedules: [],
      settings: new Map([
        ['remind_time', '18:00'],
        ['is_active', '1'],
        ['line_group_id', ''],
        ['weather_enabled', '1'],
        ['weather_location', '臺北市'],
        ['site_url', ''],
        ['secondary_bot_enabled', '0'],
        ['secondary_bot_target', ''],
        ['secondary_bot_url', ''],
        ['secondary_bot_token', ''],
        ['secondary_bot_storage', ''],
      ]),
      bridge_settings: new Map(),
      todos: new Map([['all', '{}']]),
      line_groups: new Map(),
      line_group_members: new Map(),
      admin_users: new Map(),
      sessions: new Map(),
      users: new Map(),
      seat_reminders: [],
      contributions: [],
      line_push_logs: [],
      pending_tasks: new Map(),
      audit_logs: [],
      webhook_events: new Map(),
      presentations: [],
      presentation_submissions: [],
      presentation_file_chunks: [],
      quick_slides: [],
      quick_slide_chunks: [],
      classroom_access_keys: [],
    };
    this.autoInc = {
      schedules: 1,
      seat_reminders: 1,
      contributions: 1,
      line_push_logs: 1,
      audit_logs: 1,
      presentations: 1,
      presentation_submissions: 1,
      quick_slides: 1,
      classroom_access_keys: 1,
    };
  }

  resetCounters() {
    this.reads = 0;
    this.writes = 0;
    this.readSql = [];
  }

  prepare(sql) {
    const db = this;
    const createStmt = (params = []) => ({
      bind(...args) {
        return createStmt(args);
      },
      async first(colName) {
        const res = await db._execute(sql, params);
        const row = res.results[0] ?? null;
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        return db._execute(sql, params);
      },
      async run() {
        return db._execute(sql, params);
      },
      async raw() {
        const res = await db._execute(sql, params);
        return res.results.map((r) => Object.values(r));
      },
    });
    return createStmt([]);
  }

  async batch(statements) {
    const results = [];
    for (const stmt of statements) {
      results.push(await stmt.run());
    }
    return results;
  }

  async exec(sql) {
    return { count: 0, duration: 0, sql };
  }

  async dump() {
    return new ArrayBuffer(0);
  }

  _ok(results = [], changes = 0, lastRowId = 0) {
    return {
      success: true,
      results,
      meta: {
        changes,
        last_row_id: lastRowId,
        duration: 0,
      },
    };
  }

  async _execute(rawSql, params) {
    const sql = rawSql.replace(/\s+/g, ' ').trim();
    if (/^SELECT\b/i.test(sql)) this.readSql.push(sql);
    const nowIso = new Date().toISOString();

    if (/^SELECT 1 AS ok$/i.test(sql)) {
      this.reads += 1;
      return this._ok([{ ok: 1 }]);
    }

    // --- SETTINGS ---
    if (/^SELECT key, value FROM settings$/i.test(sql)) {
      this.reads += 1;
      const results = [];
      for (const [key, value] of this.tables.settings.entries()) {
        results.push({ key, value });
      }
      return this._ok(results);
    }

    if (/^SELECT value FROM settings WHERE key = \?$/i.test(sql)) {
      this.reads += 1;
      const value = this.tables.settings.get(String(params[0]));
      return this._ok(value !== undefined ? [{ value }] : []);
    }

    // --- BRIDGE SETTINGS (internal bridge persistence) ---
    if (/^SELECT value FROM bridge_settings WHERE key = \?$/i.test(sql)) {
      this.reads += 1;
      const value = this.tables.bridge_settings.get(String(params[0]));
      return this._ok(value !== undefined ? [{ value }] : []);
    }

    // Cross-instance lease: atomic acquire/renew/release. Mirrors the Worker's
    // conditional SQL: apply only when free/malformed, same owner, or expired.
    if (/^INSERT OR IGNORE INTO bridge_settings \(key, value, updated_at\) VALUES/i.test(sql)) {
      this.writes += 1;
      const key = String(params[0]);
      if (this.tables.bridge_settings.has(key)) return this._ok([], 0);
      this.tables.bridge_settings.set(key, String(params[1] ?? ''));
      return this._ok([], 1);
    }

    if (/^UPDATE bridge_settings SET value = \?, updated_at = CURRENT_TIMESTAMP WHERE key = \? AND \(/i.test(sql)) {
      this.writes += 1;
      const nextValue = String(params[0] ?? '');
      const key = String(params[1]);
      // SQL: ... CAST(json_extract(value,'$.expiresAt') AS INTEGER) <= ? OR trim(owner) = ?
      const now = Number(params[2]);
      const leaseOwner = String(params[3] ?? '').trim();
      if (!this.tables.bridge_settings.has(key)) return this._ok([], 0);
      const current = this.tables.bridge_settings.get(key) ?? '';
      let apply = current === '';
      if (!apply && current) {
        try {
          const parsed = JSON.parse(current);
          const rawOwner = parsed && parsed.owner;
          const rawExpiry = parsed && parsed.expiresAt;
          const ownerIsText = typeof rawOwner === 'string';
          const owner = ownerIsText ? rawOwner.trim() : '';
          const expiryIsNumber = typeof rawExpiry === 'number' && Number.isFinite(rawExpiry);
          // sqlite json_extract returns NULL for a non-object, json_type is not
          // 'integer'/'real' for strings/null, and CAST floors a fractional ms.
          apply =
            !ownerIsText ||
            owner === '' ||
            !expiryIsNumber ||
            Math.trunc(rawExpiry) <= now ||
            owner === leaseOwner;
        } catch {
          apply = true;
        }
      }
      if (!apply) return this._ok([], 0);
      this.tables.bridge_settings.set(key, nextValue);
      return this._ok([], 1);
    }

    if (/^INSERT INTO bridge_settings \(key, value, updated_at\) VALUES/i.test(sql)) {
      this.writes += 1;
      this.tables.bridge_settings.set(String(params[0]), String(params[1] ?? ''));
      return this._ok([], 1);
    }

    if (/^INSERT OR IGNORE INTO settings \(key, value, updated_at\) VALUES \(\?, '([^']*)', CURRENT_TIMESTAMP\)$/i.test(sql)) {
      this.writes += 1;
      const m = /^INSERT OR IGNORE INTO settings \(key, value, updated_at\) VALUES \(\?, '([^']*)', CURRENT_TIMESTAMP\)$/i.exec(sql);
      const key = String(params[0]);
      if (!this.tables.settings.has(key)) {
        this.tables.settings.set(key, m ? m[1] : '');
        return this._ok([], 1);
      }
      return this._ok([], 0);
    }

    if (/^UPDATE settings SET value = \?, updated_at = CURRENT_TIMESTAMP WHERE key = \? AND value <> \?$/i.test(sql)) {
      this.writes += 1;
      const nextVal = String(params[0] ?? '');
      const key = String(params[1]);
      const notVal = String(params[2] ?? '');
      if (this.tables.settings.has(key) && this.tables.settings.get(key) !== notVal) {
        this.tables.settings.set(key, nextVal);
        return this._ok([], 1);
      }
      return this._ok([], 0);
    }

    if (/^UPDATE settings SET value = '', updated_at = CURRENT_TIMESTAMP WHERE key = \? AND value = \?$/i.test(sql)) {
      this.writes += 1;
      const key = String(params[0]);
      const expectedVal = String(params[1] ?? '');
      if (this.tables.settings.has(key) && this.tables.settings.get(key) === expectedVal) {
        this.tables.settings.set(key, '');
        return this._ok([], 1);
      }
      return this._ok([], 0);
    }

    if (/^UPDATE settings SET value = \?, updated_at = CURRENT_TIMESTAMP WHERE key = \? AND \(value = '' OR CAST\(value AS INTEGER\) < \?\)$/i.test(sql)) {
      this.writes += 1;
      const nextVal = String(params[0] ?? '');
      const key = String(params[1]);
      const threshold = Number(params[2]);
      if (this.tables.settings.has(key)) {
        const cur = this.tables.settings.get(key) ?? '';
        if (cur === '' || Number(cur) < threshold) {
          this.tables.settings.set(key, nextVal);
          return this._ok([], 1);
        }
      }
      return this._ok([], 0);
    }

    if (/^INSERT INTO settings \(key, value, updated_at\) VALUES/i.test(sql)) {
      this.writes += 1;
      if (sql.includes("VALUES ('line_group_id',")) {
        this.tables.settings.set('line_group_id', String(params[0] ?? ''));
      } else {
        this.tables.settings.set(String(params[0]), String(params[1] ?? ''));
      }
      return this._ok([], 1);
    }

    // --- SCHEDULES ---
    if (/^SELECT \* FROM schedules WHERE day_of_week = \?/i.test(sql)) {
      this.reads += 1;
      const dow = Number(params[0]);
      const rows = this.tables.schedules
        .filter((s) => s.day_of_week === dow)
        .sort((a, b) => a.start_time.localeCompare(b.start_time));
      return this._ok(rows.map((r) => ({ ...r })));
    }

    if (/^SELECT \* FROM schedules ORDER BY/i.test(sql)) {
      this.reads += 1;
      const rows = [...this.tables.schedules].sort(
        (a, b) =>
          (a.day_of_week ?? 99) - (b.day_of_week ?? 99) ||
          a.start_time.localeCompare(b.start_time)
      );
      return this._ok(rows.map((r) => ({ ...r })));
    }

    if (/^SELECT \* FROM schedules WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.schedules.find((s) => s.id === id);
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^INSERT INTO schedules/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.schedules++;
      const row = {
        id,
        title: params[0],
        category: params[1],
        day_of_week: params[2],
        start_time: params[3],
        end_time: params[4],
        location: params[5],
        instructor: params[6],
        color: params[7],
        note: params[8],
        is_recurring: params[9],
        specific_date: params[10],
        created_at: nowIso,
      };
      this.tables.schedules.push(row);
      return this._ok([], 1, id);
    }

    if (/^UPDATE schedules SET/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[11]);
      const idx = this.tables.schedules.findIndex((s) => s.id === id);
      if (idx === -1) return this._ok([], 0);
      const prev = this.tables.schedules[idx];
      this.tables.schedules[idx] = {
        ...prev,
        title: params[0],
        category: params[1],
        day_of_week: params[2],
        start_time: params[3],
        end_time: params[4],
        location: params[5],
        instructor: params[6],
        color: params[7],
        note: params[8],
        is_recurring: params[9],
        specific_date: params[10],
      };
      return this._ok([], 1);
    }

    if (/^DELETE FROM schedules WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[0]);
      const before = this.tables.schedules.length;
      this.tables.schedules = this.tables.schedules.filter((s) => s.id !== id);
      return this._ok([], before - this.tables.schedules.length);
    }

    // --- TODOS ---
    if (/^SELECT data, updated_at FROM todos WHERE key = \?$/i.test(sql)) {
      this.reads += 1;
      const data = this.tables.todos.get(String(params[0]));
      return this._ok(data !== undefined ? [{ data, updated_at: nowIso }] : []);
    }

    if (/^SELECT data FROM todos WHERE key = \?$/i.test(sql)) {
      this.reads += 1;
      const data = this.tables.todos.get(String(params[0]));
      return this._ok(data !== undefined ? [{ data }] : []);
    }

    if (/^INSERT OR IGNORE INTO todos/i.test(sql)) {
      this.writes += 1;
      if (this.tables.todos.has('all')) return this._ok([], 0);
      this.tables.todos.set('all', String(params[0] ?? '{}'));
      return this._ok([], 1);
    }

    if (/^UPDATE todos SET data = \?, updated_at = CURRENT_TIMESTAMP WHERE key = 'all' AND data = \?$/i.test(sql)) {
      this.writes += 1;
      const current = this.tables.todos.get('all');
      if (current !== String(params[1] ?? '')) return this._ok([], 0);
      this.tables.todos.set('all', String(params[0] ?? '{}'));
      return this._ok([], 1);
    }

    if (/^INSERT INTO todos/i.test(sql)) {
      this.writes += 1;
      this.tables.todos.set('all', String(params[0] ?? '{}'));
      return this._ok([], 1);
    }

    // --- ADMIN USERS ---
    if (/^SELECT 1 AS found FROM admin_users WHERE user_id = \?$/i.test(sql)) {
      this.reads += 1;
      return this._ok(this.tables.admin_users.has(String(params[0])) ? [{ found: 1 }] : []);
    }

    if (/^INSERT INTO admin_users/i.test(sql)) {
      this.writes += 1;
      this.tables.admin_users.set(String(params[0]), {
        user_id: String(params[0]),
        user_name: '',
        created_at: nowIso,
      });
      return this._ok([], 1);
    }

    if (/^DELETE FROM admin_users WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const existed = this.tables.admin_users.delete(String(params[0]));
      return this._ok([], existed ? 1 : 0);
    }

    // --- USERS ---
    if (/^SELECT last_seen FROM users WHERE user_id = \?$/i.test(sql)) {
      this.reads += 1;
      const u = this.tables.users.get(String(params[0]));
      return this._ok(u ? [{ last_seen: u.last_seen }] : []);
    }

    if (/^SELECT display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen FROM users WHERE user_id = \?$/i.test(sql)) {
      this.reads += 1;
      const u = this.tables.users.get(String(params[0]));
      return this._ok(u ? [{ ...u }] : []);
    }

    if (/^SELECT user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen, created_at FROM users WHERE user_id = \?$/i.test(sql)) {
      this.reads += 1;
      const u = this.tables.users.get(String(params[0]));
      return this._ok(u ? [{ ...u }] : []);
    }

    if (/^SELECT user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen, created_at FROM users ORDER BY/i.test(sql)) {
      this.reads += 1;
      return this._ok(Array.from(this.tables.users.values()).map((u) => ({ ...u })));
    }

    if (/^SELECT user_id, seat_number, display_name FROM users WHERE seat_number IS NOT NULL/i.test(sql)) {
      this.reads += 1;
      const rows = Array.from(this.tables.users.values())
        .filter((u) => u.seat_number !== null && !u.user_id.startsWith('U_TEST_'))
        .sort((a, b) => String(a.last_seen).localeCompare(String(b.last_seen)));
      return this._ok(rows.map((u) => ({ ...u })));
    }

    if (/^SELECT MAX\(seat_number\) AS max_seat FROM users/i.test(sql)) {
      this.reads += 1;
      let maxSeat = null;
      for (const u of this.tables.users.values()) {
        if (u.seat_number !== null && (maxSeat === null || u.seat_number > maxSeat)) {
          maxSeat = u.seat_number;
        }
      }
      return this._ok([{ max_seat: maxSeat }]);
    }

    if (/^INSERT INTO users \(user_id, display_name, seat_number, picture_url, is_admin, is_env_admin, last_seen\)/i.test(sql)) {
      this.writes += 1;
      const uid = String(params[0]);
      this.tables.users.set(uid, {
        user_id: uid,
        display_name: params[1],
        seat_number: params[2],
        picture_url: params[3],
        is_admin: params[4],
        is_env_admin: params[5],
        last_seen: params[6],
        created_at: nowIso,
      });
      return this._ok([], 1);
    }

    if (/^INSERT INTO users \(user_id, display_name, seat_number, last_seen\)/i.test(sql)) {
      this.writes += 1;
      const uid = String(params[0]);
      const prev = this.tables.users.get(uid);
      this.tables.users.set(uid, {
        user_id: uid,
        display_name: params[1],
        seat_number: params[2],
        picture_url: prev?.picture_url ?? null,
        is_admin: prev?.is_admin ?? 0,
        is_env_admin: prev?.is_env_admin ?? 0,
        last_seen: prev?.last_seen ?? nowIso,
        created_at: prev?.created_at ?? nowIso,
      });
      return this._ok([], 1);
    }

    if (/^UPDATE users SET display_name = \?, seat_number = \?, picture_url = \?, is_admin = \?, is_env_admin = \?, last_seen = \? WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const uid = String(params[6]);
      const prev = this.tables.users.get(uid);
      if (!prev) return this._ok([], 0);
      this.tables.users.set(uid, {
        ...prev,
        display_name: params[0],
        seat_number: params[1],
        picture_url: params[2],
        is_admin: params[3],
        is_env_admin: params[4],
        last_seen: params[5],
      });
      return this._ok([], 1);
    }

    if (/^UPDATE users SET seat_number = \?1 WHERE user_id = \?2 AND \(seat_number = \?1 OR NOT EXISTS/i.test(sql)) {
      this.writes += 1;
      const [seat, uid] = [params[0], String(params[1])];
      const user = this.tables.users.get(uid);
      const taken = [...this.tables.users].some(([id, u]) => id !== uid && u.seat_number === seat);
      if (!user || (user.seat_number !== seat && taken)) return this._ok([], 0);
      user.seat_number = seat;
      return this._ok([], 1);
    }

    if (/^UPDATE users SET last_seen = \? WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const uid = String(params[1]);
      const prev = this.tables.users.get(uid);
      if (!prev) return this._ok([], 0);
      prev.last_seen = params[0];
      return this._ok([], 1);
    }

    if (/^UPDATE users SET is_admin = (\d) WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const isAdmin = sql.includes('is_admin = 1') ? 1 : 0;
      const u = this.tables.users.get(String(params[0]));
      if (!u) return this._ok([], 0);
      u.is_admin = isAdmin;
      return this._ok([], 1);
    }

    if (/^DELETE FROM users WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const existed = this.tables.users.delete(String(params[0]));
      return this._ok([], existed ? 1 : 0);
    }

    // --- SESSIONS ---
    if (/^UPDATE sessions SET display_name = \? WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const nextName = String(params[0] ?? '');
      const uid = String(params[1]);
      let changes = 0;
      for (const s of this.tables.sessions.values()) {
        if (s.user_id === uid) {
          s.display_name = nextName;
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    if (/^UPDATE sessions SET expires_at = \? WHERE token = \?$/i.test(sql)) {
      this.writes += 1;
      const s = this.tables.sessions.get(String(params[1]));
      if (s) s.expires_at = Number(params[0]);
      return this._ok([], s ? 1 : 0);
    }

    if (/^UPDATE sessions SET expires_at = MIN\(expires_at, \?\) WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const own = [...this.tables.sessions.values()].filter((s) => s.user_id === String(params[1]));
      for (const s of own) s.expires_at = Math.min(s.expires_at, Number(params[0]));
      return this._ok([], own.length);
    }

    if (/^INSERT INTO sessions/i.test(sql)) {
      this.writes += 1;
      const token = String(params[0]);
      this.tables.sessions.set(token, {
        token,
        user_id: String(params[1]),
        display_name: String(params[2]),
        is_admin: Number(params[3]),
        expires_at: Number(params[4]),
        created_at: nowIso,
      });
      return this._ok([], 1);
    }

    if (/^SELECT s\.user_id, COALESCE\(NULLIF\(u\.display_name, ''\), s\.display_name\) AS display_name/i.test(sql)) {
      this.reads += 1;
      const gid = String(params[0] ?? '');
      const s = this.tables.sessions.get(String(params[1]));
      if (!s) return this._ok([]);
      const u = this.tables.users.get(s.user_id);
      const isDbAdmin = this.tables.admin_users.has(s.user_id) ? 1 : 0;
      const memberRow = gid ? this.tables.line_group_members.get(`${gid}\u0000${s.user_id}`) : null;
      const isGroupMember = memberRow && Number(memberRow.is_active) === 1 ? 1 : 0;
      const effectiveName = (u?.display_name && u.display_name !== '') ? u.display_name : s.display_name;
      return this._ok([
        {
          user_id: s.user_id,
          display_name: effectiveName,
          is_admin: s.is_admin,
          expires_at: s.expires_at,
          seat_number: u?.seat_number ?? null,
          picture_url: u?.picture_url ?? null,
          is_env_admin: u?.is_env_admin ?? 0,
          last_seen: u?.last_seen ?? null,
          is_db_admin: isDbAdmin,
          is_group_member: isGroupMember,
        },
      ]);
    }

    if (/^SELECT s\.user_id, s\.display_name, s\.is_admin, s\.expires_at/i.test(sql)) {
      this.reads += 1;
      const s = this.tables.sessions.get(String(params[0]));
      if (!s) return this._ok([]);
      const u = this.tables.users.get(s.user_id);
      return this._ok([
        {
          user_id: s.user_id,
          display_name: s.display_name,
          is_admin: s.is_admin,
          expires_at: s.expires_at,
          seat_number: u?.seat_number ?? null,
          picture_url: u?.picture_url ?? null,
          is_env_admin: u?.is_env_admin ?? 0,
          last_seen: u?.last_seen ?? null,
        },
      ]);
    }

    if (/^DELETE FROM sessions WHERE token = \?$/i.test(sql)) {
      this.writes += 1;
      const existed = this.tables.sessions.delete(String(params[0]));
      return this._ok([], existed ? 1 : 0);
    }

    if (/^DELETE FROM sessions WHERE user_id = \?$/i.test(sql)) {
      this.writes += 1;
      const uid = String(params[0]);
      let changes = 0;
      for (const [tok, s] of this.tables.sessions.entries()) {
        if (s.user_id === uid) {
          this.tables.sessions.delete(tok);
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    if (/^DELETE FROM sessions WHERE user_id = \? AND is_admin = 0$/i.test(sql)) {
      this.writes += 1;
      const uid = String(params[0]);
      let changes = 0;
      for (const [tok, s] of this.tables.sessions.entries()) {
        if (s.user_id === uid && Number(s.is_admin) !== 1) {
          this.tables.sessions.delete(tok);
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    if (/^DELETE FROM sessions WHERE expires_at < \?$/i.test(sql)) {
      this.writes += 1;
      const cutoff = Number(params[0]);
      let changes = 0;
      for (const [tok, s] of this.tables.sessions.entries()) {
        if (s.expires_at < cutoff) {
          this.tables.sessions.delete(tok);
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    // --- CONTRIBUTIONS ---
    if (/^SELECT task_key FROM contributions$/i.test(sql)) {
      this.reads += 1;
      return this._ok(this.tables.contributions.map((c) => ({ task_key: c.task_key })));
    }

    if (/^INSERT OR IGNORE INTO contributions/i.test(sql)) {
      this.writes += 1;
      const taskKey = String(params[5]);
      if (this.tables.contributions.some((c) => c.task_key === taskKey)) {
        return this._ok([], 0);
      }
      const id = this.autoInc.contributions++;
      this.tables.contributions.push({
        id,
        user_id: String(params[0]),
        display_name: String(params[1]),
        seat_number: params[2],
        category: String(params[3]),
        points: Number(params[4]),
        task_key: taskKey,
        created_at: String(params[6]),
      });
      return this._ok([], 1, id);
    }

    if (/^DELETE FROM contributions WHERE task_key IN/i.test(sql)) {
      this.writes += 1;
      const keySet = new Set(params.map(String));
      const before = this.tables.contributions.length;
      this.tables.contributions = this.tables.contributions.filter(
        (c) => !keySet.has(c.task_key)
      );
      return this._ok([], before - this.tables.contributions.length);
    }

    if (/FROM contributions c\b[\s\S]*GROUP BY c\.user_id/i.test(sql)) {
      this.reads += 1;
      let items = this.tables.contributions;
      if (sql.includes('WHERE c.created_at >= ? AND c.created_at < ?')) {
        const start = String(params[0]);
        const end = String(params[1]);
        items = items.filter((c) => c.created_at >= start && c.created_at < end);
      }

      const byUser = new Map();
      for (const c of items) {
        let entry = byUser.get(c.user_id);
        if (!entry) {
          entry = {
            userid: c.user_id,
            displayname: c.display_name || '班級成員',
            seatnumber: c.seat_number,
            points: 0,
            taskcount: 0,
            exam_count: 0,
            homework_count: 0,
            bring_count: 0,
            other_count: 0,
          };
          byUser.set(c.user_id, entry);
        }
        if (c.display_name) entry.displayname = c.display_name;
        if (c.seat_number !== null && c.seat_number !== undefined) {
          entry.seatnumber = c.seat_number;
        }
        entry.points += c.points;
        entry.taskcount += 1;
        if (c.category === 'exam') entry.exam_count += 1;
        else if (c.category === 'homework') entry.homework_count += 1;
        else if (c.category === 'bring') entry.bring_count += 1;
        else entry.other_count += 1;
      }

      const results = Array.from(byUser.values()).sort(
        (a, b) =>
          b.points - a.points ||
          b.taskcount - a.taskcount ||
          a.userid.localeCompare(b.userid)
      );
      return this._ok(results);
    }

    // --- LINE GROUPS ---
    if (/^INSERT INTO line_groups/i.test(sql)) {
      this.writes += 1;
      const gid = String(params[0]);
      const prev = this.tables.line_groups.get(gid);
      this.tables.line_groups.set(gid, {
        group_id: gid,
        group_name: params[1] ?? prev?.group_name ?? null,
        picture_url: params[2] ?? prev?.picture_url ?? null,
        created_at: prev?.created_at ?? nowIso,
        updated_at: nowIso,
      });
      return this._ok([], 1);
    }

    if (/^SELECT group_id, group_name, picture_url, created_at, updated_at FROM line_groups/i.test(sql)) {
      this.reads += 1;
      const rows = Array.from(this.tables.line_groups.values()).sort((a, b) =>
        b.updated_at.localeCompare(a.updated_at)
      );
      return this._ok(rows.map((r) => ({ ...r })));
    }

    // --- LINE GROUP MEMBERS ---
    if (/^INSERT INTO line_group_members/i.test(sql)) {
      this.writes += 1;
      const gid = String(params[0]);
      const uid = String(params[1]);
      const key = `${gid}\u0000${uid}`;
      const prev = this.tables.line_group_members.get(key);
      this.tables.line_group_members.set(key, {
        group_id: gid,
        user_id: uid,
        display_name: params[2] ?? prev?.display_name ?? null,
        picture_url: params[3] ?? prev?.picture_url ?? null,
        is_active: 1,
        first_seen_at: prev?.first_seen_at ?? nowIso,
        last_seen_at: nowIso,
      });
      return this._ok([], 1);
    }

    if (/^UPDATE line_group_members SET is_active = 0/i.test(sql)) {
      this.writes += 1;
      const gid = String(params[0]);
      const uid = String(params[1]);
      const key = `${gid}\u0000${uid}`;
      const prev = this.tables.line_group_members.get(key);
      if (!prev) return this._ok([], 0);
      prev.is_active = 0;
      prev.last_seen_at = nowIso;
      return this._ok([], 1);
    }

    if (/^SELECT 1 AS found FROM line_group_members WHERE group_id = \? AND user_id = \? AND is_active = 1$/i.test(sql)) {
      this.reads += 1;
      const gid = String(params[0]);
      const uid = String(params[1]);
      const row = this.tables.line_group_members.get(`${gid}\u0000${uid}`);
      return this._ok(row && Number(row.is_active) === 1 ? [{ found: 1 }] : []);
    }

    // --- LINE PUSH LOGS ---
    if (/^INSERT INTO line_push_logs/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.line_push_logs++;
      this.tables.line_push_logs.push({
        id,
        target_id: params[0],
        message_type: params[1],
        status: params[2],
        error_message: params[3],
        created_at: nowIso,
      });
      return this._ok([], 1, id);
    }

    if (/^SELECT COUNT\(\*\) AS cnt FROM line_push_logs/i.test(sql)) {
      this.reads += 1;
      const start = String(params[0]);
      const pushOnly = /message_type\s*=\s*'push'/i.test(sql);
      const cnt = this.tables.line_push_logs.filter(
        (l) => l.status === 'success' && l.created_at >= start && (!pushOnly || l.message_type === 'push')
      ).length;
      return this._ok([{ cnt }]);
    }

    if (/^DELETE FROM line_push_logs WHERE created_at < \?$/i.test(sql)) {
      this.writes += 1;
      const cutoff = String(params[0]);
      const before = this.tables.line_push_logs.length;
      this.tables.line_push_logs = this.tables.line_push_logs.filter(
        (l) => l.created_at >= cutoff
      );
      return this._ok([], before - this.tables.line_push_logs.length);
    }

    // --- PENDING TASKS ---
    if (/^INSERT INTO pending_tasks/i.test(sql)) {
      this.writes += 1;
      const id = String(params[0]);
      this.tables.pending_tasks.set(id, {
        id,
        tasks_json: String(params[1]),
        raw_text: String(params[2]),
        source_group_id: params[3],
        created_by_user_id: params[4],
        expires_at: Number(params[5]),
        created_at: String(params[6]),
      });
      return this._ok([], 1);
    }

    if (/^SELECT id, tasks_json, raw_text, expires_at, created_at, created_by_user_id FROM pending_tasks WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const row = this.tables.pending_tasks.get(String(params[0]));
      return this._ok(row ? [{ ...row }] : []);
    }

    if (/^DELETE FROM pending_tasks WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const existed = this.tables.pending_tasks.delete(String(params[0]));
      return this._ok([], existed ? 1 : 0);
    }

    if (/^DELETE FROM pending_tasks WHERE expires_at < \?$/i.test(sql)) {
      this.writes += 1;
      const cutoff = Number(params[0]);
      let changes = 0;
      for (const [id, row] of this.tables.pending_tasks.entries()) {
        if (row.expires_at < cutoff) {
          this.tables.pending_tasks.delete(id);
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    // --- WEBHOOK EVENTS (persisted replay protection) ---
    if (/^INSERT OR IGNORE INTO webhook_events/i.test(sql)) {
      this.writes += 1;
      const eventId = String(params[0]);
      if (this.tables.webhook_events.has(eventId)) {
        return this._ok([], 0);
      }
      this.tables.webhook_events.set(eventId, {
        event_id: eventId,
        received_at: Number(params[1]),
      });
      return this._ok([], 1);
    }

    if (/^DELETE FROM webhook_events WHERE received_at < \?$/i.test(sql)) {
      this.writes += 1;
      const cutoff = Number(params[0]);
      let changes = 0;
      for (const [eventId, row] of this.tables.webhook_events.entries()) {
        if (row.received_at < cutoff) {
          this.tables.webhook_events.delete(eventId);
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    // --- AUDIT LOGS ---
    if (/^INSERT INTO audit_logs/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.audit_logs++;
      this.tables.audit_logs.push({
        id,
        actor_user_id: params[0] ?? null,
        action: String(params[1] ?? ''),
        target: params[2] ?? null,
        detail: params[3] ?? null,
        created_at: nowIso,
      });
      return this._ok([], 1, id);
    }

    if (/^DELETE FROM audit_logs WHERE created_at < \?$/i.test(sql)) {
      this.writes += 1;
      const cutoff = String(params[0]);
      const before = this.tables.audit_logs.length;
      this.tables.audit_logs = this.tables.audit_logs.filter((l) => l.created_at >= cutoff);
      return this._ok([], before - this.tables.audit_logs.length);
    }

    // --- SEAT REMINDERS ---
    if (/^SELECT \* FROM seat_reminders ORDER BY id ASC$/i.test(sql)) {
      this.reads += 1;
      return this._ok(
        [...this.tables.seat_reminders]
          .sort((a, b) => a.id - b.id)
          .map((r) => ({ ...r }))
      );
    }

    if (/^SELECT \* FROM seat_reminders WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.seat_reminders.find((r) => r.id === id);
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^INSERT INTO seat_reminders/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.seat_reminders++;
      const row = {
        id,
        title: params[0],
        content: params[1],
        mode: params[2],
        count_per_time: params[3],
        seat_min: params[4],
        seat_max: params[5],
        exclude_seats: params[6],
        schedule_time: params[7],
        schedule_days: params[8],
        send_format: params[9],
        current_state: params[10],
        is_active: params[11],
        created_at: nowIso,
        updated_at: nowIso,
      };
      this.tables.seat_reminders.push(row);
      return this._ok([], 1, id);
    }

    if (/^UPDATE seat_reminders SET current_state = \?, updated_at = CURRENT_TIMESTAMP WHERE id = \? AND current_state = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[1]);
      const expectedState = params[2];
      const found = this.tables.seat_reminders.find((r) => r.id === id);
      if (!found || String(found.current_state ?? '') !== String(expectedState ?? '')) {
        return this._ok([], 0);
      }
      found.current_state = params[0];
      found.updated_at = nowIso;
      return this._ok([], 1);
    }

    if (/^UPDATE seat_reminders SET current_state = \?, updated_at = CURRENT_TIMESTAMP WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[1]);
      const found = this.tables.seat_reminders.find((r) => r.id === id);
      if (!found) return this._ok([], 0);
      found.current_state = params[0];
      found.updated_at = nowIso;
      return this._ok([], 1);
    }

    if (/^UPDATE seat_reminders SET/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[12]);
      const idx = this.tables.seat_reminders.findIndex((r) => r.id === id);
      if (idx === -1) return this._ok([], 0);
      const prev = this.tables.seat_reminders[idx];
      this.tables.seat_reminders[idx] = {
        ...prev,
        title: params[0],
        content: params[1],
        mode: params[2],
        count_per_time: params[3],
        seat_min: params[4],
        seat_max: params[5],
        exclude_seats: params[6],
        schedule_time: params[7],
        schedule_days: params[8],
        send_format: params[9],
        current_state: params[10],
        is_active: params[11],
        updated_at: nowIso,
      };
      return this._ok([], 1);
    }

    if (/^DELETE FROM seat_reminders WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[0]);
      const before = this.tables.seat_reminders.length;
      this.tables.seat_reminders = this.tables.seat_reminders.filter((r) => r.id !== id);
      return this._ok([], before - this.tables.seat_reminders.length);
    }

    // --- PRESENTATIONS & SLIDE SUBMISSIONS ---
    if (/^SELECT COALESCE\(SUM\(CASE WHEN submission_type = 'file'/i.test(sql) && /FROM presentation_submissions$/i.test(sql)) {
      this.reads += 1;
      let used_bytes = 0;
      let file_count = 0;
      let chunk_count = 0;
      for (const s of this.tables.presentation_submissions) {
        if (s.submission_type === 'file' && s.file_cleared === 0) {
          chunk_count += Number(s.chunk_count ?? 0);
          if (Number(s.chunk_count ?? 0) > 0) {
            used_bytes += Number(s.file_size ?? 0);
            file_count += 1;
          }
        }
      }
      return this._ok([{ used_bytes, file_count, chunk_count }]);
    }

    if (/^SELECT \* FROM presentations ORDER BY/i.test(sql)) {
      this.reads += 1;
      const sorted = [...this.tables.presentations].sort((a, b) => {
        const sa = a.status === 'open' ? 0 : 1;
        const sb = b.status === 'open' ? 0 : 1;
        if (sa !== sb) return sa - sb;
        const da = a.presentation_date ?? '9999-99-99';
        const db = b.presentation_date ?? '9999-99-99';
        if (da !== db) return da.localeCompare(db);
        return b.id - a.id;
      });
      return this._ok(sorted.map((r) => ({ ...r })));
    }

    if (/^SELECT \* FROM presentations WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.presentations.find((p) => p.id === id);
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^SELECT id FROM presentations WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.presentations.find((p) => p.id === id);
      return this._ok(found ? [{ id: found.id }] : []);
    }

    if (/^INSERT INTO presentations\b/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.presentations++;
      this.tables.presentations.push({
        id,
        title: params[0],
        subject: params[1],
        description: params[2],
        mode: params[3],
        presentation_date: params[4],
        due_at: params[5],
        allow_late: Number(params[6]),
        status: params[7],
        created_by_user_id: params[8],
        created_at: nowIso,
        updated_at: nowIso,
      });
      return this._ok([], 1, id);
    }

    if (/^UPDATE presentations SET\b/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[8]);
      const found = this.tables.presentations.find((p) => p.id === id);
      if (!found) return this._ok([], 0);
      found.title = params[0];
      found.subject = params[1];
      found.description = params[2];
      found.mode = params[3];
      found.presentation_date = params[4];
      found.due_at = params[5];
      found.allow_late = Number(params[6]);
      found.status = params[7];
      found.updated_at = nowIso;
      return this._ok([], 1);
    }

    if (/^DELETE FROM presentations WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[0]);
      const before = this.tables.presentations.length;
      this.tables.presentations = this.tables.presentations.filter((p) => p.id !== id);
      return this._ok([], before - this.tables.presentations.length);
    }

    if (/^SELECT presentation_id, COUNT\(\*\) AS submission_count/i.test(sql)) {
      this.reads += 1;
      const filterPresId = /WHERE presentation_id = \?/i.test(sql) ? Number(params[0]) : null;
      const byPres = new Map();
      for (const s of this.tables.presentation_submissions) {
        if (filterPresId !== null && s.presentation_id !== filterPresId) continue;
        const cur = byPres.get(s.presentation_id) ?? {
          presentation_id: s.presentation_id,
          submission_count: 0,
          presented_count: 0,
          total_file_bytes: 0,
        };
        cur.submission_count += 1;
        if (s.presented === 1) cur.presented_count += 1;
        if (s.submission_type === 'file' && s.file_cleared === 0 && s.chunk_count > 0) {
          cur.total_file_bytes += Number(s.file_size ?? 0);
        }
        byPres.set(s.presentation_id, cur);
      }
      return this._ok(Array.from(byPres.values()));
    }

    if (/^SELECT COUNT\(\*\) AS file_count, COALESCE\(SUM\(file_size\), 0\) AS used_bytes FROM presentation_submissions WHERE presentation_id = \?/i.test(sql)) {
      this.reads += 1;
      const presId = Number(params[0]);
      let file_count = 0;
      let used_bytes = 0;
      for (const s of this.tables.presentation_submissions) {
        if (
          s.presentation_id === presId &&
          s.submission_type === 'file' &&
          s.file_cleared === 0 &&
          s.chunk_count > 0
        ) {
          file_count += 1;
          used_bytes += Number(s.file_size ?? 0);
        }
      }
      return this._ok([{ file_count, used_bytes }]);
    }

    if (/^SELECT \* FROM presentation_submissions WHERE user_id = \?$/i.test(sql)) {
      this.reads += 1;
      const uid = String(params[0]);
      return this._ok(
        this.tables.presentation_submissions.filter((s) => s.user_id === uid).map((r) => ({ ...r }))
      );
    }

    if (/^SELECT \* FROM presentation_submissions WHERE presentation_id = \? AND user_id = \?$/i.test(sql)) {
      this.reads += 1;
      const presId = Number(params[0]);
      const uid = String(params[1]);
      const found = this.tables.presentation_submissions.find(
        (s) => s.presentation_id === presId && s.user_id === uid
      );
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^SELECT \* FROM presentation_submissions WHERE id = \? AND presentation_id = \?$/i.test(sql)) {
      this.reads += 1;
      const subId = Number(params[0]);
      const presId = Number(params[1]);
      const found = this.tables.presentation_submissions.find(
        (s) => s.id === subId && s.presentation_id === presId
      );
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^SELECT id FROM presentation_submissions WHERE id = \? AND presentation_id = \?$/i.test(sql)) {
      this.reads += 1;
      const subId = Number(params[0]);
      const presId = Number(params[1]);
      const found = this.tables.presentation_submissions.find(
        (s) => s.id === subId && s.presentation_id === presId
      );
      return this._ok(found ? [{ id: found.id }] : []);
    }

    if (/^SELECT chunk_count FROM presentation_submissions WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const subId = Number(params[0]);
      const found = this.tables.presentation_submissions.find((s) => s.id === subId);
      return this._ok(found ? [{ chunk_count: found.chunk_count }] : []);
    }

    if (/^SELECT \* FROM presentation_submissions WHERE presentation_id = \? ORDER BY/i.test(sql)) {
      this.reads += 1;
      const presId = Number(params[0]);
      const rows = this.tables.presentation_submissions
        .filter((s) => s.presentation_id === presId)
        .sort((a, b) => {
          const oa = a.presented_order ?? 9999;
          const ob = b.presented_order ?? 9999;
          if (oa !== ob) return oa - ob;
          const sa = a.seat_number ?? 9999;
          const sb = b.seat_number ?? 9999;
          if (sa !== sb) return sa - sb;
          return a.id - b.id;
        })
        .map((r) => ({ ...r }));
      return this._ok(rows);
    }

    if (/^INSERT INTO presentation_submissions\b/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.presentation_submissions++;
      this.tables.presentation_submissions.push({
        id,
        presentation_id: Number(params[0]),
        user_id: String(params[1]),
        display_name: String(params[2] ?? ''),
        seat_number: params[3] === null || params[3] === undefined ? null : Number(params[3]),
        group_label: String(params[4] ?? ''),
        members_text: String(params[5] ?? ''),
        title: String(params[6] ?? ''),
        note: String(params[7] ?? ''),
        submission_type: String(params[8]),
        link_url: String(params[9] ?? ''),
        file_name: String(params[10] ?? ''),
        file_mime: String(params[11] ?? ''),
        file_size: Number(params[12] ?? 0),
        chunk_count: Number(params[13] ?? 0),
        file_cleared: 0,
        presented: 0,
        presented_order: null,
        created_at: nowIso,
        updated_at: nowIso,
      });
      return this._ok([], 1, id);
    }

    if (/^UPDATE presentation_submissions SET display_name = \?.*file_cleared = \?, updated_at = \? WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[14]);
      const found = this.tables.presentation_submissions.find((s) => s.id === subId);
      if (!found) return this._ok([], 0);
      found.display_name = String(params[0] ?? '');
      found.seat_number = params[1] === null || params[1] === undefined ? null : Number(params[1]);
      found.group_label = String(params[2] ?? '');
      found.members_text = String(params[3] ?? '');
      found.title = String(params[4] ?? '');
      found.note = String(params[5] ?? '');
      found.submission_type = String(params[6]);
      found.link_url = String(params[7] ?? '');
      found.file_name = String(params[8] ?? '');
      found.file_mime = String(params[9] ?? '');
      found.file_size = Number(params[10] ?? 0);
      found.chunk_count = Number(params[11] ?? 0);
      found.file_cleared = Number(params[12] ?? 0);
      found.updated_at = String(params[13] ?? nowIso);
      return this._ok([], 1);
    }

    if (/^UPDATE presentation_submissions SET display_name = \?/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[12]);
      const found = this.tables.presentation_submissions.find((s) => s.id === subId);
      if (!found) return this._ok([], 0);
      found.display_name = String(params[0] ?? '');
      found.seat_number = params[1] === null || params[1] === undefined ? null : Number(params[1]);
      found.group_label = String(params[2] ?? '');
      found.members_text = String(params[3] ?? '');
      found.title = String(params[4] ?? '');
      found.note = String(params[5] ?? '');
      found.submission_type = String(params[6]);
      found.link_url = String(params[7] ?? '');
      found.file_name = String(params[8] ?? '');
      found.file_mime = String(params[9] ?? '');
      found.file_size = Number(params[10] ?? 0);
      found.chunk_count = Number(params[11] ?? 0);
      found.file_cleared = 0;
      found.updated_at = nowIso;
      return this._ok([], 1);
    }

    if (/^UPDATE presentation_submissions SET presented = \?/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[6]);
      const presId = Number(params[7]);
      const found = this.tables.presentation_submissions.find(
        (s) => s.id === subId && s.presentation_id === presId
      );
      if (!found) return this._ok([], 0);
      found.presented = Number(params[0]);
      found.presented_order = params[1] === null || params[1] === undefined ? null : Number(params[1]);
      found.group_label = String(params[2] ?? '');
      found.members_text = String(params[3] ?? '');
      found.title = String(params[4] ?? '');
      found.note = String(params[5] ?? '');
      found.updated_at = nowIso;
      return this._ok([], 1);
    }

    if (/^UPDATE presentation_submissions SET chunk_count = 0/i.test(sql)) {
      this.writes += 1;
      const presId = Number(params[0]);
      let changes = 0;
      for (const s of this.tables.presentation_submissions) {
        if (s.presentation_id === presId && s.submission_type === 'file') {
          s.chunk_count = 0;
          s.file_cleared = 1;
          s.updated_at = nowIso;
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    if (/^DELETE FROM presentation_submissions WHERE presentation_id = \?$/i.test(sql)) {
      this.writes += 1;
      const presId = Number(params[0]);
      const before = this.tables.presentation_submissions.length;
      this.tables.presentation_submissions = this.tables.presentation_submissions.filter(
        (s) => s.presentation_id !== presId
      );
      return this._ok([], before - this.tables.presentation_submissions.length);
    }

    if (/^DELETE FROM presentation_submissions WHERE id = \? AND presentation_id = \?$/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[0]);
      const presId = Number(params[1]);
      const before = this.tables.presentation_submissions.length;
      this.tables.presentation_submissions = this.tables.presentation_submissions.filter(
        (s) => !(s.id === subId && s.presentation_id === presId)
      );
      return this._ok([], before - this.tables.presentation_submissions.length);
    }

    if (/^DELETE FROM presentation_submissions WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[0]);
      const before = this.tables.presentation_submissions.length;
      this.tables.presentation_submissions = this.tables.presentation_submissions.filter(
        (s) => s.id !== subId
      );
      return this._ok([], before - this.tables.presentation_submissions.length);
    }

    if (/^DELETE FROM presentation_file_chunks WHERE submission_id IN \(SELECT id FROM presentation_submissions WHERE presentation_id = \?\)$/i.test(sql)) {
      this.writes += 1;
      const presId = Number(params[0]);
      const subIds = new Set(
        this.tables.presentation_submissions
          .filter((s) => s.presentation_id === presId)
          .map((s) => s.id)
      );
      const before = this.tables.presentation_file_chunks.length;
      this.tables.presentation_file_chunks = this.tables.presentation_file_chunks.filter(
        (c) => !subIds.has(c.submission_id)
      );
      return this._ok([], before - this.tables.presentation_file_chunks.length);
    }

    if (/^DELETE FROM presentation_file_chunks WHERE submission_id = \? AND chunk_index >= 0$/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[0]);
      const before = this.tables.presentation_file_chunks.length;
      this.tables.presentation_file_chunks = this.tables.presentation_file_chunks.filter(
        (c) => !(c.submission_id === subId && c.chunk_index >= 0)
      );
      return this._ok([], before - this.tables.presentation_file_chunks.length);
    }

    if (/^DELETE FROM presentation_file_chunks WHERE submission_id = \? AND chunk_index >= \? AND chunk_index <= \?$/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[0]);
      const minIdx = Number(params[1]);
      const maxIdx = Number(params[2]);
      const before = this.tables.presentation_file_chunks.length;
      this.tables.presentation_file_chunks = this.tables.presentation_file_chunks.filter(
        (c) => !(c.submission_id === subId && c.chunk_index >= minIdx && c.chunk_index <= maxIdx)
      );
      return this._ok([], before - this.tables.presentation_file_chunks.length);
    }

    if (/^UPDATE presentation_file_chunks SET chunk_index = -chunk_index - \? WHERE submission_id = \? AND chunk_index >= 0$/i.test(sql)) {
      this.writes += 1;
      const base = Number(params[0]);
      const subId = Number(params[1]);
      let changes = 0;
      for (const c of this.tables.presentation_file_chunks) {
        if (c.submission_id === subId && c.chunk_index >= 0) {
          c.chunk_index = -c.chunk_index - base;
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    if (/^UPDATE presentation_file_chunks SET chunk_index = -chunk_index - \? WHERE submission_id = \? AND chunk_index >= \? AND chunk_index <= \?$/i.test(sql)) {
      this.writes += 1;
      const base = Number(params[0]);
      const subId = Number(params[1]);
      const minIdx = Number(params[2]);
      const maxIdx = Number(params[3]);
      let changes = 0;
      for (const c of this.tables.presentation_file_chunks) {
        if (c.submission_id === subId && c.chunk_index >= minIdx && c.chunk_index <= maxIdx) {
          c.chunk_index = -c.chunk_index - base;
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    if (/^DELETE FROM presentation_file_chunks WHERE submission_id = \?$/i.test(sql)) {
      this.writes += 1;
      const subId = Number(params[0]);
      const before = this.tables.presentation_file_chunks.length;
      this.tables.presentation_file_chunks = this.tables.presentation_file_chunks.filter(
        (c) => c.submission_id !== subId
      );
      return this._ok([], before - this.tables.presentation_file_chunks.length);
    }

    if (/^INSERT INTO presentation_file_chunks \(submission_id, chunk_index, data\) VALUES/i.test(sql)) {
      this.writes += 1;
      this.tables.presentation_file_chunks.push({
        submission_id: Number(params[0]),
        chunk_index: Number(params[1]),
        data: String(params[2] ?? ''),
      });
      return this._ok([], 1);
    }

    if (/^SELECT chunk_index, data FROM presentation_file_chunks WHERE submission_id = \? AND chunk_index >= \? AND chunk_index < \? ORDER BY chunk_index ASC$/i.test(sql)) {
      this.reads += 1;
      const subId = Number(params[0]);
      const start = Number(params[1]);
      const end = Number(params[2]);
      const rows = this.tables.presentation_file_chunks
        .filter((c) => c.submission_id === subId && c.chunk_index >= start && c.chunk_index < end)
        .sort((a, b) => a.chunk_index - b.chunk_index)
        .map((r) => ({ chunk_index: r.chunk_index, data: r.data }));
      return this._ok(rows);
    }

    // --- QUICK SLIDES ---
    if (/^SELECT COALESCE\(SUM\(CASE WHEN submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0 THEN file_size ELSE 0 END\), 0\) AS used_bytes.*FROM quick_slides$/i.test(sql)) {
      this.reads += 1;
      let usedBytes = 0;
      let fileCount = 0;
      let chunkCount = 0;
      for (const s of this.tables.quick_slides) {
        if (s.submission_type === 'file' && s.file_cleared === 0) {
          chunkCount += s.chunk_count;
          if (s.chunk_count > 0) {
            usedBytes += s.file_size;
            fileCount += 1;
          }
        }
      }
      return this._ok([{ used_bytes: usedBytes, file_count: fileCount, chunk_count: chunkCount }]);
    }

    if (/^SELECT \* FROM quick_slides WHERE user_id = \? ORDER BY created_at ASC, id ASC$/i.test(sql)) {
      this.reads += 1;
      const uid = String(params[0]);
      const rows = this.tables.quick_slides
        .filter((s) => s.user_id === uid)
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
        .map((r) => ({ ...r }));
      return this._ok(rows);
    }

    if (/^SELECT \* FROM quick_slides ORDER BY created_at ASC, id ASC$/i.test(sql)) {
      this.reads += 1;
      const rows = [...this.tables.quick_slides]
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
        .map((r) => ({ ...r }));
      return this._ok(rows);
    }

    if (/^SELECT \* FROM quick_slides WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.quick_slides.find((s) => s.id === id);
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^SELECT id FROM quick_slides WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.quick_slides.find((s) => s.id === id);
      return this._ok(found ? [{ id: found.id }] : []);
    }

    if (/^SELECT chunk_count FROM quick_slides WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.quick_slides.find((s) => s.id === id);
      return this._ok(found ? [{ chunk_count: found.chunk_count }] : []);
    }

    if (/^SELECT COUNT\(\*\) AS file_count, COALESCE\(SUM\(file_size\), 0\) AS used_bytes FROM quick_slides WHERE submission_type = 'file' AND file_cleared = 0 AND chunk_count > 0$/i.test(sql)) {
      this.reads += 1;
      let fileCount = 0;
      let usedBytes = 0;
      for (const s of this.tables.quick_slides) {
        if (s.submission_type === 'file' && s.file_cleared === 0 && s.chunk_count > 0) {
          fileCount += 1;
          usedBytes += s.file_size;
        }
      }
      return this._ok([{ file_count: fileCount, used_bytes: usedBytes }]);
    }

    if (/^INSERT INTO quick_slides \(user_id, display_name/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.quick_slides++;
      this.tables.quick_slides.push({
        id,
        user_id: String(params[0]),
        display_name: String(params[1] ?? ''),
        seat_number: params[2] === null || params[2] === undefined ? null : Number(params[2]),
        title: String(params[3] ?? ''),
        note: String(params[4] ?? ''),
        submission_type: String(params[5] ?? 'file'),
        link_url: String(params[6] ?? ''),
        file_name: String(params[7] ?? ''),
        file_mime: String(params[8] ?? ''),
        file_size: Number(params[9] ?? 0),
        chunk_count: Number(params[10] ?? 0),
        file_cleared: 0,
        presented: 0,
        created_at: nowIso,
        updated_at: nowIso,
      });
      return this._ok([], 1, id);
    }

    if (/^UPDATE quick_slides SET file_size = \?, chunk_count = \?/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[2]);
      const found = this.tables.quick_slides.find((s) => s.id === id);
      if (!found) return this._ok([], 0);
      found.file_size = Number(params[0] ?? 0);
      found.chunk_count = Number(params[1] ?? 0);
      found.updated_at = nowIso;
      return this._ok([], 1);
    }

    if (/^UPDATE quick_slides SET presented = \?/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[3]);
      const found = this.tables.quick_slides.find((s) => s.id === id);
      if (!found) return this._ok([], 0);
      found.presented = Number(params[0]);
      found.title = String(params[1] ?? '');
      found.note = String(params[2] ?? '');
      found.updated_at = nowIso;
      return this._ok([], 1);
    }

    if (/^UPDATE quick_slides SET chunk_count = 0/i.test(sql)) {
      this.writes += 1;
      let changes = 0;
      for (const s of this.tables.quick_slides) {
        if (s.submission_type === 'file') {
          s.chunk_count = 0;
          s.file_cleared = 1;
          s.updated_at = nowIso;
          changes += 1;
        }
      }
      return this._ok([], changes);
    }

    if (/^DELETE FROM quick_slides WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[0]);
      const before = this.tables.quick_slides.length;
      this.tables.quick_slides = this.tables.quick_slides.filter((s) => s.id !== id);
      return this._ok([], before - this.tables.quick_slides.length);
    }

    if (/^DELETE FROM quick_slide_chunks$/i.test(sql)) {
      this.writes += 1;
      const before = this.tables.quick_slide_chunks.length;
      this.tables.quick_slide_chunks = [];
      return this._ok([], before);
    }

    if (/^DELETE FROM quick_slide_chunks WHERE slide_id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[0]);
      const before = this.tables.quick_slide_chunks.length;
      this.tables.quick_slide_chunks = this.tables.quick_slide_chunks.filter((c) => c.slide_id !== id);
      return this._ok([], before - this.tables.quick_slide_chunks.length);
    }

    if (/^INSERT INTO quick_slide_chunks \(slide_id, chunk_index, data\) VALUES/i.test(sql)) {
      this.writes += 1;
      this.tables.quick_slide_chunks.push({
        slide_id: Number(params[0]),
        chunk_index: Number(params[1]),
        data: String(params[2] ?? ''),
      });
      return this._ok([], 1);
    }

    if (/^SELECT chunk_index, data FROM quick_slide_chunks WHERE slide_id = \? AND chunk_index >= \? AND chunk_index < \? ORDER BY chunk_index ASC$/i.test(sql)) {
      this.reads += 1;
      const slideId = Number(params[0]);
      const start = Number(params[1]);
      const end = Number(params[2]);
      const rows = this.tables.quick_slide_chunks
        .filter((c) => c.slide_id === slideId && c.chunk_index >= start && c.chunk_index < end)
        .sort((a, b) => a.chunk_index - b.chunk_index)
        .map((r) => ({ chunk_index: r.chunk_index, data: r.data }));
      return this._ok(rows);
    }

    // --- CLASSROOM ACCESS KEYS ---
    if (/^INSERT INTO classroom_access_keys \(key_hash, key_hint, label, created_by_user_id, expires_at/i.test(sql)) {
      this.writes += 1;
      const id = this.autoInc.classroom_access_keys++;
      this.tables.classroom_access_keys.push({
        id,
        key_hash: String(params[0]),
        key_hint: String(params[1] ?? ''),
        label: String(params[2] ?? ''),
        created_by_user_id: String(params[3] ?? ''),
        expires_at: Number(params[4]),
        revoked_at: null,
        last_used_at: null,
        created_at: nowIso,
      });
      return this._ok([], 1, id);
    }

    if (/^SELECT \* FROM classroom_access_keys WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.classroom_access_keys.find((k) => k.id === id);
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^SELECT id FROM classroom_access_keys WHERE id = \?$/i.test(sql)) {
      this.reads += 1;
      const id = Number(params[0]);
      const found = this.tables.classroom_access_keys.find((k) => k.id === id);
      return this._ok(found ? [{ id: found.id }] : []);
    }

    if (/^SELECT \* FROM classroom_access_keys ORDER BY id DESC LIMIT \?$/i.test(sql)) {
      this.reads += 1;
      const limit = Number(params[0] ?? 20);
      const rows = [...this.tables.classroom_access_keys]
        .sort((a, b) => b.id - a.id)
        .slice(0, limit)
        .map((r) => ({ ...r }));
      return this._ok(rows);
    }

    if (/^SELECT \* FROM classroom_access_keys WHERE key_hash = \? AND revoked_at IS NULL AND expires_at > \?$/i.test(sql)) {
      this.reads += 1;
      const hash = String(params[0]);
      const nowMs = Number(params[1]);
      const found = this.tables.classroom_access_keys.find(
        (k) => k.key_hash === hash && k.revoked_at === null && k.expires_at > nowMs
      );
      return this._ok(found ? [{ ...found }] : []);
    }

    if (/^UPDATE classroom_access_keys SET last_used_at = \? WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[1]);
      const found = this.tables.classroom_access_keys.find((k) => k.id === id);
      if (!found) return this._ok([], 0);
      found.last_used_at = Number(params[0]);
      return this._ok([], 1);
    }

    if (/^UPDATE classroom_access_keys SET revoked_at = COALESCE\(revoked_at, \?\) WHERE id = \?$/i.test(sql)) {
      this.writes += 1;
      const id = Number(params[1]);
      const found = this.tables.classroom_access_keys.find((k) => k.id === id);
      if (!found) return this._ok([], 0);
      if (found.revoked_at === null) found.revoked_at = Number(params[0]);
      return this._ok([], 1);
    }

    if (/^DELETE FROM classroom_access_keys WHERE revoked_at IS NOT NULL AND revoked_at < \?$/i.test(sql)) {
      this.writes += 1;
      const revCutoff = Number(params[0]);
      const before = this.tables.classroom_access_keys.length;
      this.tables.classroom_access_keys = this.tables.classroom_access_keys.filter(
        (k) => !(k.revoked_at !== null && k.revoked_at < revCutoff)
      );
      return this._ok([], before - this.tables.classroom_access_keys.length);
    }

    if (/^DELETE FROM classroom_access_keys WHERE expires_at < \?$/i.test(sql)) {
      this.writes += 1;
      const expCutoff = Number(params[0]);
      const before = this.tables.classroom_access_keys.length;
      this.tables.classroom_access_keys = this.tables.classroom_access_keys.filter(
        (k) => !(k.expires_at < expCutoff)
      );
      return this._ok([], before - this.tables.classroom_access_keys.length);
    }

    if (/^DELETE FROM classroom_access_keys WHERE \(revoked_at IS NOT NULL AND revoked_at < \?\) OR expires_at < \?$/i.test(sql)) {
      this.writes += 1;
      const revCutoff = Number(params[0]);
      const expCutoff = Number(params[1]);
      const before = this.tables.classroom_access_keys.length;
      this.tables.classroom_access_keys = this.tables.classroom_access_keys.filter(
        (k) => !((k.revoked_at !== null && k.revoked_at < revCutoff) || k.expires_at < expCutoff)
      );
      return this._ok([], before - this.tables.classroom_access_keys.length);
    }

    throw new Error(`Unsupported mock D1 SQL: ${sql}`);
  }
}
