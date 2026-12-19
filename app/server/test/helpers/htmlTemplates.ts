import { parseAst } from 'vite';

// Sucht in den Skripten der Oberflaeche Werte, die ungeprueft in HTML-Text landen (XSS). Jeder Ausdruck in einer
// HTML-Vorlage muss nachweislich harmlos sein: maskiert (Utils.esc), ein fester Text, eine Zahl oder das Ergebnis
// einer Funktion, deren Rueckgabe selbst harmlos ist. Werte werden ueber Variablen, feste Tabellen, Funktionsparameter
// und Dateien hinweg verfolgt. Was sich nicht belegen laesst, wird gemeldet -- im Zweifel also zu viel, nie zu wenig.
type Node = { type: string; start: number; end: number; [key: string]: any };
type Values = Node[] | null; // null = unbekannt
interface Scope { parent: Scope | null; names: Map<string, () => Values>; file: string }

// Geben einen maskierten Wert, eine Zahl oder geprueftes HTML zurueck.
const SAFE_CALLS = new Set(['Utils.esc', 'encodeURIComponent', 'Number', 'Boolean', 'parseInt', 'parseFloat', 'Utils.uid', 'Lang.t',
  // Bereinigen bzw. maskieren selbst (web/js/utils.js): DOMPurify mit kurzer Liste erlaubter Elemente, Markdown auf maskiertem Text.
  'Utils.sanitizeRichHtml', 'Utils.renderMarkdown', 'Utils.formatRichText',
  // Datumstexte aus toLocale...: enthalten nie Eingaben, ungueltige Werte ergeben "Invalid Date".
  'Utils.fmtDate', 'Utils.fmtDateOnly', 'Utils.fmtTimeOnly']);
const SAFE_METHODS = new Set(['toFixed', 'indexOf', 'getTime', 'getDate', 'getFullYear', 'includes', 'some', 'every', 'has', 'startsWith', 'endsWith', 'test', 'findIndex',
  'toISOString', 'toLocaleTimeString', 'toLocaleDateString']);
const SAFE_PROPERTIES = new Set(['length', 'size', 'innerHTML', 'outerHTML']); // bereits im Dokument stehendes HTML
const TEXT_METHODS = new Set(['slice', 'trim', 'toUpperCase', 'toLowerCase', 'concat', 'reverse', 'padStart', 'split', 'filter', 'sort']);
const ARITHMETIC = new Set(['-', '*', '/', '%', '**', '<', '>', '<=', '>=', '==', '===', '!=', '!==', 'in', 'instanceof', '|', '&', '^', '<<', '>>', '>>>']);
const ITERATORS = new Set(['map', 'flatMap', 'forEach']);
const NUMBER: Node = { type: 'Literal', value: 0, start: 0, end: 0 };

const isFunction = (node: Node) => /Function/.test(node.type);
const unwrap = (node: Node): Node => ['ParenthesizedExpression', 'ChainExpression', 'AwaitExpression'].includes(node.type) ? unwrap(node.expression ?? node.argument) : node;
const nameOf = (node: Node): string => node.type === 'Identifier' ? node.name
  : node.type === 'MemberExpression' && !node.computed ? `${nameOf(node.object)}.${node.property.name}` : '?';
const keyOf = (entry: Node): string => entry.key?.name ?? String(entry.key?.value ?? '');
const TAG = /<[a-z][a-z0-9-]*(?:\s|\/?>|$)|<\/[a-z][a-z0-9-]*\s*>|<\/?$|<!/i;
const isHtml = (node: Node) => node.type === 'TemplateLiteral' && node.quasis.some((part: Node) => TAG.test(part.value.raw));
const children = (node: Node): Node[] => Object.entries(node).filter(([key]) => key !== 'type' && key !== 'scope')
  .flatMap(([, value]) => Array.isArray(value) ? value : [value]).filter(value => !!value && typeof value === 'object' && typeof value.type === 'string');

export interface UnsafeHtml { file: string; line: number; start: number; end: number; expression: string }

