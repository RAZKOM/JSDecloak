import { parse } from '@babel/parser';
import _traverse, { type Binding, type NodePath, type Scope } from '@babel/traverse';
import _generate from '@babel/generator';
import * as t from '@babel/types';
import { obfuscationScore } from './obfuscation';
import { scopeTreeOf, type ScopeTree } from './scopePath';

const traverse = (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse;
const generate = (_generate as unknown as { default?: typeof _generate }).default ?? _generate;

type ClassPath = NodePath<t.ClassDeclaration | t.ClassExpression>;

/** Where an identifier starts. Lines count from 1 and columns from 0, like Babel's. */
interface Position {
  line: number;
  column: number;
}

/** One place where a property is named: `x.name`, `x['name']`, `{ name: … }`, or a method or field of a class. */
interface PropertyUse {
  node: t.Identifier | t.StringLiteral;
  /** The member expression, or the property or method whose key this is. */
  path: NodePath;
  /** For `this.name` and a class's own members. Null when it could belong to any object. */
  owner: ClassPath | null;
}

type PropertyIndex = Map<string, PropertyUse[]>;

/** A property to rename: in one class, or everywhere if the class is null. */
interface PropertyTarget {
  name: string;
  owner: ClassPath | null;
}

function parseProgram(code: string): { ast: t.File; program: NodePath<t.Program> } {
  const ast = parse(code, {
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: true,
    allowImportExportEverywhere: true,
    errorRecovery: true,
    plugins: ['jsx', 'typescript'],
  });
  let program: NodePath<t.Program> | undefined;
  traverse(ast, {
    Program(path) {
      program = path;
      path.skip();
    },
  });
  return { ast, program: program! };
}

/** Nothing but an obfuscator makes these up, so wherever one turns up it's the same property. */
const isGenerated = (name: string): boolean => obfuscationScore(name) >= 0.9;

/** Every variable in the program. A class's name counts once, though the class has its own copy for the code inside. */
function* variablesIn(tree: ScopeTree): Generator<Binding> {
  for (const scope of tree.scopes) {
    for (const binding of Object.values(scope.bindings)) {
      if (!isOwnCopyOfClassName(scope, binding)) yield binding;
    }
  }
}

function isOwnCopyOfClassName(scope: Scope, binding: Binding): boolean {
  return scope.path.isClassDeclaration() && binding.path === scope.path;
}

/** Everywhere a variable is read or written, apart from its declaration. */
function usesOf(binding: Binding): NodePath[] {
  const { path } = binding;
  const copy = path.isClassDeclaration() ? path.scope.getOwnBinding(binding.identifier.name) : undefined;
  return [...binding.referencePaths, ...binding.constantViolations, ...(copy?.referencePaths ?? [])];
}

/** The identifiers themselves, declaration first. */
function identifiersOf(binding: Binding): Array<t.Identifier | t.JSXIdentifier> {
  const { name } = binding.identifier;
  return [
    binding.identifier,
    ...usesOf(binding).flatMap(({ node }) =>
      t.isIdentifier(node) || t.isJSXIdentifier(node) ? [node] : t.getOuterBindingIdentifiers(node, true)[name] ?? []),
  ];
}

/** The class that `this` is about here, if it's a class's. */
function classOfThis(path: NodePath): ClassPath | null {
  const around = path.findParent((p) => (p.isFunction() && !p.isArrowFunctionExpression()) || p.isClassBody());
  const body = around?.isClassBody() ? around : around?.parentPath;
  return body?.isClassBody() ? (body.parentPath as ClassPath) : null;
}

/** Follows `extends` up through the classes of this program. They share their members, so they're renamed together. */
function topOfFamily(classPath: ClassPath): ClassPath {
  let top = classPath;
  for (const seen = new Set([top.node]); ; seen.add(top.node)) {
    const { superClass } = top.node;
    const path = t.isIdentifier(superClass) ? top.scope.getBinding(superClass.name)?.path : undefined;
    const base = path?.isVariableDeclarator() ? path.get('init') : path;
    if (!(base?.isClassDeclaration() || base?.isClassExpression()) || seen.has(base.node)) return top;
    top = base;
  }
}

function indexProperties(program: NodePath<t.Program>): PropertyIndex {
  const index: PropertyIndex = new Map();
  const add = (node: t.Node, computed: boolean | undefined, path: NodePath, classPath: ClassPath | null) => {
    if (!t.isStringLiteral(node) && (computed || !t.isIdentifier(node))) return;
    const name = t.isIdentifier(node) ? node.name : node.value;
    const use = { node, path, owner: classPath && topOfFamily(classPath) };
    const uses = index.get(name);
    if (uses) uses.push(use);
    else index.set(name, [use]);
  };
  program.traverse({
    'MemberExpression|OptionalMemberExpression'(path: NodePath) {
      const node = path.node as t.MemberExpression | t.OptionalMemberExpression;
      add(node.property, node.computed, path, t.isThisExpression(node.object) ? classOfThis(path) : null);
    },
    'ObjectProperty|ObjectMethod|ClassMethod|ClassProperty|ClassAccessorProperty'(path: NodePath) {
      const node = path.node as t.ObjectProperty | t.ObjectMethod | t.ClassMethod | t.ClassProperty | t.ClassAccessorProperty;
      add(node.key, node.computed, path, path.parentPath?.isClassBody() ? (path.parentPath.parentPath as ClassPath) : null);
    },
  });
  return index;
}

/**
 * Renames things in a parsed program one after another, and throws rather than change what the
 * program does.
 */
class Renamer {
  private readonly program: NodePath<t.Program>;
  private readonly tree: ScopeTree;
  private index: PropertyIndex | null = null;
  private declarations: Map<string, Binding> | null = null;
  private outsiders: Map<string, NodePath[]> | null = null;

  constructor(program: NodePath<t.Program>) {
    this.program = program;
    this.tree = scopeTreeOf(program.scope);
  }

  /** Made when it's first needed, which most single renames never do. */
  private get properties(): PropertyIndex {
    return (this.index ??= indexProperties(this.program));
  }

  rename(op: BatchRenameOp): AppliedRename {
    const { from } = op;
    const to = op.to.trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(to)) throw new Error(`"${to}" is not a valid name`);
    if (to === from) throw new Error('that is already its name');
    const target = this.find(op);
    if (!target) throw new Error(`binding '${from}' not found`);
    return { from, to, ...('identifier' in target ? this.renameVariable(target, to) : this.renameProperty(target, to)) };
  }

  /** By where it is. Failing that, by name, if there's only one thing it could be. */
  private find({ from, scopePath, position }: BatchRenameOp): Binding | PropertyTarget | undefined {
    const placed = (position && this.findAt(from, position)) || (scopePath && this.findIn(from, scopePath));
    if (placed) return placed;
    if (position) return undefined;

    const candidates: Array<Binding | PropertyTarget> = [];
    for (const binding of variablesIn(this.tree)) {
      if (binding.identifier.name === from) candidates.push(binding);
    }
    const uses = this.properties.get(from) ?? [];
    if (isGenerated(from) && uses.length > 0) candidates.push({ name: from, owner: null });
    else for (const owner of new Set(uses.map((use) => use.owner))) if (owner) candidates.push({ name: from, owner });
    if (candidates.length > 1) throw new Error(`"${from}" could be any of ${candidates.length} things here`);
    return candidates[0];
  }

  private findAt(name: string, { line, column }: Position): Binding | PropertyTarget | undefined {
    const isHere = ({ loc }: t.Node) => loc?.start.line === line && loc.start.column === column;
    if (!this.declarations) {
      this.declarations = new Map();
      for (const binding of variablesIn(this.tree)) {
        const start = binding.identifier.loc?.start;
        if (start) this.declarations.set(`${start.line}:${start.column}`, binding);
      }
    }
    const declared = this.declarations.get(`${line}:${column}`);
    if (declared?.identifier.name === name) return declared;
    for (const binding of variablesIn(this.tree)) {
      if (binding.identifier.name === name && identifiersOf(binding).some(isHere)) return binding;
    }
    const use = this.properties.get(name)?.find(({ node }) => isHere(node));
    return use && (use.owner || isGenerated(name)) ? { name, owner: use.owner } : undefined;
  }

  private findIn(name: string, scopePath: string): Binding | PropertyTarget | undefined {
    const scope = this.tree.find(scopePath);
    const binding = scope?.getOwnBinding(name);
    if (scope && binding) return isOwnCopyOfClassName(scope, binding) ? scope.parent.getOwnBinding(name) : binding;
    const classPath = scope?.path.isClass() ? scope.path : scope?.path.parentPath?.parentPath;
    if (!classPath?.isClassDeclaration() && !classPath?.isClassExpression()) return undefined;
    const owner = topOfFamily(classPath);
    return this.properties.get(name)?.some((use) => use.owner === owner) ? { name, owner } : undefined;
  }

  private renameVariable(binding: Binding, to: string): Pick<AppliedRename, 'scopePath' | 'refs'> {
    if (!t.isValidIdentifier(to) || /^(eval|arguments|undefined|NaN|Infinity)$/.test(to)) {
      throw new Error(`"${to}" is a reserved word`);
    }
    this.refuseIfTaken(binding, to);

    const { scope, path } = binding;
    const from = binding.identifier.name;
    const scopePath = this.tree.pathOf(scope);
    const refs = binding.references + 1;
    // Not `scope.rename`: that searches the whole scope each time, which adds up to minutes in a big file.
    for (const node of identifiersOf(binding)) node.name = to;
    scope.removeOwnBinding(from);
    scope.bindings[to] = binding;
    const copy = path.isClassDeclaration() ? path.scope.getOwnBinding(from) : undefined;
    if (copy) {
      path.scope.removeOwnBinding(from);
      path.scope.bindings[to] = copy;
    }
    for (const named of [path, ...binding.constantViolations]) {
      if (named.isFunction() || named.isClass()) this.tree.refile(named.scope);
    }
    return { scopePath, refs };
  }

  /** Two variables with one name would become a single variable wherever both can be seen. */
  private refuseIfTaken(binding: Binding, to: string): void {
    const { scope } = binding;
    let taken: t.Node | undefined = scope.getOwnBinding(to)?.identifier;
    // Somewhere this variable is used, the name already means something closer by.
    for (const use of usesOf(binding)) {
      for (let s = use.scope; !taken && s && s !== scope; s = s.parent) taken = s.getOwnBinding(to)?.identifier;
    }
    // Or something further out has the name, and is used where this variable would now be found first.
    const outer = scope.parent?.getBinding(to);
    taken ??= (outer ? usesOf(outer) : this.undeclared(to)).find((use) => isWithin(use.scope, scope))?.node;
    if (taken) throw new Error(`"${to}" is already used here, on line ${taken.loc?.start.line}`);
  }

  /** Where the program uses a name that it never declares, like `document`. */
  private undeclared(name: string): NodePath[] {
    if (!this.outsiders) {
      const outsiders = (this.outsiders = new Map<string, NodePath[]>());
      const note = (path: NodePath, used: string) => {
        if (path.scope.getBinding(used)) return;
        const paths = outsiders.get(used);
        if (paths) paths.push(path);
        else outsiders.set(used, [path]);
      };
      this.program.traverse({
        ReferencedIdentifier: (path: NodePath<t.Identifier | t.JSXIdentifier>) => note(path, path.node.name),
        'AssignmentExpression|ForXStatement': (path: NodePath) => {
          for (const used of Object.keys(t.getBindingIdentifiers(path.node))) note(path, used);
        },
      });
    }
    return this.outsiders.get(name) ?? [];
  }

  private renameProperty({ name, owner }: PropertyTarget, to: string): Pick<AppliedRename, 'scopePath' | 'refs'> {
    if (name === 'constructor' || to === 'constructor') throw new Error('a constructor has to keep its name');
    const all = this.properties.get(name)!;
    const uses = isGenerated(name) ? all : all.filter((use) => use.owner === owner);
    // Code that has the object under another name reaches the same property, and there's no telling which code that is.
    const stray = uses.length < all.length ? all.find((use) => !use.owner) : undefined;
    if (stray) throw new Error(`"${name}" is also used outside its class, on line ${stray.node.loc?.start.line}`);

    const holder = (use: PropertyUse) => use.owner?.node ?? (use.path.isObjectMember() ? use.path.parent : null);
    const holders = new Set(uses.map(holder));
    const taken = this.properties.get(to)?.find((use) => holder(use) && holders.has(holder(use)));
    if (taken) throw new Error(`"${to}" is already used here, on line ${taken.node.loc?.start.line}`);

    const home = owner ?? uses.find((use) => use.owner)?.owner;
    const method = uses.find((use) => use.owner === home && use.path.isClassMethod());
    const scopePath = this.tree.pathOf(method?.path.scope ?? home?.scope ?? this.tree.root);
    for (const { node } of uses) {
      if (t.isIdentifier(node)) node.name = to;
      else Object.assign(node, { value: to, extra: undefined });
    }
    this.properties.set(name, all.filter((use) => !uses.includes(use)));
    this.properties.set(to, [...(this.properties.get(to) ?? []), ...uses]);
    return { scopePath, refs: uses.length };
  }
}

