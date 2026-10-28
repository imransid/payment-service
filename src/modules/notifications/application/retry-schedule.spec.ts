import { retryDelaySeconds } from './retry-schedule.js';

describe('retryDelaySeconds', () => {
  it.each([
    [1, 30],
    [2, 60],
    [3, 120],
    [4, 240],
    [5, 480],
    [6, 960],
    [7, 1920],
    [8, 3600],
    [20, 3600],
  ])('after %i failed tries waits %i seconds', (attempts, seconds) => {
    expect(retryDelaySeconds(attempts)).toBe(seconds);
  });

  it('treats 0 tries like the first one', () => {
    expect(retryDelaySeconds(0)).toBe(30);
  });
});
