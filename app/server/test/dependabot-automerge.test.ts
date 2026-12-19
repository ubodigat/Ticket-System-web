import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// Regeln, nach denen .github/workflows/dependabot-automerge.yml einen Pull Request ohne Zutun uebernimmt.
const { review, run, updates } = createRequire(import.meta.url)('../../../.github/scripts/dependabot-automerge.cjs');

const SHA = 'a'.repeat(40);
const REPO = 'example/ticket-system';
const digest = (char: string) => `@sha256:${char.repeat(64)}`;
const message = (...types: string[]) => `Bump the npm-klein group\n\n---\nupdated-dependencies:\n${types.map((type, index) =>
  `- dependency-name: paket-${index}\n  dependency-version: 1.2.3\n  dependency-type: direct:production\n  update-type: version-update:semver-${type}\n  dependency-group: npm-klein\n`).join('')}...\n\nSigned-off-by: dependabot[bot] <support@github.com>`;
const commit = (login: string, text = '', verified = true, committer = 'web-flow') => ({ author: { login }, committer: { login: committer }, commit: { message: text, verification: { verified } } });
const file = (filename: string, patch?: string, status = 'modified') => ({ filename, patch, status });
const MANIFEST = [file('README.md', '-alt\n+neu'), file('install/install-manifest.sha256', '-alt\n+neu')];
const LOCK = '@@ -1,4 +1,4 @@\n-      "version": "1.2.2",\n+      "version": "1.2.3",\n+      "resolved": "https://registry.npmjs.org/paket/-/paket-1.2.3.tgz",';
const npm = (patch: string | undefined = LOCK, type: string[] = ['minor', 'patch']) => ({
  pull: { number: 7, state: 'open', draft: false, user: { login: 'dependabot[bot]', type: 'Bot' }, base: { ref: 'main' }, head: { sha: SHA, ref: 'dependabot/npm_and_yarn/app/npm-klein', repo: { full_name: REPO } } },
  headSha: SHA, repository: REPO,
  commits: [commit('dependabot[bot]', message(...type)), commit('github-actions[bot]', 'Install-Manifest')],
  files: [file('app/package-lock.json', patch), ...MANIFEST],
});
const docker = (before: string, after: string, name = 'app/docker/Dockerfile') => ({ ...npm(), files: [file(name, `@@ -1 +1 @@\n-${before}\n+${after}`), ...MANIFEST] });

describe('Dependabot: was ohne Zutun uebernommen wird', () => {
  it('kleine npm-Updates und neue Digests desselben Images', () => {
    expect(review(npm())).toEqual([]);
    expect(review(docker(`FROM node:26-trixie-slim${digest('1')} AS build`, `FROM node:26-trixie-slim${digest('2')} AS build`))).toEqual([]);
    expect(review(docker(`FROM mariadb:12.3${digest('1')}`, `FROM mariadb:12.3${digest('2')}`, 'app/docker/mariadb/Dockerfile'))).toEqual([]);
  });

  it('liest alle Updates einer Gruppe, auch mit Windows-Zeilenenden', () => {
    expect(updates(message('minor', 'major').replace(/\n/g, '\r\n')).map((entry: { type: string }) => entry.type)).toEqual(['minor', 'major']);
    expect(updates('ohne Angaben')).toEqual([]);
  });

  it.each<[string, ReturnType<typeof npm>]>([
    ['grosser Versionssprung', npm(LOCK, ['patch', 'major'])],
    ['ohne Angaben zur Art', { ...npm(), commits: [commit('dependabot[bot]', 'Bump')] }],
    ['neues Installationsskript', npm(`${LOCK}\n+      "hasInstallScript": true,`)],
    ['andere Paketquelle', npm('+      "resolved": "https://registry.example.com/paket.tgz",')],
    ['aehnlich lautende Paketquelle', npm('+      "resolved": "https://registry.npmjs.org.example.com/paket.tgz",')],
    ['Paket direkt aus git', npm('+      "resolved": "git+ssh://git@example.com/paket.git",')],
    ['neue Image-Version', docker(`FROM mariadb:12.3${digest('1')}`, `FROM mariadb:13.0${digest('2')}`)],
    ['anderes Image', docker(`FROM node:26${digest('1')}`, `FROM example/node:26${digest('2')}`)],
    ['weitere Zeile im Dockerfile', docker(`FROM node:26${digest('1')}`, `FROM node:26${digest('2')}\n+RUN true`)],
    ['ohne Digest', docker(`FROM node:26${digest('1')}`, 'FROM node:26')],
    ['Workflow geaendert', { ...npm(), files: [...npm().files, file('.github/workflows/ci.yml', '+x')] }],
    ['Programmcode geaendert', { ...npm(), files: [...npm().files, file('app/server/src/index.ts', '+x')] }],
    ['Datei umbenannt', { ...npm(), files: [file('app/package-lock.json', LOCK, 'renamed')] }],
    ['nur Pruefsummen', { ...npm(), files: MANIFEST }],
    ['Commit einer Person', { ...npm(), commits: [...npm().commits, commit('jemand')] }],
    ['unsignierter Commit', { ...npm(), commits: [commit('dependabot[bot]', message('patch'), false)] }],
    ['vorgetaeuschter Urheber', { ...npm(), commits: [commit('dependabot[bot]', message('patch'), true, 'jemand')] }],
    ['erster Commit nicht von Dependabot', { ...npm(), commits: [commit('github-actions[bot]', message('patch'))] }],
    ['Pull Request einer Person', { ...npm(), pull: { ...npm().pull, user: { login: 'jemand', type: 'User' } } }],
    ['fremdes Repository', { ...npm(), repository: 'example/anderes' }],
    ['anderer Zielbranch', { ...npm(), pull: { ...npm().pull, base: { ref: 'release' } } }],
    ['nach der CI geaendert', { ...npm(), headSha: 'b'.repeat(40) }],
  ])('bleibt offen: %s', (_name, input) => { expect(review(input).length).toBeGreaterThan(0); });

  it('bleibt offen, wenn der Unterschied nicht lesbar ist', () => {
    const input = npm();
    input.files[0]!.patch = undefined;
    expect(review(input)).toEqual(['Unterschied zu gross']);
  });
});

