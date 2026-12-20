import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';
import { describe, expect, it } from 'vitest';

// Die Oberflaeche wird ohne Build-Schritt ausgeliefert: was hier liegt, laeuft so im Browser. Dieser Test ersetzt
// die Pruefungen eines Bundlers (Syntax, Importe, unbekannte Namen) und haelt Oberflaeche und Server zusammen
// (Texte, API-Pfade). "node --check" reicht dafuer nicht -- es uebersieht Fehler in ES-Modulen.

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));
const SERVER = fileURLToPath(new URL('../src/', import.meta.url));
const files = (dir: string, extension: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter(name => name.endsWith(extension)).map(name => join(dir, name));
const label = (file: string) => relative(WEB, file).replaceAll('\\', '/');

type Node = { type: string; start: number; end: number; [key: string]: any };
const modules = new Map<string, { text: string; ast: Node }>();
const syntaxErrors: string[] = [];
for (const file of [join(WEB, 'script.js'), ...files(join(WEB, 'js'), '.js')]) {
  const text = readFileSync(file, 'utf8');
  try { modules.set(file, { text, ast: parseAst(text) as unknown as Node }); } catch (error) { syntaxErrors.push(`${label(file)}: ${(error as Error).message.split('\n').slice(0, 3).join(' ')}`); }
}

// Besucht jeden Knoten; Namen von Eigenschaften (a.NAME, { NAME: ... }) sind keine Bezeichner.
function walk(node: any, visit: (node: Node, parent: Node | null) => void, parent: Node | null = null): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit, parent); return; }
  if (typeof node.type !== 'string') return;
  visit(node, parent);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || typeof value !== 'object') continue;
    if (node.type === 'MemberExpression' && key === 'property' && !node.computed) continue;
    if (node.type === 'Property' && key === 'key' && !node.computed) continue;
    if (/^(Import|Export)Specifier$/.test(node.type)) continue;
    walk(value, visit, node);
  }
}
const declaration = (node: Node) => node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node;
const topLevelNames = (ast: Node): string[] => ast.body.flatMap((node: Node) => {
  const item = declaration(node);
  return item.declarations ? item.declarations.map((d: Node) => d.id.name) : item.id ? [item.id.name] : [];
});
const propertyName = (property: Node): string => String(property.key.name ?? property.key.value);
const literalStart = (node: Node | undefined): string | null => node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null;

// Eigenschaften der gemeinsamen Objekte: aus "export const X = {...}" und "Object.assign(X, {...})".
const SHARED = ['AdminBoard', 'Store', 'UI', 'Utils', 'Lang', 'Settings', 'UserDash', 'Auth', 'KbSearch', 'WorkTimer', 'TodoList', 'Reports', 'SlaSettings', 'ServerSettings', 'RetentionSettings', 'CategoryFaq', 'ContextMenu', 'MFA', 'LogDiff'];
const members = new Map<string, Map<string, string[]>>(SHARED.map(name => [name, new Map()]));
const addMembers = (name: string, object: Node | undefined, file: string) => {
  if (object?.type !== 'ObjectExpression' || !members.has(name)) return;
  for (const property of object.properties) if (property.key) {
    const known = members.get(name)!;
    known.set(propertyName(property), [...(known.get(propertyName(property)) ?? []), label(file)]);
  }
};
for (const [file, { ast }] of modules) {
  for (const node of ast.body) {
    for (const d of declaration(node).declarations ?? []) addMembers(d.id.name, d.init, file);
    const call = node.type === 'ExpressionStatement' ? node.expression : null;
    if (call?.type === 'CallExpression' && call.callee.property?.name === 'assign') addMembers(call.arguments[0].name, call.arguments[1], file);
  }
}

