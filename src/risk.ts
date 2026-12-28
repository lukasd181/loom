// Which finished tickets have to wait for the owner. This is decided from the changes themselves, never by an agent.
import type { Change } from "./project.ts";

const TEST = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(tests?|__tests__)\//;
const NOT_CODE = /\.(md|txt|css|scss|svg|png|jpe?g|gif|ico|webp|woff2?)$/i;
const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/;
const SETUP = /^\.|(^|\/)(vite|vitest|jest|eslint|biome|playwright|tsconfig|babel|webpack|rollup|next|postcss|tailwind)[\w.-]*\.([cm]?[jt]s|json)$|(^|\/)(Dockerfile|docker-compose[\w.-]*|Makefile)$|^scripts\//;
const DATA = /(^|\/)migrations?\/|\.sql$|\.prisma$/;
const SUBJECTS: [string, RegExp][] = [
  ["logins or access", /\b(auth|authenticat\w*|authoriz\w*|oauth|jwt|log ?ins?|log ?outs?|sign ?(in|up|out)|passwords?|passcodes?|passkeys?|credentials?|cookies?|sessions?(?! ?storage)|admins?|permissions?)\b/],
  ["money", /\b(payments?|pay|stripe|paypal|checkout|invoices?|refunds?|billing|prices?|credit cards?|payouts?)\b/],
  ["personal data", /\b(e ?mails?|phone numbers?|birth ?da(y|te)s?|date of birth|home address|street|passports?|social security|geolocation|gender)\b/],
  ["deleting data", /\b(delete from|drop (table|column|database|schema)|truncate table|delete many|delete all|rm sync|rm -rf|rmdir|unlink|local storage ?\. ?(clear|remove item)|indexed db ?\. ?delete)\b/],
];
/** "userPassword", "user_password" and "USER-PASSWORD" all read as "user password". */
const plain = (line: string): string => line.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+(?=\w)/g, (m, at: number) => (at && /\s/.test(line[at - 1] ?? "") ? m : " ")).toLowerCase();

export interface Work {
  changes: Change[];
  /** Added and removed lines of a file. */
  lines: Record<string, string[]>;
  /** package.json before and after. */
  packages: [string | null, string | null];
  /** Files in which the owner found a problem that loom had let through. */
  held: string[];
}

export function risks({ changes, lines, packages, held }: Work): string[] {
  const why = new Set<string>();
  const parse = (t: string | null) => { try { return JSON.parse(t ?? "{}") as Record<string, unknown>; } catch { return {}; } };
  for (const { path, status } of changes) {
    if (held.includes(path)) why.add(`it changes ${path}, where you found a problem before`);
    if (path === "package.json") {
      const [a, b] = packages.map(parse);
      const kinds = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides"];
      if (kinds.some((k) => JSON.stringify(a![k] ?? {}) !== JSON.stringify(b![k] ?? {}))) why.add("a new or changed library");
      if (Object.keys({ ...a, ...b }).some((k) => !kinds.includes(k) && JSON.stringify(a![k]) !== JSON.stringify(b![k]))) why.add("how the project is built or checked");
    } else if (LOCK.test(path)) why.add("a new or changed library");
    else if (SETUP.test(path)) why.add("how the project is built or checked");
    else if (TEST.test(path)) { if (status !== "A") why.add("a test that was there before has changed"); continue; }
    if (DATA.test(path)) why.add("how data is stored");
    if (NOT_CODE.test(path) || LOCK.test(path) || path === "package.json") continue;
    const text = (lines[path] ?? []).map(plain);
    for (const [subject, pattern] of SUBJECTS) if (pattern.test(plain(path)) || text.some((l) => pattern.test(l))) why.add(subject);
  }
  return [...why];
}
