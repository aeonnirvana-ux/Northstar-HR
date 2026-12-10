import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAuditLogCsv,
  buildBulkImportTemplateCsv,
  buildCorporateNeftCsv,
  calculateAttendanceMetrics,
  calculateCompensation,
  canCompleteOffboarding,
  computeDefaultHra,
  computeDefaultPf,
  computeInclusiveLeaveDays,
  computeWeightedKpiScore,
  decryptSensitiveField,
  encryptSensitiveField,
  escapeCsvCell,
  formatDobToVaultPassword,
  generateDeterministicUtr,
  generateNextEmployeeCode,
  generateNextOfferId,
  hashVaultPassword,
  isSafeDocumentUrl,
  isValidGstin,
  isValidIfscCode,
  isValidPanNumber,
  isValidTan,
  isValidUanNumber,
  maskBankAccountNumber,
  maskSensitiveIdentifier,
  maskUanNumber,
  parseCsvText,
  parseDdmmyyyyToIso,
  validateBulkImportRows,
  validateUploadedFilePayload,
  verifyHmacSignature,
  verifyVaultPassword,
} from './hrisLogic';
import crypto from 'node:crypto';

test('calculateAttendanceMetrics computes hours and derives PRESENT, LATE, HALF_DAY, ABSENT', () => {
  assert.deepEqual(calculateAttendanceMetrics('09:00', '17:30'), {
    totalHours: 8.5,
    status: 'PRESENT',
  });
  assert.deepEqual(calculateAttendanceMetrics('09:45', '18:15'), {
    totalHours: 8.5,
    status: 'LATE',
  });
  assert.deepEqual(calculateAttendanceMetrics('09:00', '13:00'), {
    totalHours: 4,
    status: 'HALF_DAY',
  });
  assert.deepEqual(calculateAttendanceMetrics(null, null), {
    totalHours: 0,
    status: 'ABSENT',
  });
});

test('calculateCompensation computes gross, deductions, and net payable accurately', () => {
  const result = calculateCompensation({
    baseSalary: 10000,
    hra: 2000,
    specialAllowances: 1500,
    pfDeduction: 900,
    taxDeduction: 2100,
  });
  assert.deepEqual(result, {
    grossEarnings: 13500,
    totalDeductions: 3000,
    netPayable: 10500,
  });
});

test('maskSensitiveIdentifier and AES-256-GCM encrypt/decrypt protect banking PII', () => {
  assert.equal(maskSensitiveIdentifier('40001928374821', 4), '••••••••4821');
  assert.equal(maskSensitiveIdentifier('ABCDE1234K', 3), '•••••••34K');

  const secret = '40001928374821';
  const encrypted = encryptSensitiveField(secret);
  assert.notEqual(encrypted, secret);
  assert.equal(decryptSensitiveField(encrypted), secret);
});

test('generateNextEmployeeCode increments from max existing EMP code', () => {
  assert.equal(generateNextEmployeeCode(['EMP-101', 'EMP-110', 'EMP-105']), 'EMP-111');
  assert.equal(generateNextEmployeeCode([]), 'EMP-101');
});

test('isSafeDocumentUrl blocks javascript: and data: URLs while allowing https and relative paths', () => {
  assert.equal(isSafeDocumentUrl('https://vault.kestrelhr.io/docs/offer.pdf'), true);
  assert.equal(isSafeDocumentUrl('/docs/offer.pdf'), true);
  assert.equal(isSafeDocumentUrl('javascript:alert(1)'), false);
  assert.equal(isSafeDocumentUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeDocumentUrl('//evil.example.com/file.pdf'), false);
});

test('computeInclusiveLeaveDays calculates inclusive calendar range and validates order', () => {
  assert.equal(computeInclusiveLeaveDays('2026-12-14', '2026-12-18'), 5);
  assert.equal(computeInclusiveLeaveDays('2026-12-14', '2026-12-14'), 1);
  assert.throws(() => computeInclusiveLeaveDays('2026-12-18', '2026-12-14'));
});

test('canCompleteOffboarding requires all 3 department clearances', () => {
  assert.equal(
    canCompleteOffboarding({ itClearance: 1, financeClearance: 1, adminClearance: 0 }),
    false
  );
  assert.equal(
    canCompleteOffboarding({ itClearance: true, financeClearance: true, adminClearance: true }),
    true
  );
});