describe('web modules', () => {
  it('parse as ES modules', () => { expect(syntaxErrors).toEqual([]); });

  it('import only files and names that exist', () => {
    const problems: string[] = [];
    const exportsOf = (file: string) => new Set(modules.get(file)!.ast.body.flatMap((node: Node) => node.type !== 'ExportNamedDeclaration' ? []
      : node.declaration ? topLevelNames({ type: '', start: 0, end: 0, body: [node] }) : node.specifiers.map((s: Node) => s.exported.name)));
    for (const [file, { ast }] of modules) for (const node of ast.body) {
      if (!node.source) continue;
      const target = resolve(dirname(file), node.source.value);
      if (!modules.has(target)) { problems.push(`${label(file)}: ${node.source.value}`); continue; }
      for (const s of node.specifiers) {
        const name = (s.imported ?? s.local).name;
        if (!exportsOf(target).has(name)) problems.push(`${label(file)}: ${name} aus ${node.source.value}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('use only names that are declared, imported or part of the browser', () => {
    const browser = new Set(('AbortController Array Blob Boolean CSS CustomEvent DOMException DOMParser DataTransfer Date Element Error Event File FileReader FormData Headers HTMLElement Image '
      + 'Infinity Intl JSON Map Math MutationObserver NaN Node NodeFilter Notification Number Object Option Promise Range RangeError RegExp ResizeObserver Response Set String TextDecoder TextEncoder TypeError '
      + 'URL URLSearchParams Uint8Array WeakMap WeakSet alert arguments atob btoa cancelAnimationFrame clearInterval clearTimeout confirm console crypto decodeURIComponent document encodeURIComponent '
      + 'fetch getComputedStyle HTMLButtonElement HTMLInputElement HTMLSelectElement HTMLOptionElement HTMLTextAreaElement IntersectionObserver Request Uint32Array getSelection globalThis history indexedDB innerHeight innerWidth isNaN localStorage location lucide navigator parseFloat parseInt performance queueMicrotask '
      + 'requestAnimationFrame sessionStorage setInterval setTimeout structuredClone undefined window XMLSerializer HashChangeEvent').split(' '));
    const problems: string[] = [];
    for (const [file, { ast }] of modules) {
      const declared = new Set<string>();
      const bind = (pattern: any): void => {
        if (!pattern) return;
        if (pattern.type === 'Identifier') declared.add(pattern.name);
        else if (pattern.type === 'ObjectPattern') pattern.properties.forEach((p: Node) => bind(p.value ?? p.argument));
        else if (pattern.type === 'ArrayPattern') pattern.elements.forEach(bind);
        else bind(pattern.left ?? pattern.argument);
      };
      walk(ast, node => {
        if (node.type === 'VariableDeclarator') bind(node.id);
        if (/Function|Class/.test(node.type)) { bind(node.id); (node.params ?? []).forEach(bind); }
        if (node.type === 'CatchClause') bind(node.param);
        if (node.type === 'ImportDeclaration') node.specifiers.forEach((s: Node) => bind(s.local));
      });
      const unknown = new Set<string>();
      walk(ast, (node, parent) => {
        if (node.type === 'Identifier' && !declared.has(node.name) && !browser.has(node.name) && !/^(LabeledStatement|BreakStatement|ContinueStatement|PropertyDefinition|MethodDefinition|MetaProperty)$/.test(parent?.type ?? '')) unknown.add(node.name);
      });
      if (unknown.size) problems.push(`${label(file)}: ${[...unknown].join(', ')}`);
    }
    expect(problems).toEqual([]);
  });

  it('define every shared function once and only call functions that exist', () => {
    const doubled = [...members].flatMap(([name, known]) => [...known].filter(([, where]) => where.length > 1).map(([key, where]) => `${name}.${key}: ${where.join(', ')}`));
    expect(doubled).toEqual([]);
    const assigned = new Set<string>();
    const reads: Array<[string, string]> = [];
    for (const [file, { ast }] of modules) walk(ast, (node, parent) => {
      if (node.type !== 'MemberExpression' || node.computed || node.object.type !== 'Identifier' || !members.has(node.object.name)) return;
      const key = `${node.object.name}.${node.property.name}`;
      if (parent?.type === 'AssignmentExpression' && parent.left === node) assigned.add(key);
      else reads.push([key, label(file)]);
    });
    const missing = reads.filter(([key]) => { const [name, member] = key.split('.') as [string, string]; return !members.get(name)!.has(member) && !assigned.has(key); });
    expect([...new Set(missing.map(([key, file]) => `${file}: ${key}`))]).toEqual([]);
  });

  it('stay small enough to review', () => {
    const limit = (file: string) => /[\\/]lang[\\/]/.test(file) ? 160_000 : 80_000;
    // commonPasswords.ts enthaelt nur die komprimierte Sperrliste, keinen Code.
    const tooLarge = [...modules.keys(), ...files(join(WEB, 'css'), '.css'), ...files(SERVER, '.ts')].filter(file => !file.endsWith('commonPasswords.ts') && statSync(file).size > limit(file)).map(label);
    expect(tooLarge).toEqual([]);
  });
});

describe('texts', () => {
  // Ein Woerterbuch besteht aus lang/<sprache>.js und den Ergaenzungen lang/<sprache>-*.js (z. B. de-assets.js).
  const isPart = (language: string, file: string) => {
    const name = relative(join(WEB, 'js', 'lang'), file);
    return name === `${language}.js` || (name.startsWith(`${language}-`) && name.endsWith('.js'));
  };
  const dictionary = (language: string) => [...modules.keys()].filter(file => isPart(language, file)).flatMap(file => {
    const { ast } = modules.get(file)!;
    return ast.body.map((node: Node) => declaration(node).declarations?.[0].init).find((init: Node) => init?.type === 'ObjectExpression').properties as Node[];
  });
  const keys = (language: string) => dictionary(language).map(propertyName);

  it('exist in German and English, each key exactly once', () => {
    const [de, en] = [keys('de'), keys('en')];
    expect(de.length).toBe(new Set(de).size);
    expect(en.length).toBe(new Set(en).size);
    expect(de.filter(key => !en.includes(key))).toEqual([]);
    expect(en.filter(key => !de.includes(key))).toEqual([]);
  });

  it('use the same placeholders in both languages', () => {
    const placeholders = (language: string) => new Map(dictionary(language).map(p => [propertyName(p), [...String(p.value.value).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join()]));
    const [de, en] = [placeholders('de'), placeholders('en')];
    expect([...de].filter(([key, names]) => en.get(key) !== names).map(([key]) => key)).toEqual([]);
  });

  it('cover every key used in the pages and modules', () => {
    const known = new Set(keys('de'));
    const missing = new Set<string>();
    for (const [file, { ast }] of modules) walk(ast, node => {
      if (node.type !== 'CallExpression' || node.callee.object?.name !== 'Lang' || !['t', 'format'].includes(node.callee.property?.name)) return;
      const options = node.arguments[0]?.type === 'ConditionalExpression' ? [node.arguments[0].consequent, node.arguments[0].alternate] : [node.arguments[0]];
      for (const option of options) { const key = literalStart(option); if (key !== null && !known.has(key)) missing.add(`${label(file)}: ${key}`); }
    });
    for (const file of files(WEB, '.html')) for (const [, key] of readFileSync(file, 'utf8').matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) if (!known.has(key!)) missing.add(`${label(file)}: ${key}`);
    expect([...missing]).toEqual([]);
  });
});

describe('contract between web and server', () => {
  const routes = files(SERVER, '.ts').flatMap(file => [...readFileSync(file, 'utf8').matchAll(/\w+\.(get|post|put|patch|delete)(?:<[^(]*>)?\(\s*['`]([^'`]+)['`]/g)]
    .map(match => ({ method: match[1]!.toUpperCase(), parts: match[2]!.split('/') })));

  it('calls only API paths and methods the server offers', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const [file, { ast }] of modules) walk(ast, node => {
      if (node.type !== 'CallExpression' || node.callee.name !== 'fetch') return;
      const [target, options] = node.arguments;
      const raw = target?.type === 'TemplateLiteral' ? target.quasis.map((part: Node) => part.value.cooked).join('\u0000') : literalStart(target);
      if (!raw?.startsWith('/api/')) return;
      const verb = options?.type === 'ObjectExpression' ? options.properties.find((p: Node) => p.key && propertyName(p) === 'method')?.value : undefined;
      if (verb && literalStart(verb) === null) return;
      // Optionen aus einer Hilfsfunktion (send('PATCH', body), del(), get()) wie in js/assets/core.js.
      const helper = options?.type === 'CallExpression' ? String(options.callee.name ?? '') : '';
      const fromHelper = helper === 'del' ? 'DELETE' : helper === 'get' ? 'GET' : helper ? literalStart(options.arguments[0]) : null;
      if (helper && !/^(GET|POST|PUT|PATCH|DELETE)$/.test(fromHelper ?? '')) return;
      const method = literalStart(verb) ?? fromHelper ?? 'GET';
      // Platzhalter am Ende eines Pfads koennen auch die Abfrage (?...) sein.
      const path = raw.split('?')[0]!;
      const candidates = [path, path.replace(/\u0000$/, '')].map(value => value.split('/'));
      checked++;
      const found = routes.some(route => route.method === method && candidates.some(parts => parts.length === route.parts.length
        && parts.every((part, i) => route.parts[i]!.startsWith(':') || (part.includes('\u0000') ? true : part === route.parts[i]))));
      if (!found) problems.push(`${label(file)}: ${method} ${path.replaceAll('\u0000', ':param')}`);
    });
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(80);
  });
});