describe('Dependabot: Ablauf', () => {
  const setup = (runs: object[], mergeError?: object) => {
    const input = npm();
    const merge = vi.fn(async () => { if (mergeError) throw mergeError; });
    const dispatch = vi.fn(async () => undefined);
    const core = { info: vi.fn(), summary: { addRaw: () => core.summary, addEOL: () => core.summary, write: async () => undefined } } as { info: ReturnType<typeof vi.fn>; summary: Record<string, () => unknown> };
    const github = { rest: {
      pulls: { list: async () => ({ data: [input.pull] }), get: async () => ({ data: input.pull }), listCommits: async () => ({ data: input.commits }), listFiles: async () => ({ data: input.files }), merge },
      actions: { listWorkflowRuns: async () => ({ data: { workflow_runs: runs } }), createWorkflowDispatch: dispatch },
    } };
    return { merge, dispatch, start: () => run({ github, core, context: { repo: { owner: 'example', repo: 'ticket-system' } } }) };
  };
  const ci = (run_number: number, conclusion: string | null, event = 'workflow_dispatch', head_sha = SHA) => ({ run_number, conclusion, event, head_sha, status: conclusion ? 'completed' : 'in_progress' });

  it('uebernimmt genau den geprueften Stand und prueft danach main', async () => {
    const { merge, dispatch, start } = setup([ci(1, 'failure', 'pull_request'), ci(2, 'success')]);
    await start();
    expect(merge).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pull_number: 7, sha: SHA, merge_method: 'squash' }));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workflow_id: 'ci.yml', ref: 'main' }));
  });

  it.each([
    ['ohne CI', []],
    ['CI laeuft noch', [ci(1, 'success'), ci(2, null)]],
    ['letzte CI fehlgeschlagen', [ci(2, 'failure'), ci(1, 'success')]],
    ['CI eines anderen Commits', [ci(1, 'success', 'pull_request', 'b'.repeat(40))]],
    ['CI aus einem anderen Anlass', [ci(1, 'success', 'push')]],
  ])('uebernimmt nichts: %s', async (_name, runs) => {
    const { merge, dispatch, start } = setup(runs);
    await start();
    expect(merge).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('wartet bei einem Konflikt und meldet andere Fehler', async () => {
    const conflict = setup([ci(1, 'success')], { status: 405, message: 'not mergeable' });
    await conflict.start();
    expect(conflict.dispatch).not.toHaveBeenCalled();
    await expect(setup([ci(1, 'success')], { status: 500, message: 'Fehler' }).start()).rejects.toMatchObject({ status: 500 });
  });
});