test('computeWeightedKpiScore computes weighted average accurately', () => {
  assert.equal(
    computeWeightedKpiScore([
      { weightPct: 60, score: 4.5 },
      { weightPct: 40, score: 4.0 },
    ]),
    4.3
  );
});

test('formatDobToVaultPassword and salted scrypt vault password verification enforce DDMMYYYY', () => {
  const pw = formatDobToVaultPassword('1995-08-15');
  assert.equal(pw, '15081995');

  const hash = hashVaultPassword(pw);
  assert.equal(verifyVaultPassword('15081995', hash), true);
  assert.equal(verifyVaultPassword('19950815', hash), false);
  assert.equal(verifyVaultPassword('00000000', hash), false);
});

test('generateNextOfferId increments sequential OFR-YYYY-NNN identifiers', () => {
  assert.equal(generateNextOfferId(['OFR-2026-001', 'OFR-2026-004']), 'OFR-2026-005');
  assert.equal(generateNextOfferId([]), 'OFR-2026-001');
});

test('validateUploadedFilePayload accepts valid PDF/PNG magic bytes and rejects spoofed or disallowed files', () => {
  const validPdfBase64 = Buffer.from('%PDF-1.4\n1 0 obj\nendobj\n').toString('base64');
  const validated = validateUploadedFilePayload({
    fileName: 'Passport Scan.pdf',
    mimeType: 'application/pdf',
    base64Data: validPdfBase64,
  });
  assert.equal(validated.ext, '.pdf');
  assert.equal(validated.mimeType, 'application/pdf');

  // Spoofed executable disguised as PDF must throw
  const fakePdf = Buffer.from('MZ\x90\x00not a pdf').toString('base64');
  assert.throws(
    () =>
      validateUploadedFilePayload({
        fileName: 'malware.pdf',
        mimeType: 'application/pdf',
        base64Data: fakePdf,
      }),
    /do not match/
  );

  // Disallowed HTML MIME must throw
  assert.throws(
    () =>
      validateUploadedFilePayload({
        fileName: 'xss.html',
        mimeType: 'text/html',
        base64Data: Buffer.from('<script>alert(1)</script>').toString('base64'),
      }),
    /Only PDF, JPG, and PNG/
  );
});

test('maskBankAccountNumber formats XXXXXX1234 and Indian statutory validators enforce IFSC, PAN, UAN, HRA 40%, PF 12%', () => {
  assert.equal(maskBankAccountNumber('50100234891234'), 'XXXXXX1234');
  assert.equal(maskBankAccountNumber('9876543210'), 'XXXXXX3210');

  assert.equal(isValidIfscCode('HDFC0001234'), true);
  assert.equal(isValidIfscCode('sbiN0004321'), true);
  assert.equal(isValidIfscCode('HDFC1001234'), false); // 5th char must be 0
  assert.equal(isValidIfscCode('HDFC00123'), false);

  assert.equal(isValidPanNumber('ABCDE1234F'), true);
  assert.equal(isValidPanNumber('abcde1234f'), true);
  assert.equal(isValidPanNumber('ABCD12345F'), false);
  assert.equal(isValidPanNumber('1234567890'), false);

  assert.equal(isValidUanNumber(''), true);
  assert.equal(isValidUanNumber('100987654321'), true);
  assert.equal(isValidUanNumber('12345'), false);

  assert.equal(computeDefaultHra(100000), 40000);
  assert.equal(computeDefaultPf(100000), 12000);
});

