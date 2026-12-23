import { readFile, readdir } from 'node:fs/promises';
import { posix } from 'node:path';
import ts from 'typescript';

const isSource = (name) => /\.[cm]?[jt]sx?$/.test(name) && !/\.d\.[cm]?ts$/.test(name);
const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export async function readSourceTree(repository, directory) {
  const files = new Map();
  async function read(path) {
    const entries = await readdir(new URL(path + '/', repository), { withFileTypes: true });
    for (const entry of entries) {
      const child = path + '/' + entry.name;
      if (entry.isDirectory()) await read(child);
      else if (entry.isFile() && isSource(child))
        files.set(child, await readFile(new URL(child, repository), 'utf8'));
    }
  }
  await read(directory);
  return files;
}

function inlineTypes(clause) {
  return (
    clause &&
    (ts.isNamedImports(clause) || ts.isNamedExports(clause)) &&
    clause.elements.length > 0 &&
    clause.elements.every((entry) => entry.isTypeOnly)
  );
}

export function edgeKey({ from, to, kind }) {
  return JSON.stringify([from, kind, to]);
}

// Follow only const loaders derived from Node's createRequire(import.meta.url).
// Bind symbols locally: a nested parameter with the same spelling is not this loader.
function localRequireCalls(ast) {
  const factories = new Set();
  for (const statement of ast.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !['node:module', 'module'].includes(statement.moduleSpecifier.text)
    )
      continue;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (!clause?.isTypeOnly && bindings && ts.isNamedImports(bindings)) {
      for (const item of bindings.elements)
        if (!item.isTypeOnly && (item.propertyName ?? item.name).text === 'createRequire')
          factories.add(item);
    }
  }
  if (!factories.size) return () => false;
  // No module resolution, libraries or disk input: the checker only supplies lexical binding.
  const options = { allowJs: true, noResolve: true, noLib: true, types: [] };
  const checker = ts
    .createProgram([ast.fileName], options, {
      ...ts.createCompilerHost(options),
      getCurrentDirectory: () => '.',
      getSourceFile: (name) => (name === ast.fileName ? ast : undefined),
      fileExists: (name) => name === ast.fileName,
      readFile: () => undefined
    })
    .getTypeChecker();
  const declared = (id) =>
    ts.isIdentifier(id) && checker.getSymbolAtLocation(id)?.declarations?.[0];
  function isFactoryCall(node) {
    if (
      !node ||
      !ts.isCallExpression(node) ||
      node.arguments.length !== 1 ||
      !factories.has(declared(node.expression))
    )
      return false;
    const base = node.arguments[0];
    return (
      ts.isPropertyAccessExpression(base) &&
      base.name.text === 'url' &&
      ts.isMetaProperty(base.expression) &&
      base.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      base.expression.name.text === 'meta'
    );
  }
  return (call) => {
    if (!ts.isCallExpression(call)) return false;
    if (isFactoryCall(call.expression)) return true;
    const value = declared(call.expression);
    return (
      value &&
      ts.isVariableDeclaration(value) &&
      ts.isVariableDeclarationList(value.parent) &&
      (value.parent.flags & ts.NodeFlags.Const) !== 0 &&
      isFactoryCall(value.initializer)
    );
  };
}

