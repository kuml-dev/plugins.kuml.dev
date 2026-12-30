/**
 * The kumlVersionRange rule for releases: the range must be readable by kUML master
 * (KumlVersionRange / PluginVersion.parseOrNull) and must exclude kUML 0.60.0.
 *
 * Deliberately stricter than the client: only a plain X.Y.Z lower bound counts as
 * excluding 0.60.0, because 0.60.0 reads suffixes and short versions differently.
 */
const LIMIT = [0, 60, 0];
const MAX_LENGTH = 256;
const NUMBER = /^\d{1,9}$/;
const IDENTIFIER = /^[0-9A-Za-z-]+$/;
const PLAIN = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
// Longer operators first, so that ">=" is not read as ">".
const OPERATORS = ['>=', '>', '<=', '<', '='];

function compareCore(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** major[.minor[.patch]][-pre][+build], or null. Split and check per part, no nested quantifiers. */
function parseBound(text) {
  const value = text.trim();
  const plus = value.indexOf('+');
  const withoutBuild = plus < 0 ? value : value.slice(0, plus);
  if (plus >= 0 && !value.slice(plus + 1).split('.').every((id) => IDENTIFIER.test(id))) return null;
  const dash = withoutBuild.indexOf('-');
  if (dash >= 0) {
    const identifiers = withoutBuild.slice(dash + 1).split('.');
    const valid = (id) => IDENTIFIER.test(id) && !(/^\d+$/.test(id) && id.length > 1 && id.startsWith('0'));
    if (!identifiers.every(valid)) return null;
  }
  const parts = (dash < 0 ? withoutBuild : withoutBuild.slice(0, dash)).split('.');
  if (parts.length > 3 || !parts.every((part) => NUMBER.test(part))) return null;
  return {
    core: [0, 1, 2].map((i) => Number(parts[i] ?? 0)),
    plain: PLAIN.test(value),
    pre: dash >= 0,
  };
}

/** True if a lower bound with this operator rules out 0.60.0. */
function excludes(operator, bound) {
  if (!bound.plain) return false;
  if (operator === '>=' || operator === '=') return compareCore(bound.core, LIMIT) > 0;
  if (operator === '>') return compareCore(bound.core, LIMIT) >= 0;
  return false;
}

const invalid = (reason) => ({ kind: 'invalid', reason });
const includes = () => ({ kind: 'includes-0.60.0', reason: 'the range does not exclude kUML 0.60.0' });

function intervalProblem(text) {
  const open = text[0];
  const close = text.at(-1);
  const bounds = text.slice(1, -1).split(',');
  if ((close !== ']' && close !== ')') || bounds.length !== 2) {
    return invalid('an interval must have the form [a,b], [a,b), (a,b] or (a,b)');
  }
  const [lower, upper] = bounds.map(parseBound);
  if (!lower || !upper) return invalid('a version bound is not a valid version');
  const order = compareCore(upper.core, lower.core);
  if (order < 0 || (order === 0 && (open !== '[' || close !== ']' || upper.pre))) return invalid('the interval is empty');
  return excludes(open === '[' ? '>=' : '>', lower) ? null : includes();
}

function conditionsProblem(text) {
  let excluded = false;
  for (const part of text.split(',')) {
    const condition = part.trim();
    if (condition === '') return invalid('empty condition');
    const operator = OPERATORS.find((symbol) => condition.startsWith(symbol));
    if (!operator) return invalid('unknown operator');
    const bound = parseBound(condition.slice(operator.length));
    if (!bound) return invalid('a version bound is not a valid version');
    excluded ||= excludes(operator, bound);
  }
  return excluded ? null : includes();
}

/** null if ok, else { kind: 'invalid' | 'includes-0.60.0', reason }. */
export function releaseRangeProblem(range) {
  if (typeof range !== 'string') return invalid('the range is not a string');
  if (range.length > MAX_LENGTH) return invalid(`the range is longer than ${MAX_LENGTH} characters`);
  if (!/^[\x20-\x7e]*$/.test(range)) return invalid('the range contains non-ASCII or control characters');
  const text = range.trim();
  if (text === '') return invalid('the range is empty');
  return text.startsWith('[') || text.startsWith('(') ? intervalProblem(text) : conditionsProblem(text);
}
