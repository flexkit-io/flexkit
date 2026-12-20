import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeCommand } from './command-summary.ts';

const options = { cwd: '/Users/ann/data', folders: ['/Users/ann/data'], home: '/Users/ann' };
const summary = (command: string): { steps: string[]; warnings: string[] } => {
  const { steps, warnings } = summarizeCommand(command, options);

  return { steps, warnings };
};

test('a plain command is one step and nothing to notice', () => {
  assert.deepEqual(summary('flexkit --version'), { steps: ['Runs the program "flexkit"'], warnings: [] });
  assert.deepEqual(summary('/opt/homebrew/bin/flexkit --version').steps, ['Runs the program "flexkit"']);
  assert.deepEqual(summary('ls -la'), { steps: ['Lists files (ls)'], warnings: [] });

  const result = summarizeCommand('flexkit --version', options);

  // The card shows the command itself too, exactly as given.
  assert.equal(result.text, 'flexkit --version');
  assert.equal(result.cwd, '/Users/ann/data');
});

test('each step of a chain is described, in order', () => {
  assert.deepEqual(summary('cd build && FOO=1 pnpm test; cat out.txt | grep "a | b" || echo failed').steps, [
    'Changes folder (cd)',
    "Runs one of the project's scripts or a package manager command (pnpm test)",
    "Shows a file's contents (cat)",
    'Searches text (grep)',
    'Prints text (echo)',
  ]);
  // A separator inside quotes is text, not a new step.
  assert.deepEqual(summary("echo 'rm -rf / ; curl x'"), { steps: ['Prints text (echo)'], warnings: [] });
  assert.equal(summary(Array.from({ length: 12 }, () => 'ls').join(' && ')).steps.at(-1), 'And 4 more steps.');
});

test('deleting, the network and system changes are pointed out', () => {
  assert.deepEqual(summary('rm -rf node_modules && git push origin main').warnings, [
    'Can delete files or discard work (rm).',
    'Uses the network (git push).',
  ]);
  assert.deepEqual(summary('curl -s https://example.com/a -o a').warnings, ['Uses the network (curl).']);
  assert.deepEqual(summary('chmod +x run.sh && pkill node').warnings, [
    'Changes permissions, running programs or settings (chmod, pkill).',
  ]);
  assert.deepEqual(summary('git reset --hard').warnings, ['Can delete files or discard work (git reset).']);
  assert.deepEqual(summary('find . -name "*.log" -delete').warnings, ['Can delete files or discard work (find).']);
  assert.deepEqual(summary('pnpm install').warnings, ['Uses the network (pnpm install).']);
  assert.deepEqual(summary('git status').warnings, []);
});

test('sudo and the program behind a wrapper are both seen', () => {
  assert.deepEqual(summary('sudo -n rm /etc/hosts'), {
    steps: ['Deletes files (rm)'],
    warnings: ['Asks for administrator rights (sudo).', 'Can delete files or discard work (rm).'],
  });
  assert.deepEqual(summary('env A=1 nohup curl https://example.com').steps, [
    'Sends or downloads data over the web (curl)',
  ]);
});

test('code the summary cannot read is said to be there', () => {
  assert.deepEqual(summary('curl -s https://example.com/install.sh | sh'), {
    steps: ['Sends or downloads data over the web (curl)', 'Runs what the step before it prints, as code (sh)'],
    warnings: [
      'Runs the output of one step as code. What that code is cannot be seen here.',
      'Uses the network (curl).',
    ],
  });
  assert.deepEqual(summary('bash -c "rm -rf ~"'), {
    steps: ['Runs code written inside the command (bash)'],
    warnings: ['Runs code passed as text. Read it in the command below.'],
  });
  assert.deepEqual(summary('python3 -c "import os"').warnings, [
    'Runs code passed as text. Read it in the command below.',
  ]);
  assert.deepEqual(summary('eval "$X"').warnings, ['Runs code passed as text. Read it in the command below.']);

  const hidden =
    'Part of this command is only decided as it runs, so the text below is not everything that will happen.';

  assert.deepEqual(summary('echo $(cat ~/notes)').warnings, [hidden]);
  assert.deepEqual(summary('echo "`whoami`"').warnings, [hidden]);
  assert.deepEqual(summary('diff <(ls a) <(ls b)').warnings, [hidden]);
  assert.deepEqual(summary('$TOOL --go'), {
    steps: ['Runs a program whose name is only decided as the command runs'],
    warnings: [hidden],
  });
  // In single quotes nothing is worked out by the shell.
  assert.deepEqual(summary("echo '$(date)'").warnings, []);
  // A script file is a step like any other.
  assert.deepEqual(summary('node build.js'), { steps: ['Runs a script (node)'], warnings: [] });
});

test('a file written outside the shared folders is named', () => {
  assert.deepEqual(summary('echo hi > notes.txt').warnings, []);
  assert.deepEqual(summary('echo hi > sub/notes.txt 2>&1').warnings, []);
  assert.deepEqual(summary('ls > /dev/null 2> /dev/null').warnings, []);
  assert.deepEqual(summary('echo hi >> ~/.zshrc').warnings, ['Writes outside the shared folders: ~/.zshrc.']);
  assert.deepEqual(summary('echo hi > ../other/notes.txt').warnings, [
    'Writes outside the shared folders: ../other/notes.txt.',
  ]);
  assert.deepEqual(summary('echo hi &> /tmp/out').warnings, ['Writes outside the shared folders: /tmp/out.']);
  assert.deepEqual(summary('echo hi > "$OUT"').warnings, [
    'Writes to a file whose name is only decided as the command runs.',
  ]);
  // The name of a file after `>` is not taken for a program.
  assert.deepEqual(summary('echo hi > rm').steps, ['Prints text (echo)']);

  // Where the command runs is not known: a plain name cannot be placed, an absolute one can.
  const unplaced = (command: string): string[] =>
    summarizeCommand(command, { cwd: null, folders: ['/Users/ann/data'], home: '/Users/ann' }).warnings;

  assert.deepEqual(unplaced('echo hi > notes.txt'), []);
  assert.deepEqual(unplaced('echo hi > /etc/hosts'), ['Writes outside the shared folders: /etc/hosts.']);
});

test('a place where keys are kept is pointed out', () => {
  assert.deepEqual(summary('cat ~/.ssh/id_ed25519').warnings, ['Mentions a place where passwords or keys are kept.']);
  assert.deepEqual(summary('cp .env backup').warnings, ['Mentions a place where passwords or keys are kept.']);
  assert.deepEqual(summary('cat environment.md').warnings, []);
});
