/**
 * What a shell command an agent wants to run will do, in words, for the
 * approval card.
 *
 * The app works this out from the command's own text. It is never taken from
 * the agent, which could describe a command as something it is not. It is a
 * reading aid and not a check: the card always shows the exact command too,
 * and when part of a command is only decided as it runs, the summary says so
 * instead of guessing.
 */

import { homedir } from 'node:os';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';

/** A command as the approval card shows it (`data-local-approval`, `command`). */
export interface CommandSummary {
  /** The command exactly as it will run. */
  text: string;
  /** The folder it runs in, when the app is the one running it. */
  cwd: string | null;
  /** One line for each program the command runs, in order. */
  steps: string[];
  /** Things worth a second look before saying yes, the most serious first. */
  warnings: string[];
}

const STEP_LIMIT = 8;
const SHOWN_LIMIT = 80;

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh']);
const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl', 'php', 'osascript', 'deno', 'bun']);
/** Words in front of a program that run it rather than being it. */
const WRAPPERS = new Set(['env', 'command', 'exec', 'nohup', 'time', 'nice', 'xargs', 'builtin', 'caffeinate']);
const ADMIN = new Set(['sudo', 'doas', 'su']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'brew', 'gem', 'cargo', 'uv']);

type Risk = 'delete' | 'network' | 'system';

/** Programs the summary has words for. `{}` stands for the program as it was written. */
const KNOWN: { [program: string]: { does: string; risk?: Risk } | undefined } = {
  rm: { does: 'Deletes files', risk: 'delete' },
  rmdir: { does: 'Deletes folders', risk: 'delete' },
  unlink: { does: 'Deletes a file', risk: 'delete' },
  shred: { does: 'Destroys files', risk: 'delete' },
  trash: { does: 'Moves files to the Trash', risk: 'delete' },
  ls: { does: 'Lists files' },
  pwd: { does: 'Shows the current folder' },
  cd: { does: 'Changes folder' },
  cat: { does: "Shows a file's contents" },
  head: { does: 'Shows the start of a file' },
  tail: { does: 'Shows the end of a file' },
  less: { does: "Shows a file's contents" },
  wc: { does: 'Counts lines or words' },
  echo: { does: 'Prints text' },
  printf: { does: 'Prints text' },
  grep: { does: 'Searches text' },
  rg: { does: 'Searches text' },
  find: { does: 'Searches for files' },
  sort: { does: 'Sorts lines' },
  uniq: { does: 'Removes repeated lines' },
  cp: { does: 'Copies files' },
  mv: { does: 'Moves or renames files' },
  mkdir: { does: 'Creates a folder' },
  touch: { does: 'Creates an empty file or updates its date' },
  ln: { does: 'Creates a link to a file' },
  tee: { does: 'Writes what it is given to a file' },
  sed: { does: 'Edits or filters text' },
  awk: { does: 'Filters text' },
  tar: { does: 'Packs or unpacks an archive' },
  unzip: { does: 'Unpacks an archive' },
  zip: { does: 'Packs an archive' },
  curl: { does: 'Sends or downloads data over the web', risk: 'network' },
  wget: { does: 'Downloads from the web', risk: 'network' },
  ssh: { does: 'Connects to another computer', risk: 'network' },
  scp: { does: 'Copies files to or from another computer', risk: 'network' },
  rsync: { does: 'Copies files, possibly to another computer', risk: 'network' },
  nc: { does: 'Opens a network connection', risk: 'network' },
  ftp: { does: 'Transfers files over the network', risk: 'network' },
  gh: { does: 'Acts on GitHub with your account', risk: 'network' },
  chmod: { does: 'Changes who can use a file', risk: 'system' },
  chown: { does: 'Changes who owns a file', risk: 'system' },
  kill: { does: 'Stops a running program', risk: 'system' },
  killall: { does: 'Stops running programs', risk: 'system' },
  pkill: { does: 'Stops running programs', risk: 'system' },
  launchctl: { does: 'Changes what runs in the background', risk: 'system' },
  crontab: { does: 'Changes scheduled tasks', risk: 'system' },
  defaults: { does: 'Reads or changes app settings', risk: 'system' },
  diskutil: { does: 'Manages disks', risk: 'system' },
  security: { does: 'Uses the keychain', risk: 'system' },
  open: { does: 'Opens a file, an app or an address' },
  docker: { does: 'Runs Docker' },
  make: { does: 'Runs a build' },
  npx: { does: 'Downloads and runs a package', risk: 'network' },
};

