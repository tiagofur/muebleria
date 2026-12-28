import { describe, expect, it } from 'vitest';

import { sessionDeadlineNoticeKey, sessionDeadlineStage } from './sessionDeadline';

const END = Date.parse('2026-12-28T18:40:00Z');
const minutesBefore = (minutes: number) => END - minutes * 60_000;

describe('sessionDeadlineStage (#460)', () => {
  it('avisa sólo en la última media hora y cambia en los últimos cinco minutos', () => {
    expect(sessionDeadlineStage(END, minutesBefore(31))).toBe('none');
    expect(sessionDeadlineStage(END, minutesBefore(30))).toBe('soon');
    expect(sessionDeadlineStage(END, minutesBefore(6))).toBe('soon');
    expect(sessionDeadlineStage(END, minutesBefore(5))).toBe('imminent');
  });

  it('no avisa sin sesión web ni después del corte', () => {
    expect(sessionDeadlineStage(null, END)).toBe('none');
    expect(sessionDeadlineStage(END, END)).toBe('none');
  });

  it('ocultar un aviso no oculta el siguiente ni el de otra sesión', () => {
    const soon = sessionDeadlineNoticeKey(END, 'soon');
    expect(sessionDeadlineNoticeKey(END, 'imminent')).not.toBe(soon);
    expect(sessionDeadlineNoticeKey(END + 1, 'soon')).not.toBe(soon);
  });
});
