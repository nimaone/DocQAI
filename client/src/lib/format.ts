/**
 * Locale-aware number/date helpers.
 *
 * Persian UI uses the fa-IR locale, which renders Persian digits and the
 * Jalali (Solar Hijri) calendar — what users of the Persian UI expect.
 */

const localeOf = (lang: string | undefined) =>
  lang && lang.toLowerCase().startsWith('fa') ? 'fa-IR' : 'en-US'

const isPersian = (lang: string | undefined) =>
  !!lang && lang.toLowerCase().startsWith('fa')

export function formatNumber(
  value: number | null | undefined,
  lang: string | undefined,
  options?: Intl.NumberFormatOptions,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  try {
    return new Intl.NumberFormat(localeOf(lang), options).format(value)
  } catch {
    return String(value)
  }
}

export function formatPercent(
  value: number | null | undefined,
  lang: string | undefined,
  fractionDigits = 0,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const number = formatNumber(value, lang, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })
  return `${number}${isPersian(lang) ? '٪' : '%'}`
}

export function formatDate(
  value: string | number | Date | null | undefined,
  lang: string | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (value === null || value === undefined || value === '') return '—'
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  try {
    return new Intl.DateTimeFormat(
      localeOf(lang),
      options ?? { year: 'numeric', month: 'short', day: 'numeric' },
    ).format(date)
  } catch {
    return date.toLocaleDateString()
  }
}

export function formatTime(
  value: string | number | Date | null | undefined,
  lang: string | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatDate(value, lang, options ?? { hour: '2-digit', minute: '2-digit' })
}

/** Human readable file size, e.g. "۱.۲ MB". */
export function formatFileSize(bytes: number | null | undefined, lang?: string): string {
  if (!bytes || bytes < 0) return `0 ${isPersian(lang) ? 'بایت' : 'B'}`
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / Math.pow(1024, exponent)
  const rounded = value >= 10 || exponent === 0 ? Math.round(value) : Number(value.toFixed(1))
  return `${formatNumber(rounded, lang)} ${units[exponent]}`
}