function isWithin(scope: Scope | undefined, outer: Scope): boolean {
  while (scope && scope !== outer) scope = scope.parent;
  return scope === outer;
}

export interface RenameResult {
  code: string;
  renamed: number;
  scopePath?: string;
  error?: string;
}

/** One rename, by where the identifier starts or by its scope. */
export function renameBinding(
  code: string,
  oldName: string,
  newName: string,
  position?: Position,
  scopePath?: string,
): RenameResult {
  const result = batchRenameBindings(code, [{ from: oldName, to: newName, position, scopePath }]);
  const [done] = result.applied;
  return done
    ? { code: result.code, renamed: done.refs, scopePath: done.scopePath }
    : { code, renamed: 0, error: result.skipped[0].reason };
}

export interface BindingLocation {
  name: string;
  line: number;
  column: number;
  refCount: number;
  kind: string;
  scopePath: string;
}

/**
 * Returns a function that keeps the program's exports the same after renames: `export const a = 1`
 * becomes `const total = 1; export { total as a }`.
 */
function holdExports({ body }: t.Program): () => void {
  const held = body.flatMap((node) => {
    if (!t.isExportNamedDeclaration(node) || !node.declaration) return [];
    const ids = Object.values(t.getOuterBindingIdentifiers(node.declaration));
    return [{ node, declaration: node.declaration, names: ids.map((id) => ({ id, exported: id.name })) }];
  });
  return () => {
    for (const { node, declaration, names } of held) {
      if (names.every(({ id, exported }) => id.name === exported)) continue;
      const specifiers = names.map(({ id, exported }) => t.exportSpecifier(t.identifier(id.name), t.identifier(exported)));
      body.splice(body.indexOf(node), 1, declaration, t.exportNamedDeclaration(null, specifiers));
    }
  };
}

