// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useModelPreferences } from './model-preferences';

const key = 'lure.model-preferences.v1';
const a = crypto.randomUUID();
const b = crypto.randomUUID();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

test('默认模型唯一，常用模型按提供商区分；同窗同步并只持久化 ID 对', () => {
  const first = renderHook(useModelPreferences);
  const second = renderHook(useModelPreferences);
  act(() => {
    const prefs = first.result.current;
    prefs.toggleDefault(a, 'model');
    prefs.toggleFavorite(a, 'model');
    prefs.toggleFavorite(b, 'model');
    prefs.toggleDefault(b, 'model');
  });
  expect(second.result.current.isDefault(a, 'model')).toBe(false);
  expect(second.result.current.isDefault(b, 'model')).toBe(true);
  expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual({
    default: [b, 'model'],
    favorites: [
      [a, 'model'],
      [b, 'model'],
    ],
  });
  first.unmount();
  second.unmount();
  const { result } = renderHook(useModelPreferences);
  expect(result.current.isFavorite(a, 'model')).toBe(true);
  act(() => result.current.clearProvider(a));
  expect(result.current.isFavorite(a, 'model')).toBe(false);
  expect(result.current.isFavorite(b, 'model')).toBe(true);
  expect(result.current.isDefault(b, 'model')).toBe(true);
  act(() => {
    result.current.toggleFavorite(b, 'model');
    result.current.toggleDefault(b, 'model');
  });
  expect(result.current.isFavorite(b, 'model')).toBe(false);
  expect(result.current.isDefault(b, 'model')).toBe(false);
  act(() => {
    result.current.toggleDefault(a, 'model');
    result.current.clearProvider(a);
  });
  expect(result.current.isDefault(a, 'model')).toBe(false);
});

test('容忍损坏的 JSON 和无效条目，更新后不回写额外字段', () => {
  localStorage.setItem(key, '{');
  const { result } = renderHook(useModelPreferences);
  expect(result.current.isDefault(a, 'model')).toBe(false);
  localStorage.setItem(
    key,
    JSON.stringify({
      apiKey: 'not-a-setting',
      default: [a, 'model', 'extra'],
      favorites: [null, [a, 'model'], [a, 1], [b, 'bad id'], { id: a }],
    }),
  );
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
  expect(result.current.isFavorite(a, 'model')).toBe(true);
  expect(result.current.isFavorite(b, 'bad id')).toBe(false);
  expect(result.current.isDefault(a, 'model')).toBe(false);
  act(() => result.current.toggleDefault(b, 'other'));
  expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual({
    default: [b, 'other'],
    favorites: [[a, 'model']],
  });
});

test('读写存储失败时仍能在当前窗口使用偏好', () => {
  const fail = () => {
    throw Error('storage');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(fail);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);
  const view = renderHook(useModelPreferences);
  act(() => view.result.current.toggleDefault(a, 'model'));
  view.unmount();
  const { result } = renderHook(useModelPreferences);
  expect(result.current.isDefault(a, 'model')).toBe(true);
  vi.restoreAllMocks();
  act(() => result.current.clearProvider(a));
  expect(result.current.isDefault(a, 'model')).toBe(false);
});
