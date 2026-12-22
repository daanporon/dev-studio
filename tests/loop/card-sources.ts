// card-sources.ts — reads the sources under bin/loop and bin/review and reports every card raised without a
// kind CARD_KINDS lists, or with a `squad` kind and no squad. Used by card-place.test.ts.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { CARD_KINDS } from "../../bin/board/card-place.ts";

export type Source = { path: string; text: string };
type Obj = Map<string, ts.Expression>;

// Functions that pass a caller's card on: the callers are checked, not these.
const FORWARDERS = new Set([
  "bin/loop/fulfil/alert.ts", "bin/loop/reconcilers/alerts.ts:alertAction", "bin/loop/reconcilers/limits.ts:alert",
  "bin/loop/reconcilers/liveness.ts:alert", "bin/loop/reconcilers/ready.ts", "bin/loop/core/actuator.ts:alert",
]);

export function checkCardSources(sources: Source[], root: string): { problems: string[]; kinds: Set<string> } {
  const problems: string[] = [], kinds = new Set<string>(), parsed = new Map<string, ts.SourceFile>();
  const parse = (path: string, text: string) => {
    const f = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    parsed.set(path, f);
    return f;
  };
  for (const s of sources) parse(s.path, s.text);
  const walk = (n: ts.Node, visit: (n: ts.Node) => void) => { visit(n); n.forEachChild((c) => walk(c, visit)); };

  // Every value a name is given in its file, or in the file it is imported from.
  const valuesOf = (name: string, file: ts.SourceFile): ts.Expression[] => {
    const found: ts.Expression[] = [];
    let from: { path: string; name: string } | null = null;
    walk(file, (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) found.push(n.initializer);
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === name) found.push(n.right);
      if (ts.isImportSpecifier(n) && n.name.text === name) {
        const spec = (n.parent.parent.parent.moduleSpecifier as ts.StringLiteral).text;
        from = { path: join(dirname(file.fileName), spec), name: (n.propertyName ?? n.name).text };
      }
    });
    const imp = from as { path: string; name: string } | null;
    if (found.length || !imp) return found;
    let other = parsed.get(imp.path);
    const abs = resolve(root, imp.path);
    if (!other && existsSync(abs)) other = parse(imp.path, readFileSync(abs, "utf8"));
    return other ? valuesOf(imp.name, other) : [];
  };
  const bare = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) ? bare(e.expression) : e;

  // The strings an expression can be; null stands for one that cannot be read.
  const strings = (e: ts.Expression, seen = new Set<string>()): (string | null)[] => {
    const x = bare(e);
    if (ts.isStringLiteralLike(x)) return [x.text];
    if (ts.isConditionalExpression(x)) return [...strings(x.whenTrue, seen), ...strings(x.whenFalse, seen)];
    if (ts.isIdentifier(x) && !seen.has(x.text)) {
      seen.add(x.text);
      const values = valuesOf(x.text, x.getSourceFile());
      if (values.length) return values.flatMap((v) => strings(v, seen));
    }
    return [null];
  };
  // The objects an expression can be, spreads folded in; null stands for one that cannot be read.
  const objects = (e: ts.Expression, seen = new Set<ts.Node>()): (Obj | null)[] => {
    const x = bare(e);
    if (seen.has(x)) return [];
    seen = new Set(seen).add(x);
    if (ts.isConditionalExpression(x)) return [...objects(x.whenTrue, seen), ...objects(x.whenFalse, seen)];
    if (ts.isIdentifier(x)) {
      const values = valuesOf(x.text, x.getSourceFile());
      return values.length ? values.flatMap((v) => objects(v, seen)) : [null];
    }
    if (ts.isCallExpression(x) && x.expression.getText() === "JSON.stringify") return objects(x.arguments[0]!, seen);
    if (!ts.isObjectLiteralExpression(x)) return [null];
    let out: Obj[] = [new Map()];
    for (const p of x.properties) {
      if (ts.isSpreadAssignment(p)) {
        const spread = objects(p.expression, seen).filter((o): o is Obj => !!o);
        if (spread.length) out = out.flatMap((o) => spread.map((s) => new Map([...o, ...s])));
      } else if (ts.isPropertyAssignment(p)) for (const o of out) o.set(p.name.getText(), p.initializer);
      else if (ts.isShorthandPropertyAssignment(p)) for (const o of out) o.set(p.name.text, p.name);
    }
    return out;
  };
  const inside = (e: ts.Expression | undefined): (Obj | null)[] => e ? objects(e) : [new Map()];
  const hasSquad = (e: ts.Expression | undefined) => !!e && e.kind !== ts.SyntaxKind.NullKeyword;

  const functionName = (n: ts.Node): string => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.getText();
      if (ts.isArrowFunction(p) && ts.isVariableDeclaration(p.parent)) return p.parent.name.getText();
    }
    return "";
  };

  for (const s of sources) {
    const file = parsed.get(s.path)!;
    const at = (n: ts.Node) => `${s.path}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const forwards = (n: ts.Node) => FORWARDERS.has(s.path) || FORWARDERS.has(`${s.path}:${functionName(n)}`);
    // One card: `card` and `fields` as written where it is raised.
    const check = (n: ts.Node, card: ts.Expression | undefined, fields: ts.Expression | undefined, squad: ts.Expression | undefined, fallback?: string) => {
      for (const f of inside(fields)) {
        const kindAt = f?.get("kind") ?? card;
        const values = kindAt ? strings(kindAt) : [];
        // `card.kind ?? "x"` and the like never reach here: only forwarders write them.
        if (!values.length && fallback) values.push(fallback);
        if (!values.length) { if (!forwards(n)) problems.push(`${at(n)}: card without a kind`); continue; }
        for (const kind of values) {
          if (kind === null) { if (!forwards(n)) problems.push(`${at(n)}: card kind cannot be read`); continue; }
          kinds.add(kind);
          const row = Object.hasOwn(CARD_KINDS, kind) ? CARD_KINDS[kind] : undefined;
          if (!row) problems.push(`${at(n)}: kind "${kind}" is not in CARD_KINDS`);
          else if (row.place === "squad" && !hasSquad(squad) && !hasSquad(f?.get("squad"))) problems.push(`${at(n)}: \`squad\` kind "${kind}" without a squad`);
        }
      }
    };
    const unread = (n: ts.Node) => { if (!forwards(n)) problems.push(`${at(n)}: card cannot be read`); };

    walk(file, (n) => {
      // An action of kind "alert" written out: { kind: "alert", squad, payload }.
      if (ts.isObjectLiteralExpression(n)) {
        const props = objects(n)[0]!;
        const kind = props.get("kind"), payload = props.get("payload");
        if (kind && ts.isStringLiteralLike(kind) && kind.text === "alert" && payload) {
          for (const p of objects(payload)) p ? check(n, p.get("card"), p.get("fields"), props.get("squad")) : unread(n);
        }
        // ready.ts hands cards on as { squad, key, payload }.
        else if (s.path.endsWith("ready.ts") && props.has("squad") && props.has("key") && payload) {
          for (const p of objects(payload)) p ? check(payload.parent, p.get("card"), p.get("fields"), props.get("squad")) : unread(n);
        }
      }
      if (ts.isCallExpression(n)) {
        const callee = n.expression.getText(), args = n.arguments;
        if (callee === "alertAction" && args[1]) {
          for (const o of objects(args[1])) o ? check(n, o.get("card"), o.get("fields"), o.get("squad")) : unread(n);
        } else if (callee === "alert" && s.path.endsWith("reconcilers/limits.ts")) {
          for (const o of objects(args[2]!)) o ? check(n, o.get("card"), o.get("fields"), undefined) : unread(n);
        } else if (callee === "this.alert" && s.path.endsWith("reconcilers/liveness.ts")) {
          const squad = args[0]!;
          for (const o of args[7] ? objects(args[7]) : [new Map() as Obj]) o ? check(n, o.get("kind"), undefined, squad, "agent_broken") : unread(n);
        } else if (callee === "alert" || callee === "this.alert") {
          // The actuator's alert(store, project, subject, episode, text, opts).
          for (const o of inside(args[5])) o ? check(n, undefined, o.get("fields"), undefined) : unread(n);
        }
      }
      // A direct `alerts.sh … add` call, its fields JSON last.
      if (ts.isArrayLiteralExpression(n) && n.elements.some((e) => e.getText().includes("alerts.sh")) && n.elements.some((e) => ts.isStringLiteral(e) && e.text === "add")) {
        const last = n.elements[n.elements.length - 1]!;
        for (const o of objects(last)) o ? check(n, o.get("kind"), undefined, o.get("squad")) : unread(n);
      }
    });
  }
  return { problems, kinds };
}