/** Everything in the code that can be renamed: its variables, and what its classes keep to themselves. */
export function listBindings(code: string): BindingLocation[] {
  let program: NodePath<t.Program>;
  try {
    ({ program } = parseProgram(code));
  } catch {
    return [];
  }
  const tree = scopeTreeOf(program.scope);
  const out: BindingLocation[] = [];

  for (const binding of variablesIn(tree)) {
    const { name, loc } = binding.identifier;
    if (!loc) continue;
    out.push({
      name,
      line: loc.start.line,
      column: loc.start.column,
      refCount: binding.references + 1,
      kind: binding.path.isClass() ? 'class' : binding.kind || 'var',
      scopePath: tree.pathOf(binding.scope),
    });
  }

  for (const [name, all] of indexProperties(program)) {
    if (name === 'constructor') continue;
    const everywhere = isGenerated(name);
    if (!everywhere && all.some((use) => !use.owner)) continue;
    const owners = [...new Set(all.map((use) => use.owner))].filter((owner) => owner !== null);
    for (const owner of everywhere ? owners.slice(0, 1) : owners) {
      const own = all.filter((use) => use.owner === owner);
      const method = own.find((use) => use.path.isClassMethod());
      const { loc } = (method ?? own[0]).node;
      if (!loc) continue;
      out.push({
        name,
        line: loc.start.line,
        column: loc.start.column,
        refCount: everywhere ? all.length : own.length,
        kind: method ? 'method' : 'instanceProp',
        scopePath: tree.pathOf(method?.path.scope ?? owner.scope),
      });
    }
  }

  return out;
}

