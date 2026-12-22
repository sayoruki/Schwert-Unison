import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteLibraryRepository } from '../src/storage/sqlite/SqliteLibraryRepository.ts';

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tempDirs: string[] = [];
const openRepos: SqliteLibraryRepository[] = [];

function makeTempDir(prefix = 'rpg-u06-mutex-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (openRepos.length > 0) {
    try {
      openRepos.pop()?.close();
    } catch {
      // Ignore close errors on repositories that failed to open
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('U-06 Remediation — Transaction Mutex Initialization-Failure Cleanup', () => {
  it('1 & 2: returns StorageResult error on ensureOpen() failure and releases mutex so a later transaction on the same repository succeeds', async () => {
    const dir = makeTempDir();
    // Place a regular file where the DB parent directory needs to be created,
    // deterministically forcing fs.mkdirSync inside ensureOpen() to throw.
    const blockerPath = path.join(dir, 'db-parent');
    fs.writeFileSync(blockerPath, 'not-a-directory');
    const sqlitePath = path.join(blockerPath, 'library.db');

    const repo = new SqliteLibraryRepository(sqlitePath);
    openRepos.push(repo);

    const failed = await withTimeout(
      repo.runInTransaction(async () => 'should-not-run'),
      'initial failing transaction',
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.code).toBe('TRANSACTION_FAILED');
    }

    // Remove failure condition; next transaction on the exact same repository and path must proceed
    fs.unlinkSync(blockerPath);
    const recovered = await withTimeout(
      repo.runInTransaction(async () => 'recovered-ok'),
      'subsequent transaction after recovery',
    );
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      expect(recovered.value).toBe('recovered-ok');
    }
    expect(repo.getSchemaVersion()).toBe(1);
  });

  it('3: does not permanently block a second repository instance using the same path when the first fails initialization', async () => {
    const dir = makeTempDir();
    const blockerPath = path.join(dir, 'shared-parent');
    fs.writeFileSync(blockerPath, 'blocker');
    const sqlitePath = path.join(blockerPath, 'library.db');

    const repo1 = new SqliteLibraryRepository(sqlitePath);
    const repo2 = new SqliteLibraryRepository(sqlitePath);
    openRepos.push(repo1, repo2);

    // Queue two failing transactions concurrently across repo1 and repo2; neither may hang
    const [res1, res2] = await withTimeout(
      Promise.all([
        repo1.runInTransaction(async () => 'r1'),
        repo2.runInTransaction(async () => 'r2'),
      ]),
      'concurrent failing init transactions across repo1 and repo2',
    );
    expect(res1.ok).toBe(false);
    expect(res2.ok).toBe(false);
    if (!res1.ok) expect(res1.error.code).toBe('TRANSACTION_FAILED');
    if (!res2.ok) expect(res2.error.code).toBe('TRANSACTION_FAILED');

    // Clear the blocker and verify repo2 immediately runs and commits normally
    fs.unlinkSync(blockerPath);
    const repo2Recovered = await withTimeout(
      repo2.runInTransaction(async () => 'repo2-ok'),
      'repo2 recovery transaction',
    );
    expect(repo2Recovered.ok).toBe(true);
    if (repo2Recovered.ok) {
      expect(repo2Recovered.value).toBe('repo2-ok');
    }
    expect(repo2.getSchemaVersion()).toBe(1);
  });

  it('releases mutex when ensureOpen() throws due to a corrupted non-SQLite database file', async () => {
    const dir = makeTempDir();
    const sqlitePath = path.join(dir, 'library.db');
    fs.writeFileSync(sqlitePath, 'corrupted-not-a-sqlite-database');

    const repo1 = new SqliteLibraryRepository(sqlitePath);
    const repo2 = new SqliteLibraryRepository(sqlitePath);
    openRepos.push(repo1, repo2);

    const failed = await withTimeout(
      repo1.runInTransaction(async () => 'never'),
      'corrupt db init failure',
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.code).toBe('TRANSACTION_FAILED');
    }

    // Replace corrupted file with absent path so SQLite initializes a fresh DB cleanly
    fs.unlinkSync(sqlitePath);
    const recovered = await withTimeout(
      repo2.runInTransaction(async () => 'fresh-ok'),
      'repo2 after corrupt db removed',
    );
    expect(recovered.ok).toBe(true);
    if (recovered.ok) {
      expect(recovered.value).toBe('fresh-ok');
    }
  });

  it('4: preserves strict FIFO serialization and safe mutex-map cleanup when multiple transactions are queued across instances', async () => {
    const dir = makeTempDir();
    const sqlitePath = path.join(dir, 'library.db');
    const repo1 = new SqliteLibraryRepository(sqlitePath);
    const repo2 = new SqliteLibraryRepository(sqlitePath);
    const repo3 = new SqliteLibraryRepository(sqlitePath);
    openRepos.push(repo1, repo2, repo3);

    const events: string[] = [];
    const tx1Entered = createDeferred();
    const releaseTx1 = createDeferred();
    const tx2Entered = createDeferred();
    const releaseTx2 = createDeferred();

    // Enqueue 3 transactions simultaneously across 3 separate repository instances sharing sqlitePath
    const p1 = repo1.runInTransaction(async () => {
      events.push('tx1-enter');
      tx1Entered.resolve();
      await releaseTx1.promise;
      events.push('tx1-exit');
      return 1;
    });

    await withTimeout(tx1Entered.promise, 'tx1 to enter');

    const p2 = repo2.runInTransaction(async () => {
      events.push('tx2-enter');
      tx2Entered.resolve();
      await releaseTx2.promise;
      events.push('tx2-exit');
      return 2;
    });

    const p3 = repo3.runInTransaction(async () => {
      events.push('tx3-enter');
      events.push('tx3-exit');
      return 3;
    });

    // Neither tx2 nor tx3 may enter while tx1 holds the path mutex
    expect(events).toEqual(['tx1-enter']);

    releaseTx1.resolve();
    await withTimeout(tx2Entered.promise, 'tx2 to enter after tx1 exits');

    // tx1 finishing must NOT delete the map entry owned by tx2/tx3; tx3 must wait for tx2
    expect(events).toEqual(['tx1-enter', 'tx1-exit', 'tx2-enter']);

    releaseTx2.resolve();
    const [r1, r2, r3] = await withTimeout(Promise.all([p1, p2, p3]), 'all queued transactions');
    expect(r1).toEqual({ ok: true, value: 1 });
    expect(r2).toEqual({ ok: true, value: 2 });
    expect(r3).toEqual({ ok: true, value: 3 });
    expect(events).toEqual([
      'tx1-enter',
      'tx1-exit',
      'tx2-enter',
      'tx2-exit',
      'tx3-enter',
      'tx3-exit',
    ]);

    // Queue is drained cleanly; subsequent transaction still succeeds
    const followUp = await withTimeout(
      repo1.runInTransaction(async () => 'after-drain'),
      'follow-up after queue drain',
    );
    expect(followUp).toEqual({ ok: true, value: 'after-drain' });
  });

  it('releases mutex cleanly when repo1 fails ensureOpen() while repo2 and repo3 are already queued behind it', async () => {
    const dir = makeTempDir();
    const sqlitePath = path.join(dir, 'library.db');
    const repo0 = new SqliteLibraryRepository(sqlitePath);
    const repo1 = new SqliteLibraryRepository(sqlitePath);
    const repo2 = new SqliteLibraryRepository(sqlitePath);
    const repo3 = new SqliteLibraryRepository(sqlitePath);
    openRepos.push(repo0, repo1, repo2, repo3);

    const tx0Entered = createDeferred();
    const releaseTx0 = createDeferred();
    const tx2Entered = createDeferred();
    const releaseTx2 = createDeferred();
    const events: string[] = [];

    const origEnsureOpen = (repo1 as unknown as { ensureOpen: () => unknown }).ensureOpen.bind(repo1);
    let shouldFail = true;
    (repo1 as unknown as { ensureOpen: () => unknown }).ensureOpen = () => {
      if (shouldFail) {
        shouldFail = false;
        events.push('repo1-ensureOpen-throw');
        throw new Error('simulated migration failure during ensureOpen');
      }
      return origEnsureOpen();
    };

    const p0 = repo0.runInTransaction(async () => {
      events.push('tx0-enter');
      tx0Entered.resolve();
      await releaseTx0.promise;
      events.push('tx0-exit');
      return 'tx0-ok';
    });

    await withTimeout(tx0Entered.promise, 'tx0 to enter');

    // Queue repo1 (will throw in ensureOpen), repo2, and repo3 while tx0 holds the lock
    const p1 = repo1.runInTransaction(async () => {
      events.push('tx1-should-not-run');
      return 'never';
    });
    const p2 = repo2.runInTransaction(async () => {
      events.push('tx2-enter');
      tx2Entered.resolve();
      await releaseTx2.promise;
      events.push('tx2-exit');
      return 'tx2-ok';
    });
    const p3 = repo3.runInTransaction(async () => {
      events.push('tx3-enter');
      events.push('tx3-exit');
      return 'tx3-ok';
    });

    releaseTx0.resolve();
    const r1 = await withTimeout(p1, 'repo1 failing init');
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.error.code).toBe('TRANSACTION_FAILED');
      expect(r1.error.message).toContain('simulated migration failure');
    }

    // repo2 must be unblocked immediately after repo1 fails, and repo3 must still wait behind repo2
    await withTimeout(tx2Entered.promise, 'repo2 to enter after repo1 init failure');
    expect(events).toEqual(['tx0-enter', 'tx0-exit', 'repo1-ensureOpen-throw', 'tx2-enter']);

    releaseTx2.resolve();
    const [r0, r2, r3] = await withTimeout(Promise.all([p0, p2, p3]), 'all remaining queued txs');
    expect(r0).toEqual({ ok: true, value: 'tx0-ok' });
    expect(r2).toEqual({ ok: true, value: 'tx2-ok' });
    expect(r3).toEqual({ ok: true, value: 'tx3-ok' });
    expect(events).toEqual([
      'tx0-enter',
      'tx0-exit',
      'repo1-ensureOpen-throw',
      'tx2-enter',
      'tx2-exit',
      'tx3-enter',
      'tx3-exit',
    ]);

    // repo1 itself recovers on a subsequent transaction
    const r1Retry = await withTimeout(
      repo1.runInTransaction(async () => 'repo1-recovered'),
      'repo1 retry after simulated failure',
    );
    expect(r1Retry).toEqual({ ok: true, value: 'repo1-recovered' });
  });
});
