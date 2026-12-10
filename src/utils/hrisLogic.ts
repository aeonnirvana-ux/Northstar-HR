import crypto from 'node:crypto';

export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LATE';

export interface AttendanceComputation {
  totalHours: number;
  status: AttendanceStatus;
}

/**
 * Computes total worked hours from HH:MM check-in and check-out strings
 * and derives attendance status (ABSENT, HALF_DAY, LATE, or PRESENT).
 */
export function calculateAttendanceMetrics(
  checkIn?: string | null,
  checkOut?: string | null,
  explicitStatus?: AttendanceStatus
): AttendanceComputation {
  if (!checkIn || !checkOut) {
    return {
      totalHours: 0,
      status: explicitStatus ?? 'ABSENT',
    };
  }

  const inParts = checkIn.split(':').map(Number);
  const outParts = checkOut.split(':').map(Number);

  if (
    inParts.length !== 2 ||
    outParts.length !== 2 ||
    inParts.some(Number.isNaN) ||
    outParts.some(Number.isNaN)
  ) {
    throw new Error('Invalid time format. Expected HH:MM.');
  }

  const inMinutes = inParts[0] * 60 + inParts[1];
  const outMinutes = outParts[0] * 60 + outParts[1];
  const diffMinutes = Math.max(0, outMinutes - inMinutes);
  const totalHours = Math.round((diffMinutes / 60) * 100) / 100;

  if (explicitStatus) {
    return { totalHours, status: explicitStatus };
  }

  if (totalHours === 0) {
    return { totalHours: 0, status: 'ABSENT' };
  }
  if (totalHours < 5) {
    return { totalHours, status: 'HALF_DAY' };
  }
  // Standard shift start is 09:30; checking in after 09:30 is marked LATE
  if (inMinutes > 9 * 60 + 30) {
    return { totalHours, status: 'LATE' };
  }
  return { totalHours, status: 'PRESENT' };
}

export interface SalaryComponents {
  baseSalary: number;
  hra: number;
  specialAllowances: number;
  pfDeduction: number;
  taxDeduction: number;
}

export interface ComputedCompensation {
  grossEarnings: number;
  totalDeductions: number;
  netPayable: number;
}

export function calculateCompensation(input: SalaryComponents): ComputedCompensation {
  const grossEarnings = roundCurrency(
    Math.max(0, input.baseSalary) +
      Math.max(0, input.hra) +
      Math.max(0, input.specialAllowances)
  );
  const totalDeductions = roundCurrency(
    Math.max(0, input.pfDeduction) + Math.max(0, input.taxDeduction)
  );
  const netPayable = roundCurrency(Math.max(0, grossEarnings - totalDeductions));
  return { grossEarnings, totalDeductions, netPayable };
}

export function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Masks sensitive banking or tax identifiers, retaining only the trailing characters.
 */
export function maskSensitiveIdentifier(raw: string, visibleTail = 4): string {
  const cleaned = raw.trim();
  if (!cleaned) return '••••';
  if (cleaned.length <= visibleTail) {
    return '•'.repeat(Math.max(4, cleaned.length));
  }
  const maskLength = Math.min(8, cleaned.length - visibleTail);
  return `${'•'.repeat(maskLength)}${cleaned.slice(-visibleTail)}`;
}

/**
 * Masks a bank account number in XXXXXX1234 format (preserving only the trailing 4 digits).
 */
export function maskBankAccountNumber(raw: string): string {
  const cleaned = raw.replace(/\s+/g, '').trim();
  if (!cleaned) return 'XXXXXX0000';
  const last4 = cleaned.slice(-4);
  return `XXXXXX${last4}`;
}

export function isValidIfscCode(code: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(code.trim().toUpperCase());
}

export function isValidPanNumber(pan: string): boolean {
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan.trim().toUpperCase());
}

export function isValidUanNumber(uan: string): boolean {
  const cleaned = uan.trim();
  if (!cleaned) return true;
  return /^\d{12}$/.test(cleaned);
}

export function computeDefaultHra(basicSalary: number): number {
  return Math.round(Math.max(0, basicSalary) * 0.4);
}

export function computeDefaultPf(basicSalary: number): number {
  return Math.round(Math.max(0, basicSalary) * 0.12);
}

let cachedFallbackKey: Buffer | null = null;

