// Entscheidet, ob ein Pull Request von Dependabot ohne Zutun uebernommen wird (workflows/dependabot-automerge.yml).
// Im Zweifel nein: Dann bleibt er offen und jemand sieht ihn sich an. Es wird nie Code aus dem Pull Request
// ausgefuehrt; gelesen werden nur Angaben der GitHub-API. Test: app/server/test/dependabot-automerge.test.ts.
const MANIFEST = ['README.md', 'install/install-manifest.sha256'];
const DOCKERFILES = ['app/docker/Dockerfile', 'app/docker/mariadb/Dockerfile'];
const NPM = ['app/package.json', 'app/package-lock.json', 'app/server/package.json'];
// Neue Image-Versionen immer von Hand: MariaDB laesst sich nach einem Versionswechsel nicht einfach zurueckstellen, die
// Caddy-Version steht zusaetzlich im Build-Befehl. Derselbe Stand mit neuem Digest (Sicherheitskorrekturen) ist erlaubt.
const changed = (patch, sign) => patch.split('\n').filter(line => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).map(line => line.slice(1));
const FROM = /^FROM (\S+)@sha256:[0-9a-f]{64}( AS [a-z]+)?$/;

// Angaben, die Dependabot in seinen (von GitHub signierten) Commit schreibt.
function updates(message) {
  const block = /^---\nupdated-dependencies:\n([\s\S]*?)\n\.\.\.$/m.exec(message.replace(/\r\n/g, '\n'))?.[1] ?? '';
  return block.split(/^- /m).slice(1).map(entry => ({ name: /dependency-name: "?([^"\n]+)"?/.exec(entry)?.[1], type: /update-type: version-update:semver-(\w+)/.exec(entry)?.[1] }));
}

function review({ pull, headSha, repository, commits, files }) {
  const reasons = [];
  const no = text => { if (!reasons.includes(text)) reasons.push(text); };
  if (pull.user?.login !== 'dependabot[bot]' || pull.user?.type !== 'Bot') no('nicht von Dependabot');
  if (pull.head?.repo?.full_name !== repository || !pull.head?.ref?.startsWith('dependabot/') || pull.base?.ref !== 'main') no('falscher Branch oder fremdes Repository');
  if (pull.state !== 'open' || pull.draft) no('nicht offen');
  if (pull.head?.sha !== headSha) no('seit der Pruefung geaendert');
  if (!commits.length || commits.length >= 100 || !files.length || files.length >= 100) no('Umfang nicht pruefbar');
  for (const [index, commit] of commits.entries()) {
    const bot = commit.author?.login;
    // Erster Commit von Dependabot, danach nur neu erzeugte Pruefsummen -- jeweils von GitHub signiert.
    if (commit.commit?.verification?.verified !== true || commit.committer?.login !== 'web-flow' || bot !== (index === 0 ? 'dependabot[bot]' : 'github-actions[bot]')) no('enthaelt fremde oder unsignierte Commits');
  }
  const names = files.map(file => file.filename);
  const npm = names.some(name => NPM.includes(name));
  const docker = names.some(name => DOCKERFILES.includes(name));
  if (names.some(name => ![...MANIFEST, ...DOCKERFILES, ...NPM].includes(name)) || files.some(file => file.status !== 'modified')) no('aendert weitere Dateien');
  if (npm === docker) no('weder reines npm- noch reines Docker-Update');
  // Ohne lesbaren Unterschied (sehr grosse Aenderung) entscheidet ein Mensch.
  if (files.some(file => !MANIFEST.includes(file.filename) && typeof file.patch !== 'string')) no('Unterschied zu gross');
  if (npm) {
    const list = commits[0] ? updates(commits[0].commit?.message ?? '') : [];
    if (!list.length || list.some(entry => !entry.name || !['patch', 'minor'].includes(entry.type))) no('groesserer Versionssprung oder unbekannte Art');
    for (const line of files.filter(file => NPM.includes(file.filename)).flatMap(file => changed(file.patch ?? '', '+'))) {
      if (/"hasInstallScript"/.test(line)) no('neues Paket mit Installationsskript');
      const source = /"resolved":\s*"([^"]*)"/.exec(line)?.[1];
      if (source !== undefined && !source.startsWith('https://registry.npmjs.org/')) no('Paket aus einer anderen Quelle');
    }
  }
  if (docker) {
    for (const file of files.filter(entry => DOCKERFILES.includes(entry.filename))) {
      const [before, after] = ['-', '+'].map(sign => changed(file.patch ?? '', sign).map(line => FROM.exec(line)));
      if (!before.length || before.length !== after.length || [...before, ...after].some(match => !match)
        || before.some((match, index) => match[1] !== after[index][1] || match[2] !== after[index][2])) no('neue Image-Version statt nur neuer Korrekturen');
    }
  }
  return reasons;
}

// Nur wenn der letzte CI-Lauf genau dieses Commits vollstaendig und erfolgreich war.
async function ciPassed({ github, owner, repo, sha }) {
  const { data } = await github.rest.actions.listWorkflowRuns({ owner, repo, workflow_id: 'ci.yml', head_sha: sha, per_page: 100 });
  const runs = data.workflow_runs.filter(run => run.head_sha === sha && ['pull_request', 'workflow_dispatch'].includes(run.event));
  const last = runs.sort((a, b) => b.run_number - a.run_number)[0];
  return last?.status === 'completed' && last.conclusion === 'success';
}

// Prueft alle offenen Pull Requests selbst, statt sich auf den Ausloeser zu verlassen: So ist es gleich, ob der Lauf
// nach einer CI oder nach Zeitplan startet.
async function run({ github, context, core }) {
  const { owner, repo } = context.repo;
  const note = text => { core.info(text); core.summary.addRaw(text, true).addEOL(); };
  const { data: pulls } = await github.rest.pulls.list({ owner, repo, state: 'open', base: 'main', per_page: 100 });
  let merged = false;
  for (const { number, head, user } of pulls) {
    if (user?.login !== 'dependabot[bot]') continue;
    if (!await ciPassed({ github, owner, repo, sha: head.sha })) { note(`#${number}: Die CI ist noch nicht erfolgreich durchgelaufen.`); continue; }
    const query = { owner, repo, pull_number: number, per_page: 100 };
    const [{ data: pull }, { data: commits }, { data: files }] = await Promise.all([github.rest.pulls.get(query), github.rest.pulls.listCommits(query), github.rest.pulls.listFiles(query)]);
    const reasons = review({ pull, headSha: head.sha, repository: `${owner}/${repo}`, commits, files });
    if (reasons.length) { note(`#${number} bleibt offen und braucht eine Entscheidung: ${reasons.join('; ')}.`); continue; }
    try {
      // "sha": GitHub uebernimmt nur genau den geprueften Stand.
      await github.rest.pulls.merge({ owner, repo, pull_number: number, sha: head.sha, merge_method: 'squash' });
      merged = true;
      note(`#${number} uebernommen.`);
    } catch (error) {
      // 405/409: Konflikt mit einem eben uebernommenen Update oder fehlende Freigabe. Dependabot aktualisiert den
      // Branch, danach laeuft die Pruefung erneut.
      if (![405, 409].includes(error.status)) throw error;
      note(`#${number} laesst sich gerade nicht uebernehmen: ${error.message}`);
    }
  }
  // Ein Merge mit dem eingebauten Token loest keine Pruefung von main aus.
  if (merged) await github.rest.actions.createWorkflowDispatch({ owner, repo, workflow_id: 'ci.yml', ref: 'main' });
  if (pulls.length) await core.summary.write();
}
module.exports = { review, run, updates };
