const { keywordSearch } = require('../services/chatService');

const chunk = (id, content, chunkIndex = 0) => ({ id, content, chunkIndex });

describe('BM25 keyword search', () => {
  test('returns nothing for an empty question or corpus', () => {
    expect(keywordSearch('', [chunk('a', 'متن نمونه')])).toEqual([]);
    expect(keywordSearch('متن', [])).toEqual([]);
  });

  test('drops chunks that share no term with the question', () => {
    const chunks = [chunk('a', 'قیمت بنزین در تهران'), chunk('b', 'قانون مالیات بر درآمد')];
    const result = keywordSearch('پزشکی', chunks);
    expect(result).toEqual([]);
  });

  test('ranks the chunk that contains the rare term above the one with the common term', () => {
    // "فارسی" appears in every chunk, so its IDF is ~0 and it cannot decide the
    // ranking. "پروتئین" is rare and must dominate.
    const chunks = [
      chunk('common', 'زبان فارسی در مدارس ایران تدریس می‌شود'),
      chunk('common2', 'زبان فارسی و ادبیات فارسی در دانشگاه‌ها'),
      chunk('rare', 'پروتئین و نقش آن در ساختار پروتئین بدن'),
    ];
    const result = keywordSearch('پروتئین فارسی', chunks);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].id).toBe('rare');
  });

  test('a term present in every chunk does not let a weak match win', () => {
    const chunks = [
      chunk('a', 'فارسی زبان گفتار و نوشتار است'),
      chunk('b', 'فارسی زبان گفتار و نوشتار در ایران است و بسیار قدیمی است'),
    ];
    const result = keywordSearch('بسیار قدیمی', chunks);
    expect(result[0].id).toBe('b');
  });

  test('normalizes relevance to the 0..1 range and keeps it deterministic', () => {
    const chunks = [
      chunk('a', 'هوش مصنوعی و یادگیری ماشین'),
      chunk('b', 'هوش مصنوعی در پزشکی'),
    ];
    const result = keywordSearch('هوش مصنوعی', chunks);
    expect(result[0].relevance).toBe(1);
    result.forEach(r => {
      expect(r.relevance).toBeGreaterThan(0);
      expect(r.relevance).toBeLessThanOrEqual(1);
    });
    const again = keywordSearch('هوش مصنوعی', chunks);
    expect(again.map(r => r.id)).toEqual(result.map(r => r.id));
  });

  test('matches Arabic letter variants and Arabic-Indic digits', () => {
    const chunks = [chunk('a', 'كتابخانه مركزي با ١٢٠ كتاب')];
    const result = keywordSearch('کتابخانه مرکزی 120', chunks);
    expect(result.length).toBe(1);
    expect(result[0].id).toBe('a');
  });

  test('splits a ZWNJ compound into the same terms the document uses', () => {
    const chunks = [chunk('a', 'اصلاح نیم‌فاصله در متن فارسی')];
    const result = keywordSearch('نیم فاصله', chunks);
    expect(result.length).toBe(1);
  });
});
