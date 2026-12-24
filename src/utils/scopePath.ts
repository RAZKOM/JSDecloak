import type { NodePath, Scope } from '@babel/traverse';
import type * as t from '@babel/types';

/** One step of a path: what the scope looks like, and which one of those it is. */
const STEP = /([^<>[\]#]+(?:\[[^\]]*\]|<[^>]*>)?)(?:#(\d+))?(?:>|$)/g;

interface Place {
  segment: string;
  /** Counting from 1, among the scopes next to it that look the same. */
  nth: number;
}

/**
 * Every scope in a program, by the way down to it: `Program>FunctionDeclaration[decode]>Arrow<init>#2`.
 *
 * `#2` is the second scope there that looks like this. The first has no number, as before there were
 * any, so older rename maps and notes still fit. Paths survive formatting. They follow the names of
 * the functions around them, so call `refile` after renaming one.
 */
export class ScopeTree {
  readonly root: Scope;
  /** From the top of the file to the bottom. */
  readonly scopes: Scope[];
  private readonly places = new Map<Scope, Place>();
  private readonly inside = new Map<Scope, Map<string, Scope[]>>();

  constructor(program: NodePath<t.Program>) {
    this.root = program.scope;
    this.scopes = [this.root];
    program.traverse({
      Scope: (path) => {
        this.scopes.push(path.scope);
        this.file(path.scope);
      },
    });
  }

  pathOf(scope: Scope): string {
    const steps: string[] = [];
    for (let s: Scope | undefined = scope; s; s = s.parent) {
      const { segment, nth } = this.places.get(s) ?? { segment: segmentFor(s.path), nth: 1 };
      steps.unshift(nth > 1 ? `${segment}#${nth}` : segment);
    }
    return steps.join('>');
  }

  find(path: string): Scope | undefined {
    const [top, ...steps] = path.matchAll(STEP);
    if (top?.[1] !== segmentFor(this.root.path)) return undefined;
    let scope: Scope | undefined = this.root;
    for (const [, segment, nth = '1'] of steps) {
      scope = scope && this.inside.get(scope)?.get(segment)?.[Number(nth) - 1];
    }
    return scope;
  }

  /** The function or class that makes this scope has a new name. */
  refile(scope: Scope): void {
    const place = this.places.get(scope);
    if (!place || place.segment === segmentFor(scope.path)) return;
    const alike = this.inside.get(scope.parent)!.get(place.segment)!;
    alike.splice(place.nth - 1, 1);
    this.number(alike, place.nth - 1);
    this.file(scope);
  }

  private file(scope: Scope): void {
    const segment = segmentFor(scope.path);
    let siblings = this.inside.get(scope.parent);
    if (!siblings) this.inside.set(scope.parent, (siblings = new Map()));
    let alike = siblings.get(segment);
    if (!alike) siblings.set(segment, (alike = []));
    let at = alike.length;
    while (at > 0 && startOf(alike[at - 1]) > startOf(scope)) at--;
    alike.splice(at, 0, scope);
    this.places.set(scope, { segment, nth: at + 1 });
    this.number(alike, at);
  }

  private number(alike: Scope[], from: number): void {
    for (let i = from; i < alike.length; i++) this.places.get(alike[i])!.nth = i + 1;
  }
}

const trees = new WeakMap<t.Node, ScopeTree>();

export function scopeTreeOf(scope: Scope): ScopeTree {
  const program = scope.getProgramParent();
  let tree = trees.get(program.block);
  if (!tree) trees.set(program.block, (tree = new ScopeTree(program.path as NodePath<t.Program>)));
  return tree;
}

export function scopePathOf(scope: Scope): string {
  return scopeTreeOf(scope).pathOf(scope);
}

const startOf = (scope: Scope): number => scope.block.start ?? 0;

function segmentFor(path: NodePath): string {
  const node = path.node;
  if (!node) return 'Unknown';
  const type = node.type;

  // Functions and classes: append name when present for human-readable paths
  // and to discriminate sibling declarations.
  if (
    type === 'FunctionDeclaration' ||
    type === 'FunctionExpression' ||
    type === 'ClassDeclaration' ||
    type === 'ClassExpression'
  ) {
    const named = node as t.FunctionDeclaration | t.FunctionExpression | t.ClassDeclaration | t.ClassExpression;
    const name = named.id?.name;
    if (name) return `${type}[${name}]`;
    // Anonymous: use parent key as a positional discriminator
    const key = path.parentKey;
    if (typeof key === 'string') return `${type}<${key}>`;
    return type;
  }

  if (type === 'ArrowFunctionExpression') {
    // Arrows are anonymous; use parent key for positional stability.
    const key = path.parentKey;
    if (typeof key === 'string') return `Arrow<${key}>`;
    return 'Arrow';
  }

  if (type === 'CatchClause') return 'Catch';

  // For block-y scopes, the bare type is fine. Babel scopes only attach to
  // scope-creating nodes, so we won't see arbitrary statements here.
  return type;
}
