/**
 * Publishes through GitHub's API, so the Mac needs no clone and a puzzle is always one commit.
 * The token needs Contents: read and write on this repository and nothing else.
 */
import { INDEX_PATH, indexRow, puzzlePath, serializeIndex, serializePuzzle } from './puzzle.mjs';

export class GitHubError extends Error {
  constructor(status, method, path, message) {
    super(`GitHub answered ${status} to ${method} ${path}: ${message}`);
    this.status = status;
  }
}

export class Repo {
  constructor({ repo, branch, token, api = 'https://api.github.com' }) {
    this.branch = branch;
    this.base = `${api}/repos/${repo}`;
    this.token = token;
  }

  async request(method, path, { body, accept = 'application/vnd.github+json' } = {}) {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetch(this.base + path, {
          method,
          headers: {
            Accept: accept,
            Authorization: `Bearer ${this.token}`,
            'User-Agent': 'jsdecloak-daily-bot',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (e) {
        if (attempt < 4) {
          await new Promise((r) => setTimeout(r, attempt * 2_000));
          continue;
        }
        throw new Error(`could not reach GitHub: ${e.cause?.code ?? e.message}`, { cause: e });
      }
      if (response.status >= 500 && attempt < 4) {
        await new Promise((r) => setTimeout(r, attempt * 2_000));
        continue;
      }
      const text = await response.text();
      if (response.ok) return text ? JSON.parse(text) : null;
      let message = text.slice(0, 200);
      try {
        message = JSON.parse(text).message;
      } catch { /* not JSON */ }
      throw new GitHubError(response.status, method, path, message);
    }
  }

  async head() {
    return (await this.request('GET', `/git/ref/heads/${this.branch}`)).object.sha;
  }

  async readIndex(ref) {
    try {
      const index = await this.request('GET', `/contents/${INDEX_PATH}?ref=${ref}`, { accept: 'application/vnd.github.raw+json' });
      return index.puzzles;
    } catch (e) {
      if (e.status === 404) throw new Error(`${INDEX_PATH} is not on ${this.branch} yet. Push the site first.`, { cause: e });
      throw e;
    }
  }

  /** The last few times the site was deployed, newest first. */
  async deploys() {
    return (await this.request('GET', `/actions/workflows/deploy-github-pages.yml/runs?branch=${this.branch}&per_page=10`)).workflow_runs;
  }

  /** An unreferenced blob is invisible and gets garbage collected, so this proves write access safely. */
  async proveWriteAccess() {
    await this.request('POST', '/git/blobs', { body: { content: 'write access check', encoding: 'utf-8' } });
  }

  /** Adds the puzzle in one commit on top of whatever the branch is now. */
  async publish(puzzle) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const parent = await this.head();
      const puzzles = await this.readIndex(parent);
      const newest = puzzles.at(-1);
      if (newest && (newest.id !== puzzle.id - 1 || newest.date >= puzzle.date)) {
        throw new Error(`#${puzzle.id} no longer fits: the newest published puzzle is now #${newest.id} for ${newest.date}`);
      }
      const { tree } = await this.request('GET', `/git/commits/${parent}`);
      const file = (path, content) => ({ path, mode: '100644', type: 'blob', content });
      const next = await this.request('POST', '/git/trees', {
        body: {
          base_tree: tree.sha,
          tree: [
            file(puzzlePath(puzzle.id), serializePuzzle(puzzle)),
            file(INDEX_PATH, serializeIndex([...puzzles, indexRow(puzzle)])),
          ],
        },
      });
      const commit = await this.request('POST', '/git/commits', {
        body: {
          message: `daily: #${puzzle.id} ${puzzle.title} (${puzzle.difficulty}, ${puzzle.date})`,
          tree: next.sha,
          parents: [parent],
        },
      });
      try {
        await this.request('PATCH', `/git/refs/heads/${this.branch}`, { body: { sha: commit.sha, force: false } });
        return commit.sha;
      } catch (e) {
        // 422: someone pushed between our read and our write. Rebuild on the new head.
        if (e.status !== 422) throw e;
      }
    }
    throw new Error(`${this.branch} kept moving while publishing #${puzzle.id}`);
  }
}