/** Places where passwords and keys are usually kept. */
const SECRET_PLACES =
  /(?:^|[\s/"'=])(?:\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.env\b|\.config\/gh|\.docker\/config|Keychains|\.kube|id_rsa|id_ed25519|credentials|auth\.json)/i;

interface Segment {
  words: string[];
  /** The step before this one hands it its output. */
  piped: boolean;
}

interface Parsed {
  segments: Segment[];
  /** Files the command writes with `>` or `>>`. */
  redirects: string[];
  /** Part of the command is produced as it runs (`$(…)`, backticks, `<(…)`). */
  substitutes: boolean;
}

/** Splits a command into its steps and words, as a shell would, without running anything. */
function parse(command: string): Parsed {
  const segments: Segment[] = [];
  const redirects: string[] = [];
  let substitutes = false;
  let words: string[] = [];
  let word: string | null = null;
  let quote: '"' | "'" | null = null;
  let piped = false;
  let redirecting = false;

  const endWord = (): void => {
    if (word !== null) {
      if (redirecting) {
        redirects.push(word);
        redirecting = false;
      } else {
        words.push(word);
      }
    }

    word = null;
  };
  const endSegment = (nextPiped: boolean): void => {
    endWord();

    if (words.length > 0) {
      segments.push({ words, piped });
    }

    words = [];
    piped = nextPiped;
    redirecting = false;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    const next = command[index + 1];

    if (quote === "'") {
      if (char === "'") {
        quote = null;
      } else {
        word += char;
      }

      continue;
    }

    if (char === '`' || (char === '$' && next === '(')) {
      substitutes = true;
    }

    if (quote === '"') {
      if (char === '"') {
        quote = null;
      } else if (char === '\\' && next !== undefined) {
        word += next;
        index += 1;
      } else {
        word += char;
      }

      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (char === '\\' && next !== undefined) {
      word = (word ?? '') + next;
      index += 1;
    } else if (char === ' ' || char === '\t') {
      endWord();
    } else if (char === '\n' || char === ';') {
      endSegment(false);
    } else if (char === '&' || char === '|') {
      if (char === '&' && next === '>') {
        // `&>` sends everything a step prints to a file.
        endWord();
        redirecting = true;
        index += 1;
      } else {
        const doubled = next === char;

        endSegment(char === '|' && !doubled);
        index += doubled ? 1 : 0;
      }
    } else if (char === '>') {
      if (next === '(') {
        substitutes = true;
        word = (word ?? '') + char;
      } else {
        // The digits before `>` name what is redirected, not a word of the command.
        if (word !== null && /^\d+$/.test(word)) {
          word = null;
        }

        endWord();

        if (next === '>') {
          index += 1;
        }

        // `2>&1` joins two outputs and writes no file.
        if (command[index + 1] === '&') {
          index += 1;

          while (/\d|-/.test(command[index + 1] ?? '')) {
            index += 1;
          }
        } else {
          redirecting = true;
        }
      }
    } else if (char === '<' && next === '(') {
      substitutes = true;
      word = (word ?? '') + char;
    } else if (char === '(' || char === ')' || char === '{' || char === '}') {
      // Grouping: what is inside is read as steps of its own.
      if (word === null || char === '(' || char === ')') {
        endWord();
      } else {
        word += char;
      }
    } else {
      word = (word ?? '') + char;
    }
  }

  endSegment(false);

  return { segments, redirects, substitutes };
}

function shown(value: string): string {
  return value.length > SHOWN_LIMIT ? `${value.slice(0, SHOWN_LIMIT - 1)}…` : value;
}

function isWithin(outer: string, inner: string): boolean {
  const path = relative(outer, inner);

  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

/** What `git` is asked to do, from its first word that is not an option. */
function gitStep(sub: string | undefined): { does: string; risk?: Risk } {
  switch (sub) {
    case 'status':
    case 'log':
    case 'diff':
    case 'show':
    case 'branch':
    case 'blame':
      return { does: 'Reads the Git history' };
    case 'add':
    case 'commit':
    case 'stash':
    case 'tag':
      return { does: 'Records changes in Git' };
    case 'push':
      return { does: 'Sends commits to a Git server', risk: 'network' };
    case 'pull':
    case 'fetch':
    case 'clone':
      return { does: 'Downloads from a Git server', risk: 'network' };
    case 'reset':
    case 'clean':
    case 'checkout':
    case 'restore':
    case 'rebase':
      return { does: 'Changes files or history in Git, which can discard work', risk: 'delete' };
    default:
      return { does: 'Runs Git' };
  }
}

function packageStep(sub: string | undefined): { does: string; risk?: Risk } {
  switch (sub) {
    case 'install':
    case 'i':
    case 'add':
    case 'ci':
    case 'update':
    case 'upgrade':
    case 'dlx':
    case 'x':
      return { does: 'Downloads and installs packages, which can run their own scripts', risk: 'network' };
    case 'publish':
      return { does: 'Publishes a package for others to install', risk: 'network' };
    case 'remove':
    case 'rm':
    case 'uninstall':
      return { does: 'Removes packages' };
    default:
      return { does: "Runs one of the project's scripts or a package manager command" };
  }
}

/**
 * Describes a command for the approval card. `folders` are the ones the
 * person shared, and `cwd` is where the command runs when the app runs it.
 */
export function summarizeCommand(
  command: string,
  {
    cwd = null,
    folders = [],
    home = homedir(),
  }: { cwd?: string | null; folders?: readonly string[]; home?: string } = {}
): CommandSummary {
  const { segments, redirects, substitutes } = parse(command);
  const steps: string[] = [];
  const named: { [risk in Risk]: Set<string> } = { delete: new Set(), network: new Set(), system: new Set() };
  let admin = false;
  let pipedToCode = false;
  let inlineCode = false;
  let unreadable = substitutes;

  for (const { words, piped } of segments) {
    let rest = [...words];

    // `NAME=value` in front of a program only sets something for it.
    while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]!)) {
      rest = rest.slice(1);
    }

    for (;;) {
      const [wrapper] = rest;
      const name = wrapper === undefined ? '' : basename(wrapper);

      if (!ADMIN.has(name) && !WRAPPERS.has(name)) {
        break;
      }

      admin ||= ADMIN.has(name);
      rest = rest.slice(1);

      // The wrapper's own options, and the settings `env` takes, come before the program.
      while (rest.length > 0 && (rest[0]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]!))) {
        rest = rest.slice(1);
      }
    }

    const [first, ...args] = rest;

    if (first === undefined) {
      continue;
    }

    if (first.includes('$')) {
      unreadable = true;
      steps.push('Runs a program whose name is only decided as the command runs');

      continue;
    }

    const program = basename(first);
    const sub = args.find((arg) => !arg.startsWith('-'));
    const written = shown(
      sub !== undefined && (program === 'git' || PACKAGE_MANAGERS.has(program)) ? `${program} ${sub}` : program
    );
    const runsText =
      program === 'eval' ||
      program === 'source' ||
      program === '.' ||
      ((SHELLS.has(program) || INTERPRETERS.has(program)) &&
        args.some((arg) => /^-[a-zA-Z]*[ce]$/.test(arg) || arg === '--eval' || arg === '--command'));

    if (piped && (SHELLS.has(program) || INTERPRETERS.has(program)) && !runsText && sub === undefined) {
      pipedToCode = true;
      steps.push(`Runs what the step before it prints, as code (${written})`);

      continue;
    }

    if (runsText) {
      inlineCode = true;
      steps.push(`Runs code written inside the command (${written})`);

      continue;
    }

    const known =
      program === 'git'
        ? gitStep(sub)
        : PACKAGE_MANAGERS.has(program)
          ? packageStep(sub)
          : SHELLS.has(program) || INTERPRETERS.has(program)
            ? { does: 'Runs a script' }
            : program === 'find' && args.some((arg) => arg === '-delete' || arg === '-exec' || arg === '-execdir')
              ? { does: 'Searches for files and deletes them or runs a program on each', risk: 'delete' as const }
              : program === 'sed' && args.some((arg) => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith('--in-place'))
                ? { does: 'Edits files in place' }
                : KNOWN[program];

    if (known) {
      steps.push(`${known.does} (${written})`);

      if (known.risk) {
        named[known.risk].add(written);
      }
    } else {
      steps.push(`Runs the program "${written}"`);
    }
  }

  const outside: string[] = [];
  let writesUnknown = false;

  for (const target of redirects) {
    if (target === '/dev/null' || target === '/dev/stderr' || target === '/dev/stdout') {
      continue;
    }

    if (target.includes('$') || target.includes('`')) {
      writesUnknown = true;

      continue;
    }

    const expanded = target === '~' || target.startsWith('~/') ? `${home}${target.slice(1)}` : target;
    const path = isAbsolute(expanded) ? expanded : cwd === null ? null : resolve(cwd, expanded);

    // Without knowing where the command runs, a plain file name cannot be placed.
    if (path !== null && !folders.some((folder) => isWithin(folder, path))) {
      outside.push(shown(target));
    }
  }

  const list = (names: Set<string>): string => [...names].slice(0, 4).join(', ');
  const warnings = [
    ...(admin ? ['Asks for administrator rights (sudo).'] : []),
    ...(pipedToCode ? ['Runs the output of one step as code. What that code is cannot be seen here.'] : []),
    ...(unreadable
      ? ['Part of this command is only decided as it runs, so the text below is not everything that will happen.']
      : []),
    ...(inlineCode ? ['Runs code passed as text. Read it in the command below.'] : []),
    ...(named.delete.size > 0 ? [`Can delete files or discard work (${list(named.delete)}).`] : []),
    ...(outside.length > 0 ? [`Writes outside the shared folders: ${outside.slice(0, 4).join(', ')}.`] : []),
    ...(writesUnknown ? ['Writes to a file whose name is only decided as the command runs.'] : []),
    ...(SECRET_PLACES.test(command) ? ['Mentions a place where passwords or keys are kept.'] : []),
    ...(named.network.size > 0 ? [`Uses the network (${list(named.network)}).`] : []),
    ...(named.system.size > 0 ? [`Changes permissions, running programs or settings (${list(named.system)}).`] : []),
  ];

  return {
    text: command,
    cwd,
    steps:
      steps.length > STEP_LIMIT
        ? [...steps.slice(0, STEP_LIMIT), `And ${(steps.length - STEP_LIMIT).toString()} more steps.`]
        : steps,
    warnings,
  };
}