export function unsafeHtmlValues(files: Record<string, string>): UnsafeHtml[] {
  const found: UnsafeHtml[] = [];
  // "AdminBoard.copyButton" -> Definitionen, "copyButton" -> Aufrufe; dateiuebergreifend.
  const members = new Map<string, Node[]>();
  const calls = new Map<string, Node[]>();
  const usedAsValue = new Set<string>();
  const add = (map: Map<string, Node[]>, key: string, node: Node) => map.set(key, [...(map.get(key) ?? []), node]);
  const asts = Object.entries(files).map(([file, source]) => ({ file, source, ast: parseAst(source) as unknown as Node }));

  // --- 1. Durchgang: Gueltigkeitsbereiche, Funktionen und Aufrufe ---
  // Importierte Namen fuehren zur Definition in der anderen Datei.
  const exported = new Map<string, { file: string; values: () => Values }>();
  const imported = new Map<string, string>();
  for (const { file, ast } of asts) for (const statement of ast.body as Node[]) {
    if (statement.type === 'ImportDeclaration') for (const entry of statement.specifiers) if (entry.type === 'ImportSpecifier') imported.set(`${file}#${entry.local.name}`, entry.imported.name);
    if (statement.type !== 'ExportNamedDeclaration' || !statement.declaration) continue;
    const { declaration } = statement;
    if (declaration.type === 'FunctionDeclaration') exported.set(declaration.id.name, { file, values: () => [declaration] });
    else for (const entry of declaration.declarations ?? []) if (entry.id.type === 'Identifier' && entry.init) exported.set(entry.id.name, { file, values: () => [entry.init] });
  }
  const scopeName = (scope: Scope, name: string) => {
    const target = imported.get(`${scope.file}#${name}`);
    const origin = target && exported.get(target);
    return origin ? `${origin.file}#${target}` : `${scope.file}#${name}`;
  };
  function register(object: string, literal: Node): void {
    for (const entry of literal.properties) if (entry.type === 'Property' && !entry.computed) {
      const name = `${object}.${keyOf(entry)}`;
      add(members, name, entry.value);
      if (entry.value.type === 'ObjectExpression') register(name, entry.value);
    }
  }
  function bind(scope: Scope, pattern: Node, values: () => Values): void {
    if (pattern.type === 'Identifier') scope.names.set(pattern.name, values);
    else if (pattern.type === 'AssignmentPattern') bind(scope, pattern.left, () => { const given = values(); return given && [...given, pattern.right]; });
    else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((element: Node | null, index: number) => element && bind(scope, element, () => elementsAt(values(), index)));
    else if (pattern.type === 'ObjectPattern') for (const entry of pattern.properties) {
      if (entry.type === 'Property') bind(scope, entry.value, () => property(values(), keyOf(entry))); else bind(scope, entry.argument, () => null);
    } else if (pattern.type === 'RestElement') bind(scope, pattern.argument, () => null);
  }
  function walk(node: Node, parentScope: Scope, parent: Node | null, names: string[]): void {
    let scope = parentScope;
    if (isFunction(node) || node.type === 'BlockStatement' || /^For/.test(node.type) || node.type === 'Program') scope = { parent: parentScope, names: new Map(), file: parentScope.file };
    node.scope = scope;
    if (isFunction(node)) {
      const iterator = parent?.type === 'CallExpression' && parent.callee.type === 'MemberExpression' && ITERATORS.has(parent.callee.property.name) && parent.arguments[0] === node;
      node.params.forEach((param: Node, index: number) => bind(scope, param.type === 'RestElement' ? param.argument : param, () => {
        if (iterator) return index === 0 ? elements(parent!.callee.object) : index === 1 ? [NUMBER] : null;
        if (!names.length || names.some(name => usedAsValue.has(name))) return null;
        const sites = names.flatMap(name => calls.get(name) ?? []);
        return sites.length && sites.every(site => site.arguments.every((arg: Node) => arg.type !== 'SpreadElement')) ? sites.map(site => param.type === 'RestElement' ? { type: 'ArrayExpression', elements: site.arguments.slice(index), start: 0, end: 0 } : site.arguments[index] ?? NUMBER) : null;
      }));
    }
    if (node.type === 'FunctionDeclaration' && node.id) parentScope.names.set(node.id.name, () => [node]);
    if (node.type === 'VariableDeclarator') {
      const reassigned: Node[] = node.id.type === 'Identifier' ? assignments.get(scopeName(scope, node.id.name)) ?? [] : [];
      const loop = parent && /^For(Of|In)/.test(parent.type) ? parent : null;
      if (node.init || node.id.type !== 'Identifier') bind(scope, node.id, () => node.init ? [node.init, ...reassigned] : null);
      else scope.names.set(node.id.name, () => loop ? null : reassigned.length ? reassigned : null);
      if (node.id.type === 'Identifier' && node.init?.type === 'ObjectExpression') register(node.id.name, node.init);
    }
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && !node.left.computed) add(members, nameOf(node.left), node.right);
    if (node.type === 'CallExpression') {
      const name = nameOf(node.callee);
      add(calls, node.callee.type === 'Identifier' ? scopeName(scope, name) : name, node);
      if (name === 'Object.assign' && node.arguments[0]?.type === 'Identifier') for (const part of node.arguments.slice(1)) if (part.type === 'ObjectExpression') register(node.arguments[0].name, part);
    }
    // Als Wert weitergereichte Funktionen: Ihre Aufrufe sind nicht bekannt.
    const declared = parent && ((parent.type === 'VariableDeclarator' && parent.id === node) || (parent.type === 'FunctionDeclaration' && parent.id === node)
      || (parent.type === 'Property' && parent.key === node && !parent.shorthand) || (parent.type === 'MemberExpression' && !parent.computed) || (parent.type === 'AssignmentExpression' && parent.left === node)
      || (parent.type === 'CallExpression' && parent.callee === node));
    if (!declared && node.type === 'Identifier') usedAsValue.add(scopeName(scope, node.name));
    if (!declared && node.type === 'MemberExpression') usedAsValue.add(nameOf(node));
    for (const child of children(node)) {
      const inner: string[] = !isFunction(child) ? [] : node.type === 'VariableDeclarator' && node.id.type === 'Identifier' ? [scopeName(scope, node.id.name)]
        : node.type === 'Property' && node.value === child ? [keyOf(node)]
          : node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' ? [nameOf(node.left)]
            : child.type === 'FunctionDeclaration' && child.id ? [scopeName(scope, child.id.name)] : [];
      walk(child, scope, node, inner);
    }
  }
  const assignments = new Map<string, Node[]>();
  const collect = (node: Node, file: string) => {
    if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') add(assignments, `${file}#${node.left.name}`, node.right);
    children(node).forEach(child => collect(child, file));
  };
  for (const { file, ast } of asts) { collect(ast, file); walk(ast, { parent: null, names: new Map(), file }, null, []); }
  // Methoden in Objekten: "AdminBoard.copyButton(...)" statt nur "copyButton".
  for (const [name, nodes] of members) for (const node of nodes) if (isFunction(node)) {
    const short = name.slice(name.lastIndexOf('.') + 1);
    for (const site of calls.get(name) ?? []) if (!(calls.get(short) ?? []).includes(site)) add(calls, short, site);
    if (usedAsValue.has(name)) usedAsValue.add(short);
  }

  // --- 2. Durchgang: Werte verfolgen ---
  function lookup(scope: Scope | null, name: string): Values {
    for (let current = scope; current; current = current.parent) {
      if (current.names.has(name)) return current.names.get(name)!();
      if (!current.parent) { const target = imported.get(`${current.file}#${name}`); return target ? exported.get(target)?.values() ?? null : null; }
    }
    return null;
  }
  // Moegliche Ausdruecke, fuer die ein Knoten steht. Verweist ein Wert auf sich selbst (html = html + x), zaehlen die uebrigen.
  const resolved = new Map<Node, Values>();
  function resolve(input: Node): Values {
    const node = unwrap(input);
    if (resolved.has(node)) return resolved.get(node)!;
    resolved.set(node, []);
    const values = expand(node);
    resolved.set(node, values);
    return values;
  }
  function expand(node: Node): Values {
    {
      if (node.type === 'Identifier') { const values = lookup(node.scope, node.name); return values && flat(values); }
      if (node.type === 'ConditionalExpression') return flat([node.consequent, node.alternate]);
      if (node.type === 'LogicalExpression') return flat([node.left, node.right]);
      if (node.type === 'MemberExpression') {
        if (!node.computed) {
          const direct = members.get(nameOf(node));
          if (direct) return flat(direct);
          return property(resolve(node.object), node.property.name);
        }
        const table = resolve(node.object);
        if (!table || !table.every(value => value.type === 'ObjectExpression' || value.type === 'ArrayExpression')) return null;
        return flat(table.flatMap(value => value.type === 'ObjectExpression' ? value.properties.map((entry: Node) => entry.value ?? entry) : value.elements));
      }
      return [node];
    }
  }
  const flat = (values: Node[]): Values => { const out = values.map(value => value === NUMBER ? [value] : resolve(value)); return out.some(value => !value) ? null : [...new Set(out.flat() as Node[])]; };
  const UNDEFINED: Node = NUMBER;
  function property(objects: Values, name: string): Values {
    if (!objects) return null;
    const tables = flat(objects)?.filter(value => value !== UNDEFINED);
    if (!tables || !tables.every(value => value.type === 'ObjectExpression' && value.properties.every((entry: Node) => entry.type === 'Property'))) return null;
    return tables.map(value => value.properties.find((entry: Node) => keyOf(entry) === name)?.value ?? UNDEFINED);
  }
  function elementsAt(lists: Values, index: number): Values {
    if (!lists) return null;
    const tables = flat(lists);
    if (!tables || !tables.every(value => value.type === 'ArrayExpression')) return null;
    return tables.map(value => value.elements[index] ?? UNDEFINED);
  }
  // Elemente einer Liste: feste Tabellen, Object.entries(feste Tabelle), gefilterte und zusammengesetzte Listen.
  function elements(input: Node): Values {
    const lists = resolve(input);
    if (!lists) return null;
    const out: Node[] = [];
    for (const list of lists) {
      if (list.type === 'ArrayExpression') {
        for (const element of list.elements) {
          if (element?.type !== 'SpreadElement') { out.push(element); continue; }
          const spread = elements(element.argument); if (!spread) return null; out.push(...spread);
        }
      } else if (list.type === 'CallExpression') {
        const name = nameOf(list.callee);
        if (name === 'Object.entries' || name === 'Object.keys' || name === 'Object.values') {
          const tables = resolve(list.arguments[0]);
          if (!tables || !tables.every(table => table.type === 'ObjectExpression' && table.properties.every((entry: Node) => entry.type === 'Property'))) return null;
          for (const entry of tables.flatMap(table => table.properties)) {
            const key: Node = { type: 'Literal', value: keyOf(entry), start: entry.start, end: entry.end };
            out.push(name === 'Object.entries' ? { type: 'ArrayExpression', elements: [key, entry.value], start: entry.start, end: entry.end } : name === 'Object.keys' ? key : entry.value);
          }
        } else if (list.callee.type === 'MemberExpression' && ['filter', 'slice', 'sort', 'reverse', 'concat'].includes(list.callee.property.name)) {
          const base = elements(list.callee.object); if (!base) return null; out.push(...base);
        } else return null;
      } else return null;
    }
    return out;
  }
  function returns(fn: Node): Node[] {
    if (fn.body.type !== 'BlockStatement') return [fn.body];
    const out: Node[] = [];
    const search = (node: Node) => {
      if (node.type === 'ReturnStatement') { if (node.argument) out.push(node.argument); return; }
      if (!isFunction(node)) children(node).forEach(search);
    };
    children(fn.body).forEach(search);
    return out;
  }

  // Ergebnis je Knoten merken. Waehrend der Pruefung gilt ein Knoten vorlaeufig als harmlos (Schleifen); das ist
  // zuverlaessig, solange am Ende nichts gemeldet wird -- dann stimmen alle vorlaeufigen Annahmen.
  const verdicts = new Map<Node, boolean>();
  function safe(input: Node | null | undefined): boolean {
    if (!input) return true;
    const node = unwrap(input);
    if (node.type === 'Literal') return true;
    const known = verdicts.get(node);
    if (known !== undefined) return known;
    verdicts.set(node, true);
    const verdict = check(node);
    verdicts.set(node, verdict);
    return verdict;
  }
  function check(node: Node): boolean {
    const all = (values: Values) => !!values && values.every(safe);
    switch (node.type) {
      case 'TemplateLiteral': return isHtml(node) || node.expressions.every(safe); // HTML-Vorlagen werden eigens geprueft
      case 'ConditionalExpression': return safe(node.consequent) && safe(node.alternate);
      case 'LogicalExpression': return node.operator === '&&' ? safe(node.right) : safe(node.left) && safe(node.right);
      case 'BinaryExpression': return ARITHMETIC.has(node.operator) || (safe(node.left) && safe(node.right));
      case 'UnaryExpression': case 'UpdateExpression': return true;
      case 'ArrayExpression': return node.elements.every(safe);
      case 'SpreadElement': return safe(node.argument);
      case 'ObjectExpression': return node.properties.every((entry: Node) => entry.type === 'Property' && safe(entry.value));
      case 'SequenceExpression': return safe(node.expressions.at(-1));
      case 'ArrowFunctionExpression': case 'FunctionExpression': case 'FunctionDeclaration': return returns(node).every(safe);
      case 'Identifier': return node.name === 'undefined' || all(lookup(node.scope, node.name));
      case 'MemberExpression': return (!node.computed && SAFE_PROPERTIES.has(node.property.name)) || nameOf(node) === 'Lang.current' || all(resolve(node));
      case 'CallExpression': {
        const { callee } = node;
        const name = nameOf(callee);
        if (SAFE_CALLS.has(name) || name.startsWith('Math.')) return true;
        if (name === 'String') return node.arguments.every(safe);
        // Uebersetzter Text mit eingesetzten Werten: so sicher wie die Werte.
        if (name === 'Lang.format') return node.arguments.slice(1).every(safe);
        if (name === 'Array.from') return safe(node.arguments[1] ?? node.arguments[0]);
        if (callee.type === 'MemberExpression' && !callee.computed) {
          const method = callee.property.name as string;
          if (SAFE_METHODS.has(method)) return true;
          if (method === 'format' && unwrap(callee.object).type === 'NewExpression' && nameOf(unwrap(callee.object).callee).startsWith('Intl.')) return true;
          if (method === 'join') return safe(callee.object) && node.arguments.every(safe);
          if (method === 'reduce') return safe(node.arguments[1]) && typeof unwrap(node.arguments[1] ?? NUMBER).value === 'number';
          if (method === 'map' || method === 'flatMap') return !!node.arguments[0] && safe(node.arguments[0]);
          if (TEXT_METHODS.has(method)) return safe(callee.object) && (['filter', 'sort', 'split'].includes(method) || node.arguments.every(safe));
        }
        const targets = members.get(name) ?? (callee.type === 'Identifier' ? lookup(node.scope, callee.name) : null);
        return !!targets && targets.length > 0 && targets.every(target => isFunction(target) && returns(target).every(safe));
      }
      default: return false;
    }
  }

  for (const { file, source, ast } of asts) {
    const reported = new Set<number>();
    const report = (node: Node) => {
      if (reported.has(node.start)) return;
      reported.add(node.start);
      found.push({ file, start: node.start, end: node.end, line: source.slice(0, node.start).split('\n').length, expression: source.slice(node.start, node.end).replace(/\s+/g, ' ').slice(0, 200) });
    };
    const visit = (node: Node): void => {
      if (isHtml(node)) for (const expression of node.expressions) if (!safe(expression)) report(expression);
      if (node.type === 'BinaryExpression' && node.operator === '+' && [node.left, node.right].some((side: Node) => side.type === 'Literal' && typeof side.value === 'string' && /<\/?[a-z]/i.test(side.value))) {
        for (const side of [node.left, node.right]) if (!safe(side)) report(side);
      }
      const target = node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && !node.left.computed && ['innerHTML', 'outerHTML'].includes(node.left.property.name) ? node.right
        : node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'insertAdjacentHTML' ? node.arguments[1] : null;
      // Dialoge setzen den uebergebenen Inhalt als HTML ein (web/js/admin/dialogs.js).
      if (node.type === 'CallExpression' && /(^|\.)openDialog$/.test(nameOf(node.callee))) {
        const body = node.arguments[0]?.type === 'ObjectExpression' && node.arguments[0].properties.find((entry: Node) => entry.type === 'Property' && keyOf(entry) === 'body');
        if (!body) report(node); else if (!isHtml(body.value) && !safe(body.value)) report(body.value);
      }
      if (target && !isHtml(target) && !safe(target)) report(target);
      children(node).forEach(visit);
    };
    visit(ast);
  }
  return found;
}