test('escapeCsvCell neutralizes spreadsheet formula injection and buildCorporateNeftCsv formats required headers', () => {
  assert.equal(escapeCsvCell('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`);
  assert.equal(escapeCsvCell('+SUM(A1:A2)'), `'+SUM(A1:A2)`);
  assert.equal(escapeCsvCell('Rostova, Elena'), '"Rostova, Elena"');

  const csv = buildCorporateNeftCsv([
    {
      beneficiaryName: 'Elena Rostova',
      accountNumber: '50100123451234',
      ifsc: 'hdfc0001234',
      amount: 133000,
      paymentMode: 'NEFT',
      narration: 'KestrelHR Salary FEB 2027 EMP-101',
      employeeCode: 'EMP-101',
    },
  ]);

  const lines = csv.trim().split('\r\n');
  assert.equal(
    lines[0],
    'Beneficiary Name,Account Number,IFSC,Amount,Payment Mode,Narration,Employee Code'
  );
  assert.equal(
    lines[1],
    'Elena Rostova,50100123451234,HDFC0001234,133000.00,NEFT,KestrelHR Salary FEB 2027 EMP-101,EMP-101'
  );
});

test('generateDeterministicUtr and verifyHmacSignature enforce Indian UTR format and constant-time HMAC', () => {
  const utr = generateDeterministicUtr('HDFC0001234', 42, '2026-12-03T10:00:00Z');
  assert.match(utr, /^HDFC261203\d{8}$/);
  assert.equal(utr, generateDeterministicUtr('HDFC0001234', 42, '2026-12-03T10:00:00Z'));

  const payload = JSON.stringify({ event: 'payout.processed', payslipId: 42 });
  const secret = 'test_webhook_secret_key';
  const validSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');

  assert.equal(verifyHmacSignature(payload, validSig, secret, 'hex'), true);
  assert.equal(verifyHmacSignature(payload, 'deadbeef', secret, 'hex'), false);
  assert.equal(verifyHmacSignature(`${payload} `, validSig, secret, 'hex'), false);
});

test('maskUanNumber, isValidGstin, isValidTan, and parseDdmmyyyyToIso validate Indian statutory formats', () => {
  assert.equal(maskUanNumber('100987654321'), 'XXXXXXXX4321');
  assert.equal(isValidGstin('29AABCK4821M1Z5'), true);
  assert.equal(isValidGstin('INVALID_GST'), false);
  assert.equal(isValidTan('BLRK19482F'), true);
  assert.equal(isValidTan('1234567890'), false);

  assert.equal(parseDdmmyyyyToIso('15081995'), '1995-08-15');
  assert.equal(parseDdmmyyyyToIso('1995-08-15'), null); // non-DDMMYYYY rejected
  assert.equal(parseDdmmyyyyToIso('31021995'), null); // Feb 31 invalid
  assert.equal(parseDdmmyyyyToIso('99999999'), null);
});

test('parseCsvText handles quoted commas and validateBulkImportRows flags valid vs invalid rows', () => {
  const parsed = parseCsvText('name,role\n"Sharma, Aarav","Staff, Backend"\n');
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[1], ['Sharma, Aarav', 'Staff, Backend']);

  const template = buildBulkImportTemplateCsv();
  assert.ok(template.includes('employee_code,first_name,last_name,email'));

  const csv = [
    'employee_code,first_name,last_name,email,phone,dob_ddmmyyyy,designation,department,company_level,manager_email,joining_date,base_salary,bank_name,account_number,ifsc_code,pan_number',
    'EMP-201,Aarav,Mehta,aarav.mehta@kestrelhr.io,+91-9880112233,15081994,Senior Engineer,Engineering,L4,elena.rostova@kestrelhr.io,2026-12-01,95000,HDFC Bank,50100987654321,HDFC0001234,ABCDE1234F',
    'EMP-101,Bad,Row,existing@kestrelhr.io,+91-9880000000,99999999,Analyst,UnknownDept,L9,missing@kestrelhr.io,2026-12-01,-100,SBI,123,BADIFSC,BADPAN',
  ].join('\n');

  const rows = validateBulkImportRows(csv, {
    existingEmails: new Set(['existing@kestrelhr.io']),
    existingCodes: new Set(['EMP-101']),
    departmentsByNameOrCode: new Map([['engineering', { id: 1, name: 'Engineering' }]]),
    managerIdsByEmail: new Map([['elena.rostova@kestrelhr.io', 1]]),
  });

  assert.equal(rows.length, 2);
  assert.equal(rows[0].isValid, true);
  assert.equal(rows[0].errors.length, 0);
  assert.equal(rows[1].isValid, false);
  assert.ok(rows[1].errors.length >= 4);
});

test('buildAuditLogCsv neutralizes spreadsheet formula injection cleanly', () => {
  const csv = buildAuditLogCsv([
    {
      id: 1,
      createdAt: '2026-12-04T00:00:00Z',
      actorName: '=CMD()',
      actorRole: 'SUPER_ADMIN',
      module: 'SETTINGS',
      actionType: 'UPDATE_COMPANY_SETTINGS',
      targetEntity: 'Company Settings',
      changeSummary: '+EVIL summary',
      ipAddress: '127.0.0.1',
    },
  ]);
  assert.ok(csv.includes("'=CMD()"));
});


