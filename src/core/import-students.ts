/** Parsing for the admin "import students" feature (CSV text or rows from an Excel sheet). */
import { normalizeText } from './ids';
import type { SchoolClass } from './types';

/** Minimal RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') inQuotes = false;
      else cell += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',' || c === ';') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

export interface ImportedStudent {
  full_name: string;
  phone_guardian: string | null;
  class_id: string;
}
export interface ImportResult {
  valid: ImportedStudent[];
  errors: { row: number; message: string }[];
}

const NAME_HEADERS = ['full_name', 'full name', 'name', 'student', 'student name', 'nom'];
const PHONE_HEADERS = ['phone', 'phone_guardian', 'guardian phone', 'parent phone', 'telephone', 'tel', 'contact'];
const CLASS_HEADERS = ['class', 'classe', 'class name', 'form'];

function findCol(header: string[], names: string[]): number {
  return header.findIndex((h) => names.includes(normalizeText(h)));
}

/** Normalises Cameroon numbers: "677 12 34 56" -> "237677123456". Leaves other input digits-only. */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 9 && digits.startsWith('6')) return `237${digits}`;
  return digits;
}

/** First row must be a header with a name column and a class column. Phone is optional. */
export function rowsToStudents(rows: string[][], classes: Pick<SchoolClass, 'id' | 'name'>[]): ImportResult {
  const result: ImportResult = { valid: [], errors: [] };
  if (rows.length < 2) {
    result.errors.push({ row: 1, message: 'File needs a header row and at least one student.' });
    return result;
  }
  const header = rows[0].map(String);
  const iName = findCol(header, NAME_HEADERS);
  const iClass = findCol(header, CLASS_HEADERS);
  const iPhone = findCol(header, PHONE_HEADERS);
  if (iName < 0 || iClass < 0) {
    result.errors.push({ row: 1, message: 'Header must contain a "name" column and a "class" column.' });
    return result;
  }
  const byName = new Map(classes.map((c) => [normalizeText(c.name), c.id]));
  const seen = new Set<string>();
  for (let r = 1; r < rows.length; r++) {
    const line = rows[r];
    const name = (line[iName] ?? '').trim().replace(/\s+/g, ' ');
    const cls = (line[iClass] ?? '').trim();
    const phone = iPhone >= 0 ? normalizePhone(line[iPhone] ?? '') : null;
    if (!name) {
      result.errors.push({ row: r + 1, message: 'Missing name.' });
      continue;
    }
    const classId = byName.get(normalizeText(cls));
    if (!classId) {
      result.errors.push({ row: r + 1, message: `Unknown class "${cls}" (create it first, names must match).` });
      continue;
    }
    const key = `${normalizeText(name)}|${classId}`;
    if (seen.has(key)) {
      result.errors.push({ row: r + 1, message: `Duplicate in file: ${name}.` });
      continue;
    }
    seen.add(key);
    result.valid.push({ full_name: name, phone_guardian: phone, class_id: classId });
  }
  return result;
}
