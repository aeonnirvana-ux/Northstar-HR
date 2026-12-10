let inMemoryAuthToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedCallback = handler;
}

export async function apiFetchRaw(path: string, options?: RequestInit): Promise<Response> {
  const headers = new Headers(options?.headers);
  if (inMemoryAuthToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  const response = await fetch(path, {
    ...options,
    headers,
  });

  if (
    response.status === 401 &&
    !path.startsWith('/api/auth/login') &&
    !path.startsWith('/api/vault/')
  ) {
    inMemoryAuthToken = null;
    onUnauthorizedCallback?.();
  }

  return response;
}

export async function apiRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAuthToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    if (
      response.status === 401 &&
      !path.startsWith('/api/auth/login') &&
      !path.startsWith('/api/vault/')
    ) {
      inMemoryAuthToken = null;
      onUnauthorizedCallback?.();
    }
    const errMsg =
      typeof data === 'object' &&
      data !== null &&
      'error' in data &&
      typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed with status ${response.status}`;
    throw new Error(errMsg);
  }

  return data as T;
}

export async function downloadAuthenticatedFile(
  path: string,
  fallbackFilename: string
): Promise<string> {
  const response = await apiFetchRaw(path);
  if (!response.ok) {
    let errText = `Download failed (${response.status})`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) errText = data.error;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(errText);
  }
  const cd = response.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1]?.trim() || fallbackFilename;
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return filename;
}

export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatCurrencyPrecise(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatInr(amount: number): string {
  return formatCurrency(amount);
}

export function formatInrPrecise(amount: number): string {
  return formatCurrencyPrecise(amount);
}

const UPPERCASE_ACRONYMS = new Set([
  'ID',
  'HR',
  'IT',
  'US',
  'SSN',
  'EIN',
  'ABA',
  'ACH',
  'FICA',
  'FUTA',
  'SUTA',
  'PTO',
  'FMLA',
  'COBRA',
  'I9',
  'W4',
  'W2',
  'NDA',
  'IP',
  'KPI',
  'RBAC',
  'CSV',
  'LOP',
  'PDF',
  'TOTP',
  'NACHA',
  'WIRE',
]);

export function formatEnumLabel(value: string): string {
  return value
    .split('_')
    .map((part) => {
      const upper = part.toUpperCase();
      if (UPPERCASE_ACRONYMS.has(upper)) return upper;
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join(' ');
}

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
