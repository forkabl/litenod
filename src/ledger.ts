import { DurableObject } from "cloudflare:workers";
import { type ConnectionCheck, checkConnection } from "./connection";
import {
  type Answers,
  type ApprovalRecord,
  checkLabel,
  checkLogin,
  fail,
  isKey,
  LIMITS,
  type Outcome,
  ok,
  type Person,
  type Result,
} from "./contracts";

type PersonRow = Person & { key_hash: string };
type RequestRow = Omit<ApprovalRecord, "answers"> & { answers: string };

const PERSON_COLUMNS = "id, label, github_login, created_at, last_used_at";
const REQUEST_SELECT = `SELECT requests.id, requests.person_id, people.label AS person_label, people.github_login,
  requests.pr, requests.head_sha, requests.answers, requests.outcome, requests.detail, requests.review_url, requests.created_at
  FROM requests JOIN people ON people.id = requests.person_id`;
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
async function keyHash(key: string): Promise<string> {
  return hex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(key))),
  );
}
const toRecord = (row: RequestRow): ApprovalRecord => ({
  ...row,
  answers: JSON.parse(row.answers) as Answers,
});

// Single instance (idFromName("ledger")). Holds the people with links and the
// audit log of approval requests. Stores only SHA-256 of keys. Revoked people
// stay in the table so their requests remain attributable.
export class Ledger extends DurableObject<Env> {
  private pendingConnectionCheck: Promise<ConnectionCheck> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.transactionSync(() => {
        const sql = ctx.storage.sql;
        sql.exec(
          "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)",
        );
        const version =
          sql
            .exec<{ version: number }>(
              "SELECT MAX(version) AS version FROM schema_migrations",
            )
            .one().version ?? 0;
        if (version < 1) {
          sql.exec(
            "CREATE TABLE people (id TEXT PRIMARY KEY, label TEXT NOT NULL, github_login TEXT NOT NULL, key_hash TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)",
          );
          sql.exec(
            "CREATE UNIQUE INDEX active_logins ON people (github_login COLLATE NOCASE) WHERE revoked_at IS NULL",
          );
          sql.exec(
            "CREATE TABLE requests (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id TEXT NOT NULL, pr TEXT NOT NULL, head_sha TEXT NOT NULL, answers TEXT NOT NULL, outcome TEXT NOT NULL, detail TEXT NOT NULL, review_url TEXT, created_at TEXT NOT NULL)",
          );
          sql.exec(
            "CREATE INDEX requests_by_person ON requests (person_id, id)",
          );
          sql.exec("INSERT INTO schema_migrations (version) VALUES (1)");
        }
        if (version < 2) {
          // Keys are found by their hash. Version 1 keys embedded the person id
          // and are no longer accepted, so their people are revoked.
          sql.exec(
            "UPDATE people SET revoked_at = ? WHERE revoked_at IS NULL",
            new Date().toISOString(),
          );
          sql.exec("CREATE UNIQUE INDEX people_by_key ON people (key_hash)");
          sql.exec("INSERT INTO schema_migrations (version) VALUES (2)");
        }
      });
    });
  }

  async connection(): Promise<ConnectionCheck | null> {
    return (
      (await this.ctx.storage.get<ConnectionCheck>("connection-check")) ?? null
    );
  }

  /** Concurrent clicks share one probe without blocking people or approvals. */
  async checkConnection(): Promise<ConnectionCheck> {
    if (this.pendingConnectionCheck) return this.pendingConnectionCheck;
    const pending = this.runConnectionCheck();
    this.pendingConnectionCheck = pending;
    try {
      return await pending;
    } finally {
      this.pendingConnectionCheck = null;
    }
  }

  private async runConnectionCheck(): Promise<ConnectionCheck> {
    const result = await checkConnection(this.env);
    await this.ctx.storage.put("connection-check", result);
    return result;
  }

  /** Resolves an active person from their link key. */
  async authorize(key: string): Promise<Result<Person>> {
    if (!isKey(key)) return fail("NOT_FOUND", "Unknown or revoked link");
    // Hash before reading the row so revocation cannot race an asynchronous digest.
    // Looking up by the hash of a 128-bit random key leaks nothing useful through timing.
    const hash = await keyHash(key);
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql
        .exec<PersonRow>(
          `SELECT ${PERSON_COLUMNS}, key_hash FROM people WHERE key_hash = ? AND revoked_at IS NULL`,
          hash,
        )
        .toArray()[0];
      if (!row) return fail("NOT_FOUND", "Unknown or revoked link");
      const now = Date.now();
      if (
        row.last_used_at === null ||
        now - Date.parse(row.last_used_at) > 60_000
      ) {
        row.last_used_at = new Date(now).toISOString();
        this.ctx.storage.sql.exec(
          "UPDATE people SET last_used_at = ? WHERE id = ?",
          row.last_used_at,
          row.id,
        );
      }
      const { key_hash: _, ...person } = row;
      return ok(person);
    });
  }

  isActive(id: string): boolean {
    return (
      this.ctx.storage.sql
        .exec("SELECT id FROM people WHERE id = ? AND revoked_at IS NULL", id)
        .toArray().length > 0
    );
  }

  listPeople(): Person[] {
    return this.ctx.storage.sql
      .exec<Person>(
        `SELECT ${PERSON_COLUMNS} FROM people WHERE revoked_at IS NULL ORDER BY label COLLATE NOCASE, id`,
      )
      .toArray();
  }

  /** Returns the full key exactly once. Format: ln_<22 base64url characters>, 128 random bits. */
  async createPerson(
    label: string,
    login: string,
  ): Promise<Result<{ person: Person; key: string }>> {
    const validLabel = checkLabel(label);
    if (!validLabel.ok) return validLabel;
    const validLogin = checkLogin(login);
    if (!validLogin.ok) return validLogin;
    const id = hex(crypto.getRandomValues(new Uint8Array(8)));
    const secret = btoa(
      String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const key = `ln_${secret}`;
    const hash = await keyHash(key);
    return this.ctx.storage.transactionSync(() => {
      const taken = this.ctx.storage.sql
        .exec<{ label: string }>(
          "SELECT label FROM people WHERE github_login = ? COLLATE NOCASE AND revoked_at IS NULL",
          validLogin.value,
        )
        .toArray()[0];
      if (taken) {
        return fail(
          "ALREADY_EXISTS",
          `@${validLogin.value} already has a link (${taken.label}). Revoke it first to create a new one.`,
        );
      }
      const person: Person = {
        id,
        label: validLabel.value,
        github_login: validLogin.value,
        created_at: new Date().toISOString(),
        last_used_at: null,
      };
      this.ctx.storage.sql.exec(
        "INSERT INTO people (id, label, github_login, key_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        person.id,
        person.label,
        person.github_login,
        hash,
        person.created_at,
      );
      return ok({ person, key });
    });
  }

  revokePerson(id: string): Result<Person> {
    const person = this.ctx.storage.sql
      .exec<Person>(
        `UPDATE people SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL RETURNING ${PERSON_COLUMNS}`,
        new Date().toISOString(),
        id,
      )
      .toArray()[0];
    return person ? ok(person) : fail("NOT_FOUND", "Person not found");
  }

  record(entry: {
    person_id: string;
    pr: string;
    head_sha: string;
    answers: Answers;
    outcome: Outcome;
    detail: string;
    review_url: string | null;
  }): number {
    return this.ctx.storage.sql
      .exec<{ id: number }>(
        "INSERT INTO requests (person_id, pr, head_sha, answers, outcome, detail, review_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
        entry.person_id,
        entry.pr,
        entry.head_sha,
        JSON.stringify(entry.answers),
        entry.outcome,
        entry.detail,
        entry.review_url,
        new Date().toISOString(),
      )
      .one().id;
  }

  /** The most recent requests, optionally for one person. */
  listRequests(personId: string | null = null): ApprovalRecord[] {
    const rows =
      personId === null
        ? this.ctx.storage.sql.exec<RequestRow>(
            `${REQUEST_SELECT} ORDER BY requests.id DESC LIMIT ?`,
            LIMITS.requestsShown,
          )
        : this.ctx.storage.sql.exec<RequestRow>(
            `${REQUEST_SELECT} WHERE requests.person_id = ? ORDER BY requests.id DESC LIMIT ?`,
            personId,
            LIMITS.requestsShown,
          );
    return rows.toArray().map(toRecord);
  }

  getRequest(id: number): Result<ApprovalRecord> {
    const row = this.ctx.storage.sql
      .exec<RequestRow>(`${REQUEST_SELECT} WHERE requests.id = ?`, id)
      .toArray()[0];
    return row ? ok(toRecord(row)) : fail("NOT_FOUND", "Request not found");
  }
}
