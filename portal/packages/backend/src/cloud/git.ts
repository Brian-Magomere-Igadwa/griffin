import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, lstat, writeFile, unlink, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const uuid =
  '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const allowedPath = new RegExp(
  `^(root/(env|app)-${uuid}\\.json|workloads/${uuid}/manifest\\.json)$`,
);
export type DesiredFiles = Record<string, string | null>;

export async function writeDesiredFiles(root: string, files: DesiredFiles) {
  for (const [path, contents] of Object.entries(files)) {
    if (!allowedPath.test(path)) throw new Error('Invalid desired-state path');
    let current = root;
    for (const part of path.split('/')) {
      current = join(current, part);
      try {
        if ((await lstat(current)).isSymbolicLink())
          throw new Error('Symlinks are forbidden in desired-state paths');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    if (contents === null) {
      await unlink(join(root, path)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    } else {
      await mkdir(dirname(join(root, path)), { recursive: true, mode: 0o700 });
      await writeFile(join(root, path), contents, { mode: 0o600 });
    }
  }
}

export class DesiredStateGit {
  private readonly repository: string;
  private readonly environment = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_SSH_COMMAND:
      'ssh -F /dev/null -i /etc/homelab-cloud/git/id_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/etc/homelab-cloud/git/known_hosts',
  };

  constructor(repository: string) {
    if (
      !/^git@github\.com:[A-Za-z0-9-]+\/griffin-tenants\.git$/.test(
        repository,
      )
    ) {
      throw new Error(
        'Expected the dedicated private tenant desired-state repository',
      );
    }
    this.repository = repository;
  }

  async publish(
    files: DesiredFiles,
    operationId: string,
    owner: string,
    isCurrent: () => Promise<boolean>,
  ) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const directory = await mkdtemp(join(tmpdir(), 'homelab-cloud-git-'));
      const git = async (...args: string[]) =>
        (
          await exec('git', args, {
            cwd: directory,
            env: this.environment,
            timeout: 30_000,
            maxBuffer: 2 * 1024 * 1024,
          })
        ).stdout.trim();
      try {
        await git(
          'clone',
          '--depth',
          '1',
          '--branch',
          'main',
          '--single-branch',
          this.repository,
          '.',
        );
        if (!(await isCurrent())) return undefined;
        await writeDesiredFiles(directory, files);
        await git('add', '-A', '--', '.');
        const changed = await git('diff', '--cached', '--name-only');
        if (changed) {
          await git('config', 'user.name', 'Homelab Cloud Provisioner');
          await git('config', 'user.email', 'provisioner@homelab.invalid');
          await git('config', 'gpg.format', 'ssh');
          await git(
            'config',
            'user.signingkey',
            '/etc/homelab-cloud/git/id_ed25519',
          );
          await git('config', 'commit.gpgsign', 'true');
          await git(
            'commit',
            '-m',
            `feat(tenants): Reconcile cloud operation ${operationId}.\n\nOwner: ${owner}`,
          );
          if (!(await isCurrent())) return undefined;
          await git('push', 'origin', 'HEAD:refs/heads/main');
        }
        return await git('rev-parse', 'HEAD');
      } catch (error) {
        if (attempt === 2) throw error;
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
    throw new Error('Desired-state publication failed');
  }
}
