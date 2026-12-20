import { model, type FieldMeta, type ModelMeta, type Row } from './meta';

/**
 * Loads the rows a relation field points at: to-one → Row | null, to-many → Row[].
 * Given by the store so the matcher can follow relation filters (some / none / every / is / isNot / { field: ... }).
 */
export type RelResolver = (m: ModelMeta, row: Row, field: FieldMeta) => Promise<Row | Row[] | null>;

const isObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

/**
 * Does `row` (of model `m`) satisfy a Prisma `where`? Relations are loaded through `rel` so nested filters use the
 * same matcher as the store.
 */
export async function matchWhere(m: ModelMeta, row: Row, where: any, rel: RelResolver): Promise<boolean> {
  if (where == null) return true;
  if (!isObject(where)) throw new Error(`matchWhere: where for ${m.name} must be an object`);

  for (const [key, value] of Object.entries(where)) {
    if (value === undefined) continue;

    if (key === 'AND') {
      const conditions = Array.isArray(value) ? value : [value];
      for (const condition of conditions) {
        if (!(await matchWhere(m, row, condition, rel))) return false;
      }
      continue;
    }
    if (key === 'OR') {
      if (!Array.isArray(value)) throw new Error(`matchWhere: OR for ${m.name} must be an array`);
      let matched = false;
      for (const condition of value) {
        if (await matchWhere(m, row, condition, rel)) {
          matched = true;
          break;
        }
      }
      if (!matched) return false;
      continue;
    }
    if (key === 'NOT') {
      const conditions = Array.isArray(value) ? value : [value];
      for (const condition of conditions) {
        if (await matchWhere(m, row, condition, rel)) return false;
      }
      continue;
    }

    const field = m.byName.get(key);
    if (field?.kind === 'object') {
      if (!(await matchRelation(m, row, field, value, rel))) return false;
      continue;
    }
    if (field) {
      if (!matchScalar(row[key], value)) return false;
      continue;
    }

    // Prisma exposes @@unique([a, b]) as the key `a_b` in a where object.
    const compound = [...m.uniques, m.pk].find((fields) => fields.length > 1 && fields.join('_') === key);
    if (compound && isObject(value)) {
      const supplied = Object.keys(value).filter((field) => value[field] !== undefined);
      if (supplied.some((field) => !compound.includes(field)) || compound.some((field) => !supplied.includes(field))) {
        throw new Error(`matchWhere: invalid compound key ${m.name}.${key}`);
      }
      for (const field of compound) {
        if (!matchScalar(row[field], value[field])) return false;
      }
      continue;
    }
    throw new Error(`matchWhere: unknown key ${m.name}.${key}`);
  }
  return true;
}

