const { repairHalfSpaces } = require('../services/faZwnj');

const ZW = '\u200C'; // نیم‌فاصله (U+200C)

describe('faZwnj — Persian half-space repair', () => {
  test('rejoins library-only compounds', () => {
    expect(repairHalfSpaces('می-ond')).toBe('می-ond');
    expect(repairHalfSpaces('کتاب ها')).toBe('کتاب‌ها');
    expect(repairHalfSpaces('بزرگ تر')).toBe('بزرگ‌تر');
    expect(repairHalfSpaces('حرفه ای')).toBe('حرفه‌ای');
    expect(repairHalfSpaces('کتاب‌های')).toBe('کتاب‌های');
  });

  test('does not join vetoed (space-written) pairs', () => {
    // \"بیشتر از\" و \"در واقع\" در کتابه با فاصله نوشته می‌شوند و ویتو شده‌اند.
    expect(repairHalfSpaces('بیشتر از')).toBe('بیشتر از');
    expect(repairHalfSpaces('در واقع')).toBe('در واقع');
  });

  test('does not split legitimate compounds', () => {
    // ویتو نباید جفت معتبر مثل می-ond / نام‌ها را به تکه‌های نادرست بشکند.
    expect(repairHalfSpaces('می-ond')).toBe('می-ond');
    expect(repairHalfSpaces('نام‌ها')).toBe('نام‌ها');
    expect(repairHalfSpaces('می-ond')).toBe('می-ond');
    expect(repairHalfSpaces('نام‌های')).toBe('نام‌های');
  });

  test('leaves English and non-Persian text untouched', () => {
    expect(repairHalfSpaces('hello world')).toBe('hello world');
    expect(repairHalfSpaces('foo bar baz')).toBe('foo bar baz');
  });

  test('handles empty and short input', () => {
    expect(repairHalfSpaces('')).toBe('');
    expect(repairHalfSpaces('الف')).toBe('الف');
    expect(repairHalfSpaces('الف ب')).toBe('الف ب');
  });

  test('known limitation: ambiguous pairs (written both ways) follow the dedup rule', () => {
    // \"این یک\" در کتابه یک بار با ZWNJ و هرگونه بار با فاصله دیده شده؛ dedup
    // قالب ZWNJ را نگه می‌دارد، بنابراین به 'این‌یک' جوی می‌شود. این یک limitation
    // شناخته‌شده است و در آینده با ویتو بر اساس نسبت فرکانسی بازبینی می‌شود.
    expect(repairHalfSpaces('این یک')).toBe('این' + ZW + 'یک');
  });
});
