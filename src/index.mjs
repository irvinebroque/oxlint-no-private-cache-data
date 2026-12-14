import { propertyName, stringValue } from './ast.mjs';
import { globalName, origin } from './value-origin.mjs';

function field(source, value, name) {
  const object = origin(source, value);
  if (object?.type === 'ArrayExpression') {
    for (const entry of object.elements) {
      const pair = origin(source, entry);
      if (
        pair?.type === 'ArrayExpression' &&
        pair.elements.length === 2 &&
        stringValue(origin(source, pair.elements[0]))?.toLowerCase() === name
      ) {
        return origin(source, pair.elements[1]);
      }
    }
    return;
  }
  if (object?.type !== 'ObjectExpression') {
    return;
  }
  for (let i = object.properties.length - 1; i >= 0; i--) {
    const p = object.properties[i];
    const key = propertyName(p);
    if (typeof key !== 'string') {
      return;
    }
    if (key.toLowerCase() === name) {
      return origin(source, p.value);
    }
  }
}

// Follow only constructs that preserve the value, never an arbitrary
// transformation such as a projection that returns a public representation.
function privateValue(source, expression, seen = new Set()) {
  const node = origin(source, expression);
  if (!node || seen.has(node)) {
    return false;
  }
  seen.add(node);
  const inspect = (value) => privateValue(source, value, seen);
  switch (node.type) {
    case 'CallExpression': {
      const method = propertyName(node.callee);
      const object = origin(source, node.callee.object);
      if (
        method === 'get' &&
        ((object?.type === 'MemberExpression' && propertyName(object) === 'headers') ||
          (object?.type === 'NewExpression' && globalName(source, object.callee) === 'Headers'))
      ) {
        const key = stringValue(origin(source, node.arguments[0]))?.toLowerCase();
        return key === 'cookie' || key === 'authorization' || key === 'proxy-authorization';
      }
      return (
        method === 'stringify' &&
        globalName(source, object) === 'JSON' &&
        node.arguments.length === 1 &&
        inspect(node.arguments[0])
      );
    }
    case 'ObjectExpression':
      return node.properties.some((p) => inspect(p.value ?? p.argument));
    case 'ArrayExpression':
      return node.elements.some(inspect);
    case 'TemplateLiteral':
      return node.expressions.some(inspect);
    case 'BinaryExpression':
      return node.operator === '+' && (inspect(node.left) || inspect(node.right));
    case 'LogicalExpression':
      return inspect(node.right) || (node.operator !== '&&' && inspect(node.left));
    case 'ConditionalExpression':
      return inspect(node.consequent) || inspect(node.alternate);
    default:
      return false;
  }
}

function responseParts(source, input) {
  let response = origin(source, input);
  if (response?.type === 'CallExpression' && propertyName(response.callee) === 'clone') {
    response = origin(source, response.callee.object);
  }
  if (
    !(
      (response?.type === 'NewExpression' &&
        globalName(source, origin(source, response.callee)) === 'Response') ||
      (response?.type === 'CallExpression' &&
        propertyName(response.callee) === 'json' &&
        globalName(source, origin(source, response.callee.object)) === 'Response')
    )
  ) {
    return;
  }
  let headers = field(source, response.arguments[1], 'headers');
  if (headers?.type === 'NewExpression' && globalName(source, headers.callee) === 'Headers') {
    headers = origin(source, headers.arguments[0]);
  }
  return { headers, body: response.arguments[0] };
}

export const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow writing Set-Cookie headers or raw Cookie/Authorization values into shared caches or Cache-Control: public responses.',
      url: 'https://github.com/irvinebroque/oxlint-no-private-cache-data',
    },
  },
  create(context) {
    const source = context.sourceCode;
    const publicPolicy = /cache-control|\\[ux]/iu.test(source.text);
    if (!/caches|cache-control|\\[ux]/iu.test(source.text)) {
      return {};
    }
    function check(node, expression, shared) {
      const parts = responseParts(source, expression);
      if (!parts) {
        return;
      }
      const { headers, body } = parts;
      if (!shared) {
        const policy = stringValue(field(source, headers, 'cache-control'));
        const directives = policy
          ?.toLowerCase()
          .split(',')
          .map((value) => value.trim());
        if (
          !directives?.includes('public') ||
          directives.includes('no-store') ||
          directives.includes('private')
        ) {
          return;
        }
      }
      if (
        field(source, headers, 'set-cookie') ||
        privateValue(source, headers) ||
        privateValue(source, body)
      ) {
        context.report({
          node,
          message:
            'Shared cache entries must not contain raw cookie or authorization data. Cache a public projection and attach per-request headers after lookup.',
        });
      }
    }
    return {
      ArrowFunctionExpression(node) {
        if (publicPolicy && node.expression) {
          check(node.body, node.body, false);
        }
      },
      ReturnStatement(node) {
        if (node.argument && publicPolicy) {
          check(node, node.argument, false);
        }
      },
      CallExpression(node) {
        if (propertyName(node.callee) !== 'put') {
          return;
        }
        const cache = origin(source, node.callee.object);
        const open = cache.type === 'AwaitExpression' && origin(source, cache.argument);
        let receiver;
        if (cache.type === 'MemberExpression' && propertyName(cache) === 'default') {
          receiver = cache.object;
        } else if (open?.type === 'CallExpression' && propertyName(open.callee) === 'open') {
          receiver = open.callee.object;
        } else {
          return;
        }
        const store = origin(source, receiver);
        if (
          globalName(source, store) === 'caches' ||
          (store.type === 'MemberExpression' &&
            propertyName(store) === 'caches' &&
            globalName(source, store.object) === 'globalThis')
        ) {
          check(node, node.arguments[1], true);
        }
      },
    };
  },
};

export default {
  meta: { name: 'oxlint-no-private-cache-data' },
  rules: { 'no-private-cache-data': rule },
};
