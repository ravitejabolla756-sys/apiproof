import { Node, SyntaxKind } from 'ts-morph';
import type { SourceFile } from 'ts-morph';
import type { UsageFinding } from '@apiproof/shared';
import type { RepositorySnapshot } from './repository.js';

export type ReachabilityReason = NonNullable<UsageFinding['reachability']>['reason'];
type Fn = Node;
const MAX_GRAPH_NODES = 20_000;

function isFunction(node: Node): boolean {
  return Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node) || Node.isArrowFunction(node)
    || Node.isMethodDeclaration(node) || Node.isConstructorDeclaration(node)
    || Node.isGetAccessorDeclaration(node) || Node.isSetAccessorDeclaration(node);
}

function isPrivateFunction(node: Node): boolean {
  if (Node.isConstructorDeclaration(node)) return node.hasModifier(SyntaxKind.PrivateKeyword);
  if (!Node.isMethodDeclaration(node) && !Node.isGetAccessorDeclaration(node) && !Node.isSetAccessorDeclaration(node)) return false;
  return node.hasModifier(SyntaxKind.PrivateKeyword) || Node.isPrivateIdentifier(node.getNameNode());
}

function parentFunction(node: Node): Fn | undefined {
  return node.getAncestors().find(isFunction);
}

function functionKey(node: Fn): string {
  const source = node.getSourceFile();
  return `${source.getFilePath()}:${node.getStart()}:${node.getEnd()}`;
}

