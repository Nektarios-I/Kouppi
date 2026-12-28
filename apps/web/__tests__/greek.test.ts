/** Every text that a player can see has a Greek version in lib/greek.ts. */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { GREEK, GREEK_PATTERNS } from "@/lib/greek";
import { toGreek } from "@/lib/i18n";

const web = path.resolve(__dirname, "..");
const repo = path.resolve(web, "../..");

/** Words of the program itself, never shown. */
const CODE =
  /^(Enter|Escape|Tab|Arrow(Left|Right|Up|Down)|AbortError|RoundEnd|Round|Lobby|Content-Type|Authorization|Bearer \{0\}|NEXT_PUBLIC|HTTP|POST|GET|KOUPPI|SHISTRI|Bot( \{0\}| 1)?|Elo|MVP|XP|XP ·|Notification|KOUPPI recovery codes\{0\})$|^Bearer|https?:/;
/** For the developer's console. */
const CONSOLE = /console\.|warnAuthDiagnostic|logCareer|diagnostic|throw new Error\(/;

function filesIn(dir: string, wanted: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return /node_modules|__tests__|\.next/.test(e.name) ? [] : filesIn(p, wanted);
    return wanted.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const decode = (text: string) =>
  text.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&[lr]dquo;/g, '"');

function template(node: ts.TemplateExpression): string {
  return node.head.text + node.templateSpans.map((s, i) => `{${i}}${s.literal.text}`).join("");
}

function textsOf(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const insidePage = (node: ts.Node): boolean => {
    for (let n = node; n.parent; n = n.parent) {
      if (ts.isJsxAttribute(n.parent) || ts.isCallExpression(n.parent) || ts.isElementAccessExpression(n.parent)) return false;
      if (ts.isBinaryExpression(n.parent) && /^[=!]==?$/.test(n.parent.operatorToken.getText())) return false;
      if (ts.isJsxExpression(n.parent)) return !ts.isJsxAttribute(n.parent.parent);
    }
    return false;
  };
  const statement = (node: ts.Node): string => {
    let n = node;
    while (n.parent && !ts.isStatement(n) && !ts.isCallExpression(n) && !ts.isPropertyAssignment(n) && !ts.isJsxAttribute(n)) n = n.parent;
    return n.getText().slice(0, 90);
  };
  const styling = (node: ts.Node) => {
    for (let n: ts.Node | undefined = node; n; n = n.parent)
      if (ts.isJsxAttribute(n)) return /^(className|id|variant|href|src|key|style|data-.*|type)$/.test(n.name.getText());
    return false;
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      if (/[A-Za-z]{2}/.test(node.text)) found.push(clean(decode(node.text)));
    } else if ((ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && !ts.isImportDeclaration(node.parent)) {
      const text = clean(ts.isTemplateExpression(node) ? template(node) : node.text);
      const sentence = (/^[^a-zA-Z{]{0,3}[A-Z]/.test(text) && /[a-z]{2}/.test(text) && (/ /.test(text) || /^[^a-zA-Z]*[A-Z][a-z'-]+[^a-zA-Z]*$/.test(text))) || /^\{0\}[' ][A-Za-z ']+/.test(text) || (insidePage(node) && /[a-z]{2}/i.test(text));
      if (sentence && !styling(node) && !CONSOLE.test(statement(node))) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.filter((t) => t && !CODE.test(t));
}

/** Messages and names that the game server sends. */
function serverTexts(): string[] {
  const files = [...filesIn(path.join(repo, "apps/server/src"), /\.ts$/), ...filesIn(path.join(repo, "packages/database/src"), /\.ts$/)];
  const found = new Set<string>();
  for (const file of files) {
    if (/Cli\.ts$|backup\.ts$|crash\.ts$/.test(file)) continue;
    const code = fs.readFileSync(file, "utf8");
    for (const m of code.matchAll(/\b(?:message|error|title|label|name|description):\s*(["`])([A-Z][^"`]*?)\1/g)) found.add(m[2]!);
    for (const m of code.matchAll(/\blvl\(\d+, "([^"]+)"/g)) found.add(m[1]!);
    for (const m of code.matchAll(/emitSystemMessage\([^;]*?;/g)) for (const s of m[0].matchAll(/(["`])([^"`]*[A-Za-z]{3}[^"`]*)\1/g)) found.add(s[2]!);
  }
  return [...found].map((t) => { let i = 0; return clean(t.replace(/\$\{[^}]*\}/g, () => `{${i++}}`)); }).filter((t) => t !== "Player" && !CODE.test(t));
}

/** Lists such as "Decks: 1 · Ante 10" are translated piece by piece. */
const pieces = (text: string) => (GREEK[text] || GREEK_PATTERNS[text] ? [text] : text.split("·").map(clean))
  .map((t) => { let i = 0; return t.replace(/\{\d\}/g, () => `{${i++}}`); })
  .filter((t) => /[A-Za-z]{2}/.test(t) && !CODE.test(t));

const all = () => [
  ...new Set([
    ...filesIn(path.join(web, "app"), /\.tsx$/).flatMap(textsOf),
    ...filesIn(path.join(web, "components"), /\.tsx$/).flatMap(textsOf),
    ...filesIn(path.join(web, "lib"), /\.ts$/).filter((f) => !/(greek|i18n|avatars|crashReporter|serverUrl)\.ts$/.test(f)).flatMap(textsOf),
    ...filesIn(path.join(web, "store"), /\.ts$/).flatMap(textsOf),
    ...textsOf(path.join(repo, "packages/game-core/src/anteProgression.ts")),
    ...serverTexts(),
  ].flatMap(pieces)),
];

const numbers = (text: string) => [...text.matchAll(/\{\d\}/g)].map((m) => m[0]).sort().join();

describe("Greek", () => {
  it("covers every text", () => {
    const missing = all().filter((t) => (/\{\d\}/.test(t) ? !GREEK_PATTERNS[t] && toGreek(t) === t : !GREEK[t] && toGreek(t) === t));
    if (process.env.LIST_MISSING) fs.writeFileSync(process.env.LIST_MISSING, missing.join("\n"));
    expect(missing).toEqual([]);
  });

  it("keeps every number and name of a pattern", () => {
    for (const [english, greek] of Object.entries(GREEK_PATTERNS)) expect(numbers(greek), english).toBe(numbers(english));
  });

  it("puts names and numbers in the right place", () => {
    expect(toGreek("Waiting for Maria…")).toContain("Maria");
    expect(toGreek("Maria")).toBe("Maria");
    expect(toGreek("  Cancel ")).toBe("  Ακύρωση ");
    expect(toGreek("Maria, bankroll 90, player, your turn")).toBe("Maria, μάρκες 90, παίκτης, η σειρά σου");
    expect(toGreek("Maria won the pot")).toBe("Maria: κέρδισε το ποτ");
    expect(toGreek("🥉 Bronze League")).toBe("🥉 Χάλκινη κατηγορία");
    expect(toGreek("Κώστας 12")).toBe("Κώστας 12");
  });
});
