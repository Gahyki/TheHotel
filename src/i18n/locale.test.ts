import { describe, expect, it } from 'vitest';
import { localize, negotiateLocale } from './locale.ts';

describe('locale', () => {
  it('maps Chinese variants to simplified or traditional', () => {
    expect(negotiateLocale('zh-TW,zh;q=0.9')).toBe('zh-TW');
    expect(negotiateLocale('zh-Hant-HK')).toBe('zh-TW');
    expect(negotiateLocale('zh-Hans-CN,en;q=0.5')).toBe('zh-CN');
    expect(negotiateLocale('zh')).toBe('zh-CN');
  });

  it('lets an explicit script win over the region', () => {
    expect(negotiateLocale('zh-Hans-TW')).toBe('zh-CN');
    expect(negotiateLocale('zh-Hans-HK')).toBe('zh-CN');
    expect(negotiateLocale('zh-Hant-CN')).toBe('zh-TW');
    expect(negotiateLocale('zh-HK')).toBe('zh-TW');
  });

  it('honours q values and falls back', () => {
    expect(negotiateLocale('fr;q=1, ko;q=0.8, ja;q=0.9')).toBe('ja');
    expect(negotiateLocale('fr, de')).toBe('en');
    expect(negotiateLocale(null, 'ja')).toBe('ja');
  });

  it('reads the text for a locale', () => {
    const text = { en: 'Hello', ja: 'こんにちは', zhCN: '你好', zhTW: '你好', ko: '안녕하세요' };
    expect(localize(text, 'zh-TW')).toBe('你好');
    expect(localize(text, 'ko')).toBe('안녕하세요');
  });
});