export function collectDependencies(files, { terminal = () => false } = {}) {
  const edges = new Map();
  const dynamics = new Map();
  const occurrences = new Map();
  function recordDynamic(from, line, reason, expression) {
    const signature = [from, reason, expression];
    const identity = JSON.stringify(signature);
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    const key = occurrence === 1 ? identity : JSON.stringify([...signature, occurrence]);
    dynamics.set(key, { from, line, reason, expression });
  }
  const unresolved = [];
  for (const [from, source] of files) {
    const ast = ts.createSourceFile(from, source, ts.ScriptTarget.Latest, true);
    if (ast.parseDiagnostics.length)
      throw new Error(
        from + ': ' + ts.flattenDiagnosticMessageText(ast.parseDiagnostics[0].messageText, '\n')
      );
    const isLocalRequire = localRequireCalls(ast);
    function add(node, specifier, kind) {
      const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
      if (kind !== 'static' && (!specifier || !ts.isStringLiteralLike(specifier))) {
        const expression = specifier?.getText(ast) ?? '<missing>';
        recordDynamic(
          from,
          line + 1,
          kind === 'require' ? 'require-computed' : 'computed',
          expression
        );
        return;
      }
      if (!specifier || !ts.isStringLiteralLike(specifier)) return;
      const name = specifier.text;
      const relative = name.startsWith('./') || name.startsWith('../');
      const to = relative
        ? posix.normalize(
            posix.join(posix.dirname(from), kind === 'require' ? name : name.split(/[?#]/, 1)[0])
          )
        : name;
      if (files.has(to) || terminal(to)) {
        const edge = { from, to, kind, line: line + 1 };
        const key = edgeKey(edge);
        if (!edges.has(key)) edges.set(key, edge);
      } else if (relative || name.startsWith('file:') || name.startsWith('/')) {
        if (kind === 'dynamic') recordDynamic(from, line + 1, 'unresolved', name);
        else if (kind === 'require') {
          if (!name.endsWith('.json')) recordDynamic(from, line + 1, 'require-unresolved', name);
        }
        // JSON imports are data assets, not executable graph nodes.
        else if (!/\.json(?:[?#]|$)/u.test(name))
          unresolved.push({ from, to: name, line: line + 1 });
      }
    }
    function visit(node) {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        if (!clause?.isTypeOnly && (clause?.name || !inlineTypes(clause?.namedBindings)))
          add(node, node.moduleSpecifier, 'static');
      } else if (ts.isExportDeclaration(node)) {
        if (!node.isTypeOnly && !inlineTypes(node.exportClause))
          add(node, node.moduleSpecifier, 'static');
      } else if (
        ts.isImportEqualsDeclaration(node) &&
        !node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference)
      ) {
        add(node, node.moduleReference.expression, 'static');
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        add(node, node.arguments[0], 'dynamic');
      } else if (isLocalRequire(node)) {
        add(node, node.arguments[0], 'require');
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  return {
    nodes: [...files.keys()].sort(compare),
    edges: new Map([...edges].sort(([a], [b]) => compare(a, b))),
    dynamics: new Map([...dynamics].sort(([a], [b]) => compare(a, b))),
    unresolved
  };
}

function adjacency(nodes, edges) {
  const arcs = new Map(nodes.map((node) => [node, []]));
  for (const edge of edges) arcs.get(edge.from).push(edge);
  return arcs;
}

function cycles(nodes, arcs) {
  let next = 0;
  const visitIndex = new Map();
  const low = new Map();
  const active = new Set();
  const stack = [];
  const components = [];
  function visit(node) {
    visitIndex.set(node, next);
    low.set(node, next++);
    stack.push(node);
    active.add(node);
    for (const { to } of arcs.get(node) ?? []) {
      if (!arcs.has(to)) continue;
      if (!visitIndex.has(to)) {
        visit(to);
        low.set(node, Math.min(low.get(node), low.get(to)));
      } else if (active.has(to)) low.set(node, Math.min(low.get(node), visitIndex.get(to)));
    }
    if (low.get(node) !== visitIndex.get(node)) return;
    const members = [];
    let member;
    do {
      member = stack.pop();
      active.delete(member);
      members.push(member);
    } while (member !== node);
    if (members.length > 1 || arcs.get(node).some(({ to }) => to === node))
      components.push(members.sort(compare));
  }
  for (const node of nodes) if (!visitIndex.has(node)) visit(node);
  return components.sort((a, b) => compare(a[0], b[0]));
}

function path(arcs, from, accept) {
  const queue = [from];
  const previous = new Map([[from, null]]);
  for (let index = 0; index < queue.length; index++) {
    let node = queue[index];
    if (accept(node)) {
      const chain = [];
      for (let edge = previous.get(node); edge; edge = previous.get(node)) {
        chain.unshift(edge);
        node = edge.from;
      }
      return chain;
    }
    for (const edge of arcs.get(node) ?? []) {
      if (previous.has(edge.to)) continue;
      previous.set(edge.to, edge);
      queue.push(edge.to);
    }
  }
  return null;
}

function boundaryPaths(arcs, entry, denied) {
  if (!entry) return { edges: new Map(), witness: () => [] };
  // Stop at the first boundary. Track all upstream edges that can reach it,
  // not only one chosen shortest path. A new route to an old crossing fails.
  const explored = new Map();
  const reverse = new Map();
  const terminals = new Set();
  const queue = [entry];
  const seen = new Set(queue);
  for (let index = 0; index < queue.length; index++) {
    const from = queue[index];
    for (const edge of arcs.get(from) ?? []) {
      explored.set(edgeKey(edge), edge);
      if (!reverse.has(edge.to)) reverse.set(edge.to, []);
      reverse.get(edge.to).push(edge);
      if (denied(edge.to)) terminals.add(edge.to);
      else if (!seen.has(edge.to)) {
        seen.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  const leadsToDenied = new Set(terminals);
  const pending = [...terminals];
  for (let index = 0; index < pending.length; index++) {
    for (const { from } of reverse.get(pending[index]) ?? []) {
      if (leadsToDenied.has(from)) continue;
      leadsToDenied.add(from);
      pending.push(from);
    }
  }
  const edges = new Map(
    [...explored].filter(([, edge]) => leadsToDenied.has(edge.to)).sort(([a], [b]) => compare(a, b))
  );
  const routes = adjacency([...seen], edges.values());
  const witness = (edge) => [
    ...path(routes, entry, (node) => node === edge.from),
    edge,
    ...path(routes, edge.to, denied)
  ];
  return { edges, witness };
}

export function inspectDependencies({ nodes, edges }, { includeDynamic, entry, denied }) {
  const arcs = adjacency(
    nodes,
    [...edges.values()].filter((edge) => includeDynamic || edge.kind === 'static')
  );
  const components = cycles(nodes, arcs);
  const membership = new Map(
    components.flatMap((members) => members.map((node) => [node, members]))
  );
  const cyclicEdges = new Map();
  for (const [from, members] of membership) {
    for (const edge of arcs.get(from))
      if (membership.get(edge.to) === members) cyclicEdges.set(edgeKey(edge), edge);
  }
  return {
    components,
    cyclicEdges: new Map([...cyclicEdges].sort(([a], [b]) => compare(a, b))),
    cycleWitness(edge) {
      return [edge, ...path(arcs, edge.to, (node) => node === edge.from)];
    },
    boundary: boundaryPaths(arcs, entry, denied)
  };
}

export function additions(current, recorded) {
  const allowed = new Set(recorded.map((entry) => JSON.stringify(entry)));
  return [...current].filter(([key]) => !allowed.has(key)).map(([, record]) => record);
}

export function formatPath(edges) {
  return (
    edges.map(({ from, kind, line }) => `${from}:${line} --${kind}-->`).join(' ') +
    ' ' +
    edges.at(-1).to
  );
}