function resolveEncryptionKey(): Buffer {
  const envKey = process.env.HRIS_ENCRYPTION_KEY?.trim();
  if (envKey && /^[0-9a-fA-F]{64}$/.test(envKey)) {
    return Buffer.from(envKey, 'hex');
  }
  if (!cachedFallbackKey) {
    cachedFallbackKey = crypto.randomBytes(32);
  }
  return cachedFallbackKey;
}

export function encryptSensitiveField(plaintext: string): string {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSensitiveField(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 3) {
    return '';
  }
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const key = resolveEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Converts a YYYY-MM-DD date of birth strictly to DDMMYYYY for Document Vault unlock passwords.
 */
export function formatDobToVaultPassword(dob: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob.trim());
  if (!match) {
    throw new Error('Invalid DOB format. Expected YYYY-MM-DD.');
  }
  const [, year, month, day] = match;
  return `${day}${month}${year}`;
}

/**
 * Hashes a vault folder password using salted scrypt.
 */
export function hashVaultPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password.trim(), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verifies a candidate vault password against a stored salted scrypt hash in constant time.
 */
export function verifyVaultPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password.trim(), salt, 32);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Generates the next sequential employee code (e.g., EMP-101 -> EMP-111).
 */
export function generateNextEmployeeCode(existingCodes: string[]): string {
  let maxNum = 100;
  for (const code of existingCodes) {
    const match = /^EMP-(\d+)$/i.exec(code.trim());
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (!Number.isNaN(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  return `EMP-${maxNum + 1}`;
}

/**
 * Generates the next sequential offer letter identifier (e.g., OFR-2026-001).
 */
export function generateNextOfferId(existingIds: string[], year = 2026): string {
  let maxNum = 0;
  for (const id of existingIds) {
    const match = /^OFR-\d{4}-(\d+)$/i.exec(id.trim());
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (!Number.isNaN(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  return `OFR-${year}-${String(maxNum + 1).padStart(3, '0')}`;
}

/**
 * Validates that a document URL uses safe protocols (https:, http:, or relative / path).
 */
export function isSafeDocumentUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const ALLOWED_UPLOAD_MIMES: Record<string, { ext: string; checkMagic: (buf: Buffer) => boolean }> = {
  'application/pdf': {
    ext: '.pdf',
    checkMagic: (buf) => buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF',
  },
  'image/jpeg': {
    ext: '.jpg',
    checkMagic: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  },
  'image/png': {
    ext: '.png',
    checkMagic: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47,
  },
};

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export interface ValidatedUploadFile {
  buffer: Buffer;
  ext: string;
  mimeType: string;
  size: number;
  safeOriginalName: string;
}

/**
 * Validates an uploaded base64-encoded file payload for MIME type, size limit, and magic bytes.
 */
export function validateUploadedFilePayload(input: {
  fileName: string;
  mimeType: string;
  base64Data: string;
}): ValidatedUploadFile {
  const normalizedMime = input.mimeType.trim().toLowerCase();
  const rule = ALLOWED_UPLOAD_MIMES[normalizedMime];
  if (!rule) {
    throw new Error('Only PDF, JPG, and PNG files are allowed.');
  }

  const rawBase64 = input.base64Data.includes(',')
    ? input.base64Data.slice(input.base64Data.indexOf(',') + 1)
    : input.base64Data;

  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('Uploaded file exceeds the 5 MB limit.');
  }
  if (!rule.checkMagic(buffer)) {
    throw new Error(`File contents do not match declared type (${normalizedMime}).`);
  }

  const safeOriginalName =
    input.fileName
      .replace(/[^a-zA-Z0-9._ -]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140) || `document${rule.ext}`;

  return {
    buffer,
    ext: rule.ext,
    mimeType: normalizedMime,
    size: buffer.length,
    safeOriginalName,
  };
}

/**
 * Calculates inclusive calendar days between two YYYY-MM-DD dates.
 */
export function computeInclusiveLeaveDays(startDate: string, endDate: string): number {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD.');
  }
  if (end < start) {
    throw new Error('End date cannot be earlier than start date.');
  }
  const diffMs = end.getTime() - start.getTime();
  return Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1;
}

export function canCompleteOffboarding(clearance: {
  itClearance: boolean | number;
  financeClearance: boolean | number;
  adminClearance: boolean | number;
}): boolean {
  return Boolean(clearance.itClearance && clearance.financeClearance && clearance.adminClearance);
}

export function computeWeightedKpiScore(
  items: Array<{ weightPct: number; score: number }>
): number {
  if (items.length === 0) return 0;
  const totalWeight = items.reduce((acc, item) => acc + item.weightPct, 0);
  if (totalWeight <= 0) return 0;
  const weightedSum = items.reduce((acc, item) => acc + item.score * item.weightPct, 0);
  return Math.round((weightedSum / totalWeight) * 100) / 100;
}

/**
 * Generates a minimal valid single-page PDF document for previewing/downloading seeded HR documents.
 */
export function buildSummaryPdf(lines: string[]): Buffer {
  const sanitizePdfText = (s: string) =>
    s.replace(/[^\x20-\x7E]/g, ' ').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

  const textOps = lines
    .map((line, idx) => {
      const y = 740 - idx * 22;
      const fontSize = idx === 0 ? 18 : idx === 1 ? 11 : 11;
      const fontName = idx === 0 ? '/F2' : '/F1';
      return `BT ${fontName} ${fontSize} Tf 54 ${y} Td (${sanitizePdfText(line)}) Tj ET`;
    })
    .join('\n');

  const streamContent = `${textOps}\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}endstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

export interface CorporateNeftCsvRow {
  beneficiaryName: string;
  accountNumber: string;
  ifsc: string;
  amount: number;
  paymentMode: 'IMPS' | 'NEFT' | 'RTGS';
  narration: string;
  employeeCode: string;
}

/**
 * Escapes a single CSV field (RFC-4180) and neutralizes spreadsheet formula injection
 * (=, +, -, @, tab, CR) so corporate banking CSV downloads cannot execute formulas in Excel/Sheets.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const trimmed = raw.replace(/\r?\n/g, ' ').trim();
  const neutralized = /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
  if (/[",]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/**
 * Generates a Corporate Net-Banking bulk-upload CSV formatted with exact required headers:
 * Beneficiary Name, Account Number, IFSC, Amount, Payment Mode, Narration, Employee Code
 */
export function buildCorporateNeftCsv(rows: CorporateNeftCsvRow[]): string {
  const headers = [
    'Beneficiary Name',
    'Account Number',
    'IFSC',
    'Amount',
    'Payment Mode',
    'Narration',
    'Employee Code',
  ];
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(
      [
        escapeCsvCell(row.beneficiaryName),
        escapeCsvCell(row.accountNumber),
        escapeCsvCell(row.ifsc.toUpperCase()),
        escapeCsvCell(row.amount.toFixed(2)),
        escapeCsvCell(row.paymentMode),
        escapeCsvCell(row.narration),
        escapeCsvCell(row.employeeCode),
      ].join(',')
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Generates a realistic Indian banking UTR (Unique Transaction Reference), e.g., HDFC26120300014829.
 */
export function generateDeterministicUtr(
  ifscCode: string,
  payslipId: number,
  isoDate = new Date().toISOString()
): string {
  const bankPrefix = (ifscCode.trim().toUpperCase().slice(0, 4) || 'KSTL').replace(/[^A-Z]/g, 'X');
  const yymmdd = isoDate.slice(2, 10).replace(/-/g, '');
  const hashHex = crypto
    .createHash('sha256')
    .update(`kestrel-utr:${payslipId}:${ifscCode}`)
    .digest('hex');
  const numericTail = (parseInt(hashHex.slice(0, 8), 16) % 90000000) + 10000000;
  return `${bankPrefix}${yymmdd}${String(numericTail).padStart(8, '0')}`;
}

/**
 * Constant-time HMAC-SHA256 webhook signature verifier (supports hex or base64 signatures).
 */
export function verifyHmacSignature(
  rawPayload: string,
  providedSignature: string,
  secret: string,
  encoding: 'hex' | 'base64' = 'hex'
): boolean {
  if (!providedSignature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawPayload, 'utf8').digest(encoding);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedSignature.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Masks a 12-digit Indian EPFO UAN number in XXXXXXXX4321 format (preserving only last 4 digits).
 */
export function maskUanNumber(raw: string): string {
  const cleaned = raw.replace(/\D/g, '').trim();
  if (!cleaned) return '';
  if (cleaned.length <= 4) return `XXXXXX${cleaned}`;
  return `XXXXXXXX${cleaned.slice(-4)}`;
}

export function isValidGstin(gstin: string): boolean {
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstin.trim().toUpperCase());
}

export function isValidTan(tan: string): boolean {
  return /^[A-Z]{4}[0-9]{5}[A-Z]{1}$/.test(tan.trim().toUpperCase());
}

/**
 * Parses an Indian DDMMYYYY string (e.g., 15081992) into validated YYYY-MM-DD ISO format.
 */
export function parseDdmmyyyyToIso(ddmmyyyy: string): string | null {
  const cleaned = ddmmyyyy.replace(/\D/g, '').trim();
  if (!/^\d{8}$/.test(cleaned)) return null;
  const day = parseInt(cleaned.slice(0, 2), 10);
  const month = parseInt(cleaned.slice(2, 4), 10);
  const year = parseInt(cleaned.slice(4, 8), 10);
  if (year < 1940 || year > 2012 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * RFC-4180 compliant CSV parser handling quoted commas, escaped quotes, and CRLF/LF newlines.
 */
export function parseCsvText(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  const text = csvText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }
  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }
  return rows;
}

export const BULK_IMPORT_HEADERS = [
  'employee_code',
  'first_name',
  'last_name',
  'email',
  'phone',
  'dob_ddmmyyyy',
  'designation',
  'department',
  'company_level',
  'manager_email',
  'joining_date',
  'base_salary',
  'bank_name',
  'account_number',
  'ifsc_code',
  'pan_number',
] as const;

export function buildBulkImportTemplateCsv(): string {
  const sampleRow1 = [
    'EMP-201',
    'Aarav',
    'Kulkarni',
    'aarav.kulkarni@kestrelhr.io',
    '+91-98450-11223',
    '15081993',
    'Senior Backend Engineer',
    'Engineering',
    'L4',
    'elena.rostova@kestrelhr.io',
    '2026-12-15',
    '95000',
    'HDFC Bank',
    '50100482910455',
    'HDFC0001234',
    'ABCDE1234F',
  ];
  const sampleRow2 = [
    'EMP-202',
    'Meera',
    'Iyer',
    'meera.iyer@kestrelhr.io',
    '+91-98450-44556',
    '24031995',
    'Product Designer',
    'Design',
    'L3',
    'daniel.okafor@kestrelhr.io',
    '2026-12-15',
    '78000',
    'ICICI Bank',
    '00040199283712',
    'ICIC0000004',
    'PQRST5678G',
  ];
  return `${BULK_IMPORT_HEADERS.join(',')}\r\n${sampleRow1.join(',')}\r\n${sampleRow2.join(',')}\r\n`;
}

export interface ValidatedBulkImportRow {
  rowNumber: number;
  employeeCode: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  dobDdmmyyyy: string;
  dobIso: string | null;
  designation: string;
  department: string;
  departmentId: number | null;
  companyLevel: string;
  managerEmail: string;
  reportingManagerId: number | null;
  joiningDate: string;
  baseSalary: number;
  bankName: string;
  accountNumberRaw: string;
  accountNumberMasked: string;
  ifscCode: string;
  panNumber: string;
  isValid: boolean;
  errors: string[];
}

export function validateBulkImportRows(
  csvText: string,
  context: {
    existingEmails: Set<string>;
    existingCodes: Set<string>;
    departmentsByNameOrCode: Map<string, { id: number; name: string }>;
    managerIdsByEmail: Map<string, number>;
  }
): ValidatedBulkImportRow[] {
  const matrix = parseCsvText(csvText);
  if (matrix.length < 2) {
    return [];
  }

  const headerMap = new Map<string, number>();
  matrix[0].forEach((col, idx) => {
    headerMap.set(col.trim().toLowerCase(), idx);
  });

  const getCell = (row: string[], key: string): string => {
    const idx = headerMap.get(key);
    if (idx === undefined) return '';
    return (row[idx] ?? '').trim();
  };

  const seenEmailsInBatch = new Set<string>();
  const seenCodesInBatch = new Set<string>();
  const validLevels = new Set(['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  const results: ValidatedBulkImportRow[] = [];

  for (let i = 1; i < matrix.length; i += 1) {
    const row = matrix[i];
    const errors: string[] = [];

    const employeeCode = getCell(row, 'employee_code').toUpperCase();
    const firstName = getCell(row, 'first_name');
    const lastName = getCell(row, 'last_name');
    const email = getCell(row, 'email').toLowerCase();
    const phone = getCell(row, 'phone');
    const dobDdmmyyyy = getCell(row, 'dob_ddmmyyyy');
    const designation = getCell(row, 'designation');
    const department = getCell(row, 'department');
    const companyLevel = getCell(row, 'company_level').toUpperCase();
    const managerEmail = getCell(row, 'manager_email').toLowerCase();
    const joiningDate = getCell(row, 'joining_date');
    const baseSalaryStr = getCell(row, 'base_salary');
    const bankName = getCell(row, 'bank_name');
    const accountNumberRaw = getCell(row, 'account_number').replace(/\s+/g, '');
    const ifscCode = getCell(row, 'ifsc_code').toUpperCase();
    const panNumber = getCell(row, 'pan_number').toUpperCase();

    if (!employeeCode) {
      errors.push('Missing employee_code');
    } else if (context.existingCodes.has(employeeCode) || seenCodesInBatch.has(employeeCode)) {
      errors.push(`Duplicate employee_code (${employeeCode})`);
    } else {
      seenCodesInBatch.add(employeeCode);
    }

    if (!firstName || !lastName) {
      errors.push('First & last name required');
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push('Invalid email address');
    } else if (context.existingEmails.has(email) || seenEmailsInBatch.has(email)) {
      errors.push(`Duplicate email (${email})`);
    } else {
      seenEmailsInBatch.add(email);
    }

    if (!phone) {
      errors.push('Phone required');
    }

    const dobIso = parseDdmmyyyyToIso(dobDdmmyyyy);
    if (!dobIso) {
      errors.push('DOB must be valid DDMMYYYY');
    }

    if (!designation) {
      errors.push('Designation required');
    }

    const matchedDept = context.departmentsByNameOrCode.get(department.toLowerCase());
    if (!matchedDept) {
      errors.push(`Unknown department (${department || 'empty'})`);
    }

    if (!validLevels.has(companyLevel)) {
      errors.push('Level must be L1–L6');
    }

    let reportingManagerId: number | null = null;
    if (managerEmail) {
      const mgrId = context.managerIdsByEmail.get(managerEmail);
      if (!mgrId) {
        errors.push(`Manager email not found (${managerEmail})`);
      } else {
        reportingManagerId = mgrId;
      }
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(joiningDate)) {
      errors.push('Joining date must be YYYY-MM-DD');
    }

    const baseSalary = Number(baseSalaryStr);
    if (!Number.isFinite(baseSalary) || baseSalary <= 0) {
      errors.push('Base salary must be > 0');
    }

    if (!bankName) {
      errors.push('Bank name required');
    }

    if (!/^\d{9,18}$/.test(accountNumberRaw)) {
      errors.push('Account number must be 9–18 digits');
    }

    if (!isValidIfscCode(ifscCode)) {
      errors.push('Invalid 11-char IFSC');
    }

    if (!isValidPanNumber(panNumber)) {
      errors.push('Invalid 10-char PAN');
    }

    results.push({
      rowNumber: i + 1,
      employeeCode,
      firstName,
      lastName,
      email,
      phone,
      dobDdmmyyyy,
      dobIso,
      designation,
      department: matchedDept ? matchedDept.name : department,
      departmentId: matchedDept ? matchedDept.id : null,
      companyLevel,
      managerEmail,
      reportingManagerId,
      joiningDate,
      baseSalary: Number.isFinite(baseSalary) ? baseSalary : 0,
      bankName,
      accountNumberRaw,
      accountNumberMasked: accountNumberRaw ? maskBankAccountNumber(accountNumberRaw) : '—',
      ifscCode,
      panNumber,
      isValid: errors.length === 0,
      errors,
    });
  }

  return results;
}

export function buildAuditLogCsv(
  logs: Array<{
    id: number;
    createdAt: string;
    actorName: string;
    actorRole: string;
    module: string;
    actionType: string;
    targetEntity: string;
    changeSummary: string;
    ipAddress: string;
  }>
): string {
  const headers = [
    'Log ID',
    'Timestamp (UTC)',
    'Actor Name',
    'Actor Role',
    'Module',
    'Action Type',
    'Target Entity',
    'Change Summary',
    'IP Address',
  ];
  const lines = [headers.join(',')];
  for (const row of logs) {
    lines.push(
      [
        escapeCsvCell(row.id),
        escapeCsvCell(row.createdAt),
        escapeCsvCell(row.actorName),
        escapeCsvCell(row.actorRole),
        escapeCsvCell(row.module),
        escapeCsvCell(row.actionType),
        escapeCsvCell(row.targetEntity),
        escapeCsvCell(row.changeSummary),
        escapeCsvCell(row.ipAddress),
      ].join(',')
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}