/** Compare scalar values, including Date values by their timestamp. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a != null && b != null && new Date(a as any).getTime() === new Date(b as any).getTime();
  }
  return (a ?? null) === (b ?? null);
}

function equalValue(a: unknown, b: unknown, mode?: string): boolean {
  if (mode === 'insensitive' && typeof a === 'string' && typeof b === 'string') {
    return a.toLowerCase() === b.toLowerCase();
  }
  return sameValue(a, b);
}

function compareValues(a: unknown, b: unknown): number {
  let left = a;
  let right = b;
  if (a instanceof Date || b instanceof Date) {
    left = new Date(a as any).getTime();
    right = new Date(b as any).getTime();
  }
  return (left as any) < (right as any) ? -1 : (left as any) > (right as any) ? 1 : 0;
}

function matchScalar(actual: unknown, expected: any, inheritedMode?: string): boolean {
  if (expected === null || expected instanceof Date || typeof expected !== 'object' || Array.isArray(expected)) {
    return equalValue(actual, expected, inheritedMode);
  }
  if (!isObject(expected)) throw new Error('matchWhere: invalid scalar filter');

  const mode = expected.mode === undefined ? inheritedMode : expected.mode;
  if (mode !== undefined && mode !== 'insensitive') throw new Error(`matchWhere: unsupported mode ${String(mode)}`);

  let hasOperator = false;
  for (const [operator, operand] of Object.entries(expected)) {
    if (operator === 'mode' || operand === undefined) continue;
    hasOperator = true;
    if (!matchOperator(actual, operator, operand, mode)) return false;
  }
  if (!hasOperator && Object.keys(expected).some((key) => key !== 'mode' && expected[key] !== undefined)) {
    throw new Error(`matchWhere: invalid scalar filter`);
  }
  return true;
}

function matchOperator(actual: unknown, operator: string, operand: any, mode?: string): boolean {
  if (operator === 'equals') return equalValue(actual, operand, mode);

  if (operator === 'not') {
    if (isObject(operand)) {
      // Evaluate first to validate nested operators, but SQL-style NULL never satisfies NOT.
      const nested = matchScalar(actual, operand, mode);
      return actual == null ? false : !nested;
    }
    if (Array.isArray(operand)) throw new Error('matchWhere: not expects a value or operator object');
    return actual == null ? false : !equalValue(actual, operand, mode);
  }

  if (operator === 'in' || operator === 'notIn') {
    if (!Array.isArray(operand)) throw new Error(`matchWhere: ${operator} expects an array`);
    if (actual == null) return false;
    const included = operand.some((value) => equalValue(actual, value, mode));
    return operator === 'in' ? included : !included;
  }

  if (operator === 'lt' || operator === 'lte' || operator === 'gt' || operator === 'gte') {
    if (actual == null || operand == null) return false;
    const comparison = compareValues(actual, operand);
    if (operator === 'lt') return comparison < 0;
    if (operator === 'lte') return comparison <= 0;
    if (operator === 'gt') return comparison > 0;
    return comparison >= 0;
  }

  if (operator === 'contains' || operator === 'startsWith' || operator === 'endsWith') {
    if (actual == null || typeof actual !== 'string' || typeof operand !== 'string') return false;
    const left = mode === 'insensitive' ? actual.toLowerCase() : actual;
    const right = mode === 'insensitive' ? operand.toLowerCase() : operand;
    if (operator === 'contains') return left.includes(right);
    if (operator === 'startsWith') return left.startsWith(right);
    return left.endsWith(right);
  }

  throw new Error(`matchWhere: unknown scalar operator ${operator}`);
}

async function matchRelation(
  m: ModelMeta,
  row: Row,
  field: FieldMeta,
  filter: any,
  rel: RelResolver,
): Promise<boolean> {
  const target = model(field.type);

  if (field.isList) {
    if (!isObject(filter)) throw new Error(`matchWhere: ${m.name}.${field.name} expects some/none/every`);
    const operators = Object.entries(filter).filter(([, value]) => value !== undefined);
    if (!operators.length) throw new Error(`matchWhere: empty relation filter on ${m.name}.${field.name}`);
    for (const [operator, condition] of operators) {
      if (operator !== 'some' && operator !== 'none' && operator !== 'every') {
        throw new Error(`matchWhere: unknown to-many operator ${operator}`);
      }
      if (!isObject(condition)) throw new Error(`matchWhere: ${operator} expects a where object`);
    }

    const loaded = await rel(m, row, field);
    const related = Array.isArray(loaded) ? loaded : loaded == null ? [] : [loaded];
    for (const [operator, condition] of operators) {
      const matches: boolean[] = [];
      for (const relatedRow of related) matches.push(await matchWhere(target, relatedRow, condition, rel));
      if (operator === 'some' && !matches.some(Boolean)) return false;
      if (operator === 'none' && matches.some(Boolean)) return false;
      if (operator === 'every' && !matches.every(Boolean)) return false;
    }
    return true;
  }

  const loaded = await rel(m, row, field);
  const related = Array.isArray(loaded) ? loaded[0] ?? null : loaded;
  if (filter === null) return related == null;
  if (!isObject(filter)) throw new Error(`matchWhere: ${m.name}.${field.name} expects a relation filter`);

  const keys = Object.keys(filter).filter((key) => filter[key] !== undefined);
  const hasIs = hasOwn(filter, 'is') && filter.is !== undefined;
  const hasIsNot = hasOwn(filter, 'isNot') && filter.isNot !== undefined;
  if (hasIs || hasIsNot) {
    if (keys.some((key) => key !== 'is' && key !== 'isNot')) {
      throw new Error(`matchWhere: invalid to-one filter on ${m.name}.${field.name}`);
    }
    for (const [operator, condition] of Object.entries(filter)) {
      if (operator === 'is') {
        if (condition === null) {
          if (related != null) return false;
        } else {
          if (related == null || !isObject(condition)) return false;
          if (!(await matchWhere(target, related, condition, rel))) return false;
        }
      } else if (operator === 'isNot') {
        if (condition === null) {
          if (related == null) return false;
        } else {
          if (related == null || !isObject(condition)) return false;
          if (await matchWhere(target, related, condition, rel)) return false;
        }
      } else if (operator !== 'is' && operator !== 'isNot') {
        throw new Error(`matchWhere: unknown to-one operator ${operator}`);
      }
    }
    return true;
  }

  // A bare object is shorthand for `is`.
  return related != null && (await matchWhere(target, related, filter, rel));
}

type SortSpec = { key: string; direction: 'asc' | 'desc'; nulls?: 'first' | 'last' };

/**
 * Sorts rows like Prisma `orderBy` (object or array of objects; 'asc' | 'desc'; nulls first on asc like SQLite).
 * The input array is never changed, and the original index is used to keep equal values stable.
 */
export function sortRows(m: ModelMeta, rows: Row[], orderBy: any): Row[] {
  if (orderBy == null) return [...rows];
  const list = Array.isArray(orderBy) ? orderBy : [orderBy];
  const specs: SortSpec[] = [];

  for (const item of list) {
    if (!isObject(item)) throw new Error('sortRows: orderBy entries must be objects');
    for (const [key, value] of Object.entries(item)) {
      if (value === undefined) continue;
      const field = m.byName.get(key);
      if (!field || field.kind === 'object') throw new Error(`sortRows: unknown scalar key ${m.name}.${key}`);

      let direction: 'asc' | 'desc';
      let nulls: 'first' | 'last' | undefined;
      if (value === 'asc' || value === 'desc') {
        direction = value;
      } else if (isObject(value)) {
        if (value.sort !== 'asc' && value.sort !== 'desc') throw new Error(`sortRows: invalid sort for ${key}`);
        direction = value.sort;
        if (value.nulls !== undefined && value.nulls !== 'first' && value.nulls !== 'last') {
          throw new Error(`sortRows: invalid nulls for ${key}`);
        }
        nulls = value.nulls;
      } else {
        throw new Error(`sortRows: invalid order for ${key}`);
      }
      specs.push({ key, direction, nulls });
    }
  }

  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const spec of specs) {
        const x = a.row[spec.key];
        const y = b.row[spec.key];
        const xNull = x == null;
        const yNull = y == null;
        if (xNull || yNull) {
          if (xNull && yNull) continue;
          const nullsFirst = spec.nulls ? spec.nulls === 'first' : spec.direction === 'asc';
          return xNull ? (nullsFirst ? -1 : 1) : nullsFirst ? 1 : -1;
        }
        const comparison = compareValues(x, y);
        if (comparison !== 0) return spec.direction === 'asc' ? comparison : -comparison;
      }
      return a.index - b.index;
    })
    .map(({ row }) => row);
}
