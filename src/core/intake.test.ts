import { describe, expect, it } from 'vitest';
import { planIntake } from './intake';

describe('a new item in the worktree of a ticket', () => {
  it('is the item the worktree is named after, not a made-up key', () => {
    expect(planIntake('', '', 'shop-SHOP-42', ['SHOP-42'])).toMatchObject({ key: 'SHOP-42', exists: true });
    expect(planIntake('', '', 'shop-SHOP-42', [])).toMatchObject({ key: 'SHOP-42' });
    expect(planIntake('', '', 'shop-SHOP-42', []).exists).toBeUndefined();
  });
  it('knows the worktrees Marrow makes, which are in lower case', () => {
    expect(planIntake('', '', 'shop-shop-42', ['SHOP-42']).key).toBe('SHOP-42');
  });
  it('leaves other folder names alone', () => {
    expect(planIntake('', '', 'my-repo-2', ['MYREPO2-1']).key).toBe('MYREPO2-2');
    expect(planIntake('', '', 'gym app', []).key).toBe('GYMAPP-1');
  });
  it('still takes the key of a pasted ticket', () => {
    expect(planIntake('AB-1 One', '', 'shop-SHOP-42', ['SHOP-42']).key).toBe('AB-1');
  });
});
