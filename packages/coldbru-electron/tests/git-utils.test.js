const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  getCollectionGitRootPath,
  getAheadBehindCount,
  discardChanges,
  getUnstagedFileDiff
} = require('../src/utils/git');

const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coldbru-git-')));

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const makeRepo = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
};

const commitFile = (repo, name, content) => {
  fs.writeFileSync(path.join(repo, name), content);
  git(repo, 'add', name);
  git(repo, 'commit', '-q', '-m', `add ${name}`);
};

afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

describe('getCollectionGitRootPath', () => {
  it('finds the root when the path contains ".git" elsewhere', () => {
    const repo = makeRepo(path.join(tmpRoot, 'me.github.io', 'api'));
    expect(getCollectionGitRootPath(repo)).toBe(repo);
  });

  it('walks up from a nested collection folder', () => {
    const repo = makeRepo(path.join(tmpRoot, 'tools.gitlab', 'repo'));
    const nested = path.join(repo, 'collections', 'users');
    fs.mkdirSync(nested, { recursive: true });
    expect(getCollectionGitRootPath(nested)).toBe(repo);
  });
});

describe('getAheadBehindCount without an upstream', () => {
  it('counts every commit when there is no remote', async () => {
    const repo = makeRepo(path.join(tmpRoot, 'ahead-no-remote'));
    commitFile(repo, 'a.bru', 'a');
    commitFile(repo, 'b.bru', 'b');
    commitFile(repo, 'c.bru', 'c');

    const result = await getAheadBehindCount(repo);
    expect(result.ahead).toBe(3);
    expect(result.aheadCommits).toEqual([]);
  });

  it('counts only commits not on a remote', async () => {
    const remote = path.join(tmpRoot, 'remote.git');
    git(tmpRoot, 'init', '-q', '--bare', remote);
    const repo = makeRepo(path.join(tmpRoot, 'ahead-with-remote'));
    commitFile(repo, 'a.bru', 'a');
    commitFile(repo, 'b.bru', 'b');
    git(repo, 'remote', 'add', 'origin', remote);
    // Push without setting an upstream, so the branch still has no tracking branch
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'fetch', '-q', 'origin');

    expect((await getAheadBehindCount(repo)).ahead).toBe(0);

    commitFile(repo, 'c.bru', 'c');
    expect((await getAheadBehindCount(repo)).ahead).toBe(1);
  });

  it('returns 0 for a repository with no commits', async () => {
    const repo = makeRepo(path.join(tmpRoot, 'ahead-empty'));
    expect((await getAheadBehindCount(repo)).ahead).toBe(0);
  });
});

describe('discardChanges', () => {
  let repo;

  beforeEach(() => {
    repo = makeRepo(fs.mkdtempSync(path.join(tmpRoot, 'discard-')));
    commitFile(repo, 'clean.bru', 'clean');
    commitFile(repo, 'modified.bru', 'original');
  });

  it('does not delete a clean tracked file (stale change list)', async () => {
    const result = await discardChanges(repo, [path.join(repo, 'clean.bru')]);
    expect(fs.readFileSync(path.join(repo, 'clean.bru'), 'utf8')).toBe('clean');
    expect(result).toEqual({ trackedFilesDiscarded: 0, untrackedFilesDeleted: 0 });
  });

  it('restores a modified file and deletes an untracked one', async () => {
    fs.writeFileSync(path.join(repo, 'modified.bru'), 'changed');
    fs.writeFileSync(path.join(repo, 'new.bru'), 'new');

    const result = await discardChanges(repo, [path.join(repo, 'modified.bru'), path.join(repo, 'new.bru')]);

    expect(fs.readFileSync(path.join(repo, 'modified.bru'), 'utf8')).toBe('original');
    expect(fs.existsSync(path.join(repo, 'new.bru'))).toBe(false);
    expect(result).toEqual({ trackedFilesDiscarded: 1, untrackedFilesDeleted: 1 });
  });

  it('restores a file whose name matches a branch', async () => {
    commitFile(repo, 'feature', 'original');
    git(repo, 'branch', 'feature');
    fs.writeFileSync(path.join(repo, 'feature'), 'changed');

    await discardChanges(repo, [path.join(repo, 'feature')]);

    expect(fs.readFileSync(path.join(repo, 'feature'), 'utf8')).toBe('original');
    expect(git(repo, 'branch', '--show-current')).toBe('main');
  });

  it('ignores paths outside the repository', async () => {
    const outside = path.join(tmpRoot, `outside-${Date.now()}.txt`);
    fs.writeFileSync(outside, 'keep me');

    await discardChanges(repo, [outside, path.join(repo, '..', path.basename(outside))]);

    expect(fs.readFileSync(outside, 'utf8')).toBe('keep me');
  });
});

describe('getUnstagedFileDiff for an untracked file', () => {
  it('uses the repo-relative path and the right line count', async () => {
    const repo = makeRepo(path.join(tmpRoot, 'diff-untracked'));
    commitFile(repo, 'existing.bru', 'x');
    fs.mkdirSync(path.join(repo, 'folder'));
    fs.writeFileSync(path.join(repo, 'folder', 'new.bru'), 'line1\nline2\n');

    const diff = await getUnstagedFileDiff(repo, path.join(repo, 'folder', 'new.bru'));

    expect(diff).toContain('diff --git a/folder/new.bru b/folder/new.bru');
    expect(diff).toContain('@@ -0,0 +1,2 @@');
    expect(diff).not.toContain(repo);
  });
});