export interface RenameMapEntry {
  from: string;
  to: string;
  scopePath?: string;
}

export interface BatchRenameOp extends RenameMapEntry {
  position?: Position;
}

export interface AppliedRename {
  from: string;
  to: string;
  /** Where it was just before this rename, so a list of these can be repeated from the top. */
  scopePath: string;
  refs: number;
}

export interface BatchRenameResult {
  code: string;
  applied: AppliedRename[];
  skipped: Array<{ op: BatchRenameOp; reason: string }>;
}

/** Makes the renames in order. One that would break the code is skipped, with the reason. */
export function batchRenameBindings(code: string, ops: BatchRenameOp[]): BatchRenameResult {
  if (ops.length === 0) return { code, applied: [], skipped: [] };

  let parsed;
  try {
    parsed = parseProgram(code);
  } catch (e) {
    const reason = `parse failed: ${e instanceof Error ? e.message : e}`;
    return { code, applied: [], skipped: ops.map((op) => ({ op, reason })) };
  }

  const renamer = new Renamer(parsed.program);
  const restoreExports = holdExports(parsed.program.node);
  const applied: AppliedRename[] = [];
  const skipped: BatchRenameResult['skipped'] = [];
  for (const op of ops) {
    try {
      applied.push(renamer.rename(op));
    } catch (e) {
      skipped.push({ op, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  if (applied.length === 0) return { code, applied, skipped };

  restoreExports();
  const out = generate(parsed.ast, { retainLines: true, compact: false, jsescOption: { minimal: true } }, code);
  return { code: out.code, applied, skipped };
}

/**
 * Makes earlier renames again on fresh code. If the list renames the same thing twice, the last one
 * counts: it was made after the code had been started over.
 */
export function repeatRenames(code: string, renames: RenameMapEntry[]): BatchRenameResult {
  const last = new Map(renames.map((entry) => [`${entry.from}@${entry.scopePath}`, entry]));
  return batchRenameBindings(code, renames.filter((entry) => last.get(`${entry.from}@${entry.scopePath}`) === entry));
}
