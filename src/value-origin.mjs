// Follow only lexical identities. Reassignments, object mutations and calls
// cannot in general be reduced to a value by looking at their spelling.
export function binding(source, node) {
  if (node?.type !== 'Identifier') {
    return;
  }
  for (let scope = source.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name);
    if (variable) {
      return variable;
    }
  }
}

export function unwrap(node) {
  while (
    [
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSNonNullExpression',
      'TSInstantiationExpression',
      'TSTypeAssertion',
      'ChainExpression',
      'ParenthesizedExpression',
    ].includes(node?.type)
  ) {
    node = node.expression;
  }
  return node;
}

export function origin(source, expression) {
  let node = unwrap(expression);
  if (node?.type !== 'Identifier') {
    return node;
  }
  const seen = new Set();
  while (node?.type === 'Identifier') {
    const variable = binding(source, node);
    if (!variable || seen.has(variable) || variable.defs.length !== 1) {
      break;
    }
    seen.add(variable);
    const { node: declaration, parent } = variable.defs[0];
    if (
      declaration.type !== 'VariableDeclarator' ||
      declaration.id.type !== 'Identifier' ||
      parent.kind !== 'const' ||
      !declaration.init
    ) {
      break;
    }
    node = unwrap(declaration.init);
  }
  return node;
}

export function globalName(source, node) {
  if (node?.type === 'Identifier' && !binding(source, node)?.defs.length) {
    return node.name;
  }
}
