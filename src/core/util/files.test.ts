import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LineAppender,
  readJsonLines,
  redact,
  renameReplacing,
  secretsEqual,
  writeFileAtomic,
  writeNewPrivateFile,
} from './index';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'agc-util-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('file utilities', () => {
  it('writes atomically and leaves no temp files', async () => {
    const file = join(dir, 'sub', 'a.json');
    await writeFileAtomic(file, '{"a":1}');
    await writeFileAtomic(file, '{"a":2}');
    expect(await fs.readFile(file, 'utf8')).toBe('{"a":2}');
    expect(await fs.readdir(join(dir, 'sub'))).toEqual(['a.json']);
  });

  it('creates private files exclusively', async () => {
    const file = join(dir, 'secret');
    await writeNewPrivateFile(file, 'x');
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    await expect(writeNewPrivateFile(file, 'y')).rejects.toThrow();
    expect(await fs.readFile(file, 'utf8')).toBe('x');
  });

  it('appends lines in order and drops a torn final line on read', async () => {
    const file = join(dir, 'log.jsonl');
    const appender = new LineAppender(file);
    await Promise.all([1, 2, 3, 4, 5].map((n) => appender.append(JSON.stringify({ n }))));
    await fs.appendFile(file, '{"n":6');
    const { values, badLines } = await readJsonLines(file);
    expect(values).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }]);
    expect(badLines).toBe(1);
    await expect(appender.append('a\nb')).rejects.toThrow();
    expect((await readJsonLines(join(dir, 'missing.jsonl'))).values).toEqual([]);
  });

  it('redacts tokens and addresses, and compares secrets', () => {
    const text = redact(
      'key sk-ant-abc123456789 mail someone@example.com auth Bearer abcdefghijkl',
    );
    expect(text).not.toMatch(/sk-ant-abc|someone@|abcdefghijkl/);
    expect(secretsEqual('a', 'a')).toBe(true);
    expect(secretsEqual('a', 'b')).toBe(false);
  });
});

describe('renameReplacing', () => {
  const busy = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM'), { code: 'EPERM' });

  it('retries a rename that Windows refuses while the target is open, then replaces it', async () => {
    const from = join(dir, 'new');
    const to = join(dir, 'target');
    await fs.writeFile(from, 'new');
    await fs.writeFile(to, 'old');
    const rename = fs.rename.bind(fs);
    const spy = vi
      .spyOn(fs, 'rename')
      .mockRejectedValueOnce(busy())
      .mockRejectedValueOnce(busy())
      .mockImplementation(rename);
    await renameReplacing(from, to, 'win32');
    expect(spy).toHaveBeenCalledTimes(3);
    expect(await fs.readFile(to, 'utf8')).toBe('new');
  });

  it('gives up after its retries, and fails at once elsewhere or for another error', async () => {
    const spy = vi.spyOn(fs, 'rename').mockRejectedValue(busy());
    await expect(renameReplacing('a', 'b', 'win32')).rejects.toThrow('EPERM');
    expect(spy).toHaveBeenCalledTimes(10);
    spy.mockClear();
    await expect(renameReplacing('a', 'b', 'linux')).rejects.toThrow('EPERM');
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    spy.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    await expect(renameReplacing('a', 'b', 'win32')).rejects.toThrow('ENOENT');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