function sourcePath(node: Node): string {
  return node.getSourceFile().getFilePath().replace(/^\/repository\//, '');
}

function isDynamicallyInvoked(node: Node): boolean {
  const parent = node.getParent();
  return (Node.isCallExpression(parent) || Node.isNewExpression(parent)) && parent.getExpression() === node;
}

/**
 * Bounded, syntax-only local call/reference graph. It never infers that a
 * function is unreachable when repository coverage or dispatch is uncertain.
 */
export function createTypeScriptReachability(sources: SourceFile[], snapshot: RepositorySnapshot): (node: Node) => NonNullable<UsageFinding['reachability']> {
  const nodesBySource = new Map<SourceFile, Node[]>();
  const functions: Fn[] = [];
  let nodeCount = 0;
  let resourceLimited = false;
  for (const source of sources) {
    const nodes: Node[] = [];
    source.forEachDescendant((node, traversal) => {
      if (++nodeCount > MAX_GRAPH_NODES) { resourceLimited = true; traversal.stop(); return; }
      nodes.push(node);
      if (isFunction(node)) functions.push(node);
    });
    nodesBySource.set(source, nodes);
    if (resourceLimited) break;
  }
  if (resourceLimited) return () => ({ status: 'UNKNOWN', reason: 'RESOURCE_LIMIT' });

  const byDeclaration = new Map<Node, Fn>();
  const constructorByClass = new Map<Node, Fn>();
  const outgoing = new Map<string, Set<string>>();
  const roots = new Set<string>();
  const uncertainRoots = new Set<string>();
  const fileUncertain = new Set<string>();
  const allCoverageComplete = snapshot.diagnostics.length === 0 && snapshot.skipped === 0;

  const bindDeclaration = (declaration: Node, fn: Fn) => byDeclaration.set(declaration, fn);
  for (const fn of functions) {
    bindDeclaration(fn, fn);
    const parent = fn.getParent();
    if (Node.isVariableDeclaration(parent) || Node.isPropertyAssignment(parent) || Node.isPropertyDeclaration(parent)) bindDeclaration(parent, fn);
    if (Node.isConstructorDeclaration(fn) && Node.isClassDeclaration(parent)) constructorByClass.set(parent, fn);
    const name = Node.isFunctionDeclaration(fn) ? fn.getNameNode() : undefined;
    if (name) {
      for (const declaration of [...(name.getSymbol()?.getDeclarations() ?? []), ...(name.getSymbol()?.getAliasedSymbol()?.getDeclarations() ?? [])]) bindDeclaration(declaration, fn);
    }
    outgoing.set(functionKey(fn), new Set());

    const exportedClassMember = (Node.isMethodDeclaration(fn) || Node.isConstructorDeclaration(fn)
      || Node.isGetAccessorDeclaration(fn) || Node.isSetAccessorDeclaration(fn))
      && Node.isClassDeclaration(parent) && parent.hasModifier(SyntaxKind.ExportKeyword);
    const exportedFunction = (Node.isFunctionDeclaration(fn) && fn.hasModifier(SyntaxKind.ExportKeyword))
      || (Node.isMethodDeclaration(fn) && fn.hasModifier(SyntaxKind.ExportKeyword));
    if (!isPrivateFunction(fn) && (exportedClassMember || exportedFunction)) roots.add(functionKey(fn));
  }

  for (const source of sources) {
    for (const [exportName, declarations] of source.getExportedDeclarations()) {
      void exportName;
      for (const declaration of declarations) {
        const candidates = [declaration, ...declaration.getDescendants().filter(isFunction)];
        for (const candidate of candidates) {
          const target = byDeclaration.get(candidate);
          if (!target) continue;
          let ancestor = candidate.getParent();
          while (ancestor && ancestor !== declaration && (Node.isObjectLiteralExpression(ancestor) || Node.isPropertyAssignment(ancestor))) ancestor = ancestor.getParent();
          if (!isPrivateFunction(target) && (candidate === declaration || ancestor === declaration)) roots.add(functionKey(target));
        }
      }
    }

    for (const node of nodesBySource.get(source) ?? []) {
      const owner = parentFunction(node);
      const ownerKey = owner ? functionKey(owner) : undefined;
      const file = sourcePath(node);
      if (isFunction(node)) {
        let current: Node | undefined = node;
        const ancestors = node.getAncestors();
        let registeredAsCallback = false;
        while ((current = current.getParent()) && current !== owner) {
          if (Node.isCallExpression(current) || Node.isNewExpression(current)) {
            const isArgument = current.getArguments().some((argument) => argument === node || ancestors.includes(argument));
            const callee = current.getExpression();
            const isImmediateInvocation = callee === node || ancestors.includes(callee);
            if (isArgument || isImmediateInvocation) { registeredAsCallback = true; break; }
          }
        }
        if (registeredAsCallback) {
          const callbackKey = functionKey(node);
          if (ownerKey) outgoing.get(ownerKey)?.add(callbackKey);
          else uncertainRoots.add(callbackKey);
        }
      }
      if (Node.isNewExpression(node)) {
        const symbol = node.getExpression().getSymbol();
        const declarations = [...(symbol?.getDeclarations() ?? []), ...(symbol?.getAliasedSymbol()?.getDeclarations() ?? [])];
        for (const declaration of declarations) {
          const constructor = constructorByClass.get(declaration);
          if (!constructor) continue;
          const targetKey = functionKey(constructor);
          if (ownerKey) outgoing.get(ownerKey)?.add(targetKey);
          else uncertainRoots.add(targetKey);
        }
      }
      const expressionText = (Node.isCallExpression(node) || Node.isNewExpression(node)) ? node.getExpression().getText() : '';
      if (Node.isWithStatement(node) || (Node.isCallExpression(node) && Node.isIdentifier(node.getExpression())
        && node.getExpression().getText() === 'eval' && !node.getExpression().getSymbol()?.getDeclarations().length)
        || (Node.isCallExpression(node) && node.getExpression().getKind() === SyntaxKind.ImportKeyword)
        || ['Reflect.get', 'Reflect.apply', 'Function'].includes(expressionText)
        || (Node.isBinaryExpression(node) && /^(?:module\.exports|exports)(?:\.|\s*=)/.test(node.getLeft().getText()))) {
        fileUncertain.add(file);
      }
      if (Node.isElementAccessExpression(node) && isDynamicallyInvoked(node)
        && (() => { const argument = node.getArgumentExpression(); return argument !== undefined && !Node.isStringLiteral(argument) && !Node.isNumericLiteral(argument); })()) {
        fileUncertain.add(file);
      }

      if (!Node.isIdentifier(node) && !Node.isPropertyAccessExpression(node) && !Node.isElementAccessExpression(node)) continue;
      if (Node.isIdentifier(node)) {
        const parent = node.getParent();
        if ((Node.isFunctionDeclaration(parent) && parent.getNameNode() === node)
          || (Node.isVariableDeclaration(parent) && parent.getNameNode() === node)
          || (Node.isMethodDeclaration(parent) && parent.getNameNode() === node)) continue;
      }
      const symbol = node.getSymbol();
      const declarations = [...(symbol?.getDeclarations() ?? []), ...(symbol?.getAliasedSymbol()?.getDeclarations() ?? [])];
      const targets = new Set(declarations.map((declaration) => byDeclaration.get(declaration)).filter((target): target is Fn => target !== undefined));
      for (const target of targets) {
        const targetKey = functionKey(target);
        if (targetKey === ownerKey) continue;
        if (ownerKey) outgoing.get(ownerKey)?.add(targetKey);
        else uncertainRoots.add(targetKey);
      }
    }
  }

  const traverse = (starts: Set<string>) => {
    const reached = new Set(starts);
    const queue = [...starts];
    while (queue.length) {
      const current = queue.pop()!;
      for (const next of outgoing.get(current) ?? []) if (!reached.has(next)) { reached.add(next); queue.push(next); }
    }
    return reached;
  };
  const reachable = traverse(roots);
  const maybeReachable = traverse(uncertainRoots);

  return (node: Node) => {
    const fn = parentFunction(node);
    if (!fn) return { status: 'UNKNOWN', reason: 'MODULE_ENTRYPOINT_UNPROVEN' } as const;
    const key = functionKey(fn);
    if (reachable.has(key)) return { status: 'REACHABLE', reason: roots.has(key) ? 'EXPORTED_ROOT' : 'STATIC_CALL_PATH' } as const;
    if (maybeReachable.has(key)) return { status: 'UNKNOWN', reason: 'MODULE_ENTRYPOINT_UNPROVEN' } as const;
    if (fileUncertain.size > 0) return { status: 'UNKNOWN', reason: 'DYNAMIC_DISPATCH' } as const;
    if (!allCoverageComplete) return { status: 'UNKNOWN', reason: 'ANALYSIS_INCOMPLETE' } as const;
    return { status: 'UNREACHABLE', reason: 'NO_STATIC_PATH' } as const;
  };
}
